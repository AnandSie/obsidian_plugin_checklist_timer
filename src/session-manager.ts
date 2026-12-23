import type { TFile } from 'obsidian';
import {
	ChecklistBlock,
	ChecklistItem,
	findTimedBlocks,
	resolveStartIndex,
	toggleStep,
	uncheckBlock,
} from './utils/checklist';
import { checklistName, findNamedChecklists, NamedChecklist, parseListName } from './utils/checklist-name';
import { formatDuration, formatTimestamp, renderFilename, yamlQuoted } from './utils/format';
import { OUTPUT_NOTE_MARKER } from './utils/duration-bars';
import { appendStepLine, applySummary, buildSummary, TimedResult } from './utils/summary';
import { ChecklistTimerSettings } from './settings-schema';
import { EditorAccess, Notifier, NotifyOptions, VaultAccess } from './timer-port';

// Obsidian's default notice timeout is short (~5s); the finish notice is a
// clickable CTA to open the result note, so give the user more time to
// notice and click it.
const FINISH_NOTICE_DURATION_MS = 10_000;

// A recorded step, with its position in the checklist so the checklist
// sidebar can show the time next to the right step even when two steps share
// their text.
interface IndexedResult extends TimedResult {
	index: number;
}

interface ActiveSession {
	filePath: string;
	blockStartLine: number;
	// When the session itself started (the start item's check-off) — kept
	// separate from lastEventTime, which advances on every subsequent
	// check-off, so the output note's frontmatter `start` property still
	// reflects the true session start even once the output file is created
	// later, on the *first timed* item.
	startTime: number;
	lastEventTime: number;
	// The checklist's name and its list name when the run started. A rename
	// during the run doesn't change them: the run note already carries them.
	title: string;
	listName: string;
	// The name written next to the tag as last seen, and whether the current
	// rename was already warned about; see warnIfRenamed.
	writtenName: string;
	renameNotified: boolean;
	outputPath: string;
	// null until the first item is timed — the output note is created lazily
	// so a session with zero timed items leaves no stray file behind.
	outputFile: TFile | null;
	// Every step checked off so far, in check-off order. Kept in memory
	// because the summary (slowest-first list, totals) is computed from it
	// after each step and again at finish. If Obsidian crashes, this copy is
	// lost, but the step lines already appended to the note are not — see
	// docs/design.md.
	results: IndexedResult[];
	// Snapshot of the block's items as of the last processed check-off (or
	// session start), including their checked state — the source of truth
	// getActiveTask() reads from to find whichever item is currently
	// accumulating time. Kept as raw items rather than a cached "current item
	// name" so an out-of-order check-off (e.g. a bulk edit, or another
	// plugin's sidebar checking a later item first) is reflected correctly:
	// the active item is derived from actual checked state, not an
	// assumption that items are always checked in sequence.
	items: ChecklistItem[];
	startIndex: number;
	// Timestamp (same clock as `now`) the session was paused, or null while
	// running. While paused the in-progress item stops accumulating time;
	// resumeSession (or the next check-off) folds the paused span out of
	// lastEventTime so time spent paused is never attributed to any item.
	pausedAt: number | null;
	// Cumulative length of every *resolved* pause (each folded span, summed by
	// applyPauseOffset). finishSession subtracts this from lastEventTime when
	// writing the `end` frontmatter property, so `end - start` stays equal to
	// `total` — the invariant the output-format section of docs/design.md relies on
	// — even across pauses. A still-open pause isn't counted (it lies after
	// the last check-off, so it doesn't affect `end` anyway).
	pausedMs: number;
}

// Public snapshot of the item currently being timed, for status bar display.
export interface ActiveTask {
	name: string;
	// Timestamp (same clock as the `now` constructor arg) the current item
	// started accumulating time — i.e. ActiveSession.lastEventTime.
	startTime: number;
	// The timestamp the session was paused, or null while running. The status
	// bar reads this to freeze the elapsed display (and show a paused
	// indicator) instead of ticking up while the user is away.
	pausedAt: number | null;
}

// Public snapshot of the run in progress, for the checklist sidebar: which
// checklist it belongs to, the time recorded for each step checked off so
// far, and the step being timed now.
export interface ActiveRun {
	filePath: string;
	blockStartLine: number;
	recorded: { index: number; durationMs: number }[];
	// The step whose check-off will next stop the clock, or null once none
	// is left (same rule as getActiveTask).
	currentIndex: number | null;
	// When the current step started building up time (lastEventTime).
	currentStartTime: number;
	pausedAt: number | null;
}

// Tracks at most one running session across the whole vault (see docs/design.md:
// "only one timer active at a time"). The output note is written
// incrementally, one item at a time, so progress survives even if the
// checklist is never finished. Starting a second timed checklist while one
// is running either auto-switches to it or is blocked, per settings — see
// handleItemChecked.
export class SessionManager {
	private activeSession: ActiveSession | null = null;
	// Per-block snapshot from the previous parse — the baseline the positional
	// check-off diff compares against. Item text is kept alongside the checked
	// flag so processBlock can tell a genuine check-off (same slot, text
	// unchanged, flag flipped) from the list shifting under it (an insert,
	// delete, or rename that moves every slot below it).
	private readonly blockStateCache = new Map<string, { checked: boolean; text: string }[]>();
	// Block keys we've already shown the "checklist changed while timing" notice
	// for. handleFileContent runs per editor-change (≈ per keystroke), so without
	// this a single mid-run edit — typing a new item's name, renaming one —
	// stacks a notice per keystroke. Cleared for a block the moment it parses
	// without a shift again, so a later, separate edit warns afresh.
	private readonly blockShiftNotified = new Set<string>();

	constructor(
		private readonly vault: VaultAccess,
		private settings: ChecklistTimerSettings,
		// Fired whenever a session starts or ends — a "something changed,
		// refresh your display" signal rather than a message to show; the
		// active task timer (main.ts) derives what to render from
		// getActiveTask() instead.
		private readonly onStatusChange: () => void,
		private readonly notify: Notifier,
		private readonly now: () => number = Date.now,
		// Obsidian's normalizePath() — cleans user-typed folder paths (stray
		// slashes, platform separators, etc.) before they hit the filesystem.
		private readonly normalizePath: (path: string) => string = (path) => path,
		// Defaults to "nothing is open in an editor" so existing call sites
		// (and tests that don't care about this) don't need to supply one.
		private readonly editorAccess: EditorAccess = { getOpenEditor: () => null },
	) {}

	updateSettings(settings: ChecklistTimerSettings) {
		this.settings = settings;
	}

	hasActiveSession(): boolean {
		return this.activeSession !== null;
	}

	getActiveTask(): ActiveTask | null {
		const session = this.activeSession;
		if (!session) return null;
		// Null once no step is left (the block is done but finishSession hasn't
		// run yet), so the status bar hides instead of flashing a stale name.
		const nextItem = session.items[this.currentIndex(session)];
		if (!nextItem) return null;
		return {
			name: nextItem.text,
			startTime: session.lastEventTime,
			pausedAt: session.pausedAt,
		};
	}

	getActiveRun(): ActiveRun | null {
		const session = this.activeSession;
		if (!session) return null;
		const currentIndex = this.currentIndex(session);
		return {
			filePath: session.filePath,
			blockStartLine: session.blockStartLine,
			recorded: session.results.map(({ index, durationMs }) => ({ index, durationMs })),
			currentIndex: currentIndex === -1 ? null : currentIndex,
			currentStartTime: session.lastEventTime,
			pausedAt: session.pausedAt,
		};
	}

	// The step being timed: the first still-unchecked item after the start
	// item, whose check-off will next stop the clock; -1 when none is left.
	// The status bar (getActiveTask) and the sidebar (getActiveRun) both use
	// it, so they always agree on the current step.
	private currentIndex(session: ActiveSession): number {
		return session.items.findIndex((item, index) => index > session.startIndex && !item.checked);
	}

	// Freezes the clock for the item currently being timed. Time between now
	// and the matching resume (or the next check-off) is dropped rather than
	// attributed to that item — see applyPauseOffset. A no-op notice fires if
	// nothing is running or the session is already paused.
	pauseSession() {
		const session = this.activeSession;
		if (!session) {
			this.notify('Checklist timer: no active timer to pause.');
			return;
		}
		if (session.pausedAt !== null) {
			this.notify(
				`Checklist timer: "${session.title}" is already paused.`,
				this.resultFileOptions(session),
			);
			return;
		}
		session.pausedAt = this.now();
		this.notify(
			`⏸️ "${session.title}" paused — run "Resume active timer" or check off the next step to continue`,
			this.routineOptions(session),
		);
		this.onStatusChange();
	}

	// Restarts the clock after pauseSession, folding the paused span out so
	// the in-progress item isn't charged for time the user was away.
	resumeSession() {
		const session = this.activeSession;
		if (!session) {
			this.notify('Checklist timer: no active timer to resume.');
			return;
		}
		if (session.pausedAt === null) {
			this.notify(
				`Checklist timer: "${session.title}" is not paused.`,
				this.resultFileOptions(session),
			);
			return;
		}
		this.applyPauseOffset(session);
		this.notify(`▶️ "${session.title}" resumed`, this.routineOptions(session));
		this.onStatusChange();
	}

	// Pauses a running run or resumes a paused one; does nothing (no notice)
	// when no run is active.
	togglePause() {
		const session = this.activeSession;
		if (!session) return;
		if (session.pausedAt !== null) {
			this.resumeSession();
		} else {
			this.pauseSession();
		}
	}

	// Shifts lastEventTime forward by the just-ended paused span and clears
	// the pause, so `now() - lastEventTime` continues to measure only active
	// time. Called by resumeSession and by any check-off that lands while
	// still paused (an implicit resume).
	private applyPauseOffset(session: ActiveSession) {
		if (session.pausedAt === null) return;
		const span = this.now() - session.pausedAt;
		session.lastEventTime += span;
		session.pausedMs += span;
		session.pausedAt = null;
	}

	async handleFileContent(file: TFile, content: string) {
		const { checklistTag, timedTag } = this.settings;
		for (const checklist of findNamedChecklists(content, checklistTag, timedTag)) {
			if (!checklist.timed) continue;
			this.warnIfRenamed(file, checklist);
			await this.processBlock(file, checklist);
		}
	}

	// Compares the text next to the tag rather than the list name: adding a
	// second checklist turns an unnamed one into "List 1", which isn't a rename.
	// Warns once until the next check-off, not on every keystroke.
	private warnIfRenamed(file: TFile, { block, tagLine }: NamedChecklist) {
		const session = this.activeSession;
		if (!session || session.filePath !== file.path || session.blockStartLine !== block.startLine) return;
		const writtenName = parseListName(tagLine);
		if (writtenName === session.writtenName) return;
		session.writtenName = writtenName;
		if (session.renameNotified) return;
		session.renameNotified = true;
		this.notify(
			`Checklist timer: you renamed "${session.title}" while it's being timed. This run keeps the old name.`,
			this.resultFileOptions(session),
		);
	}

	// Records a baseline for every timed block that has none yet, without
	// detecting any check-off. Blocks already tracked are left alone.
	private seedBlockState(file: TFile, content: string) {
		for (const block of findTimedBlocks(content, this.settings.timedTag)) {
			const key = this.blockKey(file, block);
			if (this.blockStateCache.has(key)) continue;
			this.blockStateCache.set(
				key,
				block.items.map((item) => ({ checked: item.checked, text: item.text })),
			);
		}
	}

	private blockKey(file: TFile, block: ChecklistBlock): string {
		return `${file.path}#${block.startLine}`;
	}

	private async processBlock(file: TFile, checklist: NamedChecklist) {
		const { block } = checklist;
		const key = this.blockKey(file, block);
		const currentState = block.items.map((item) => ({
			checked: item.checked,
			text: item.text,
		}));
		const previousState = this.blockStateCache.get(key);
		this.blockStateCache.set(key, currentState);

		// First time we've seen this block — don't fire on pre-existing checks
		// (no session resume by design, see docs/design.md).
		if (!previousState) return;

		// Check-off detection is positional: slot N is "newly checked" iff it
		// went false -> true since the previous parse. That only holds while the
		// list is stable. An item inserted, deleted, or renamed anywhere but the
		// tail shifts every slot below it, and the positional diff then misreads
		// the shift as a check-off — appending a phantom line to the output note
		// and resetting the in-progress item's clock. What follows is a safety
		// net that protects the times recorded so far, not support for editing a
		// checklist during a run (see "Changing a checklist during a run" in
		// docs/design.md). Detect that by comparing
		// item text at each shared slot: if any differs, the list moved under
		// us. Skip detection for this event (the cache is already re-baselined
		// above, so the next genuine check-off is measured cleanly against the
		// new shape). A pure tail add/remove leaves every shared slot aligned
		// and falls through to the normal diff untouched. Blind spot: a block
		// whose items all share the same text — an insertion there preserves the
		// prefix, so the shift isn't seen. Not worth handling (identical text is
		// already indistinguishable in the output).
		const shared = Math.min(previousState.length, currentState.length);
		let midListShift = false;
		for (let i = 0; i < shared; i++) {
			// i is in bounds for both; the `?.` is only to satisfy
			// noUncheckedIndexedAccess.
			if (previousState[i]?.text !== currentState[i]?.text) {
				midListShift = true;
				break;
			}
		}
		if (midListShift) {
			const session = this.activeSession;
			if (
				session &&
				session.filePath === file.path &&
				session.blockStartLine === block.startLine
			) {
				// Keep the status-bar's active-item view (getActiveTask) in step
				// with the edited list even though nothing was timed this event.
				// (A shift that deletes or moves the start item itself isn't fully
				// handled — see BACKLOG.md; recomputing startIndex here at least
				// keeps getActiveTask's pivot right for the common insert case.)
				session.items = block.items;
				session.startIndex = resolveStartIndex(block, this.settings.startTag);
				if (!this.blockShiftNotified.has(key)) {
					this.blockShiftNotified.add(key);
					this.notify(
						`Checklist timer: you changed "${session.title}" while it's being timed. The timer keeps going, but it can't follow changes. Better to edit the list after the run.`,
						this.resultFileOptions(session),
					);
				}
			}
			return;
		}
		this.blockShiftNotified.delete(key);

		const newlyChecked: number[] = [];
		currentState.forEach((state, index) => {
			// previousState[index] is undefined for a brand-new tail slot — an
			// item that just appeared, not one that transitioned false -> true.
			// Without this guard a freshly appended `- [x]` line reads as a
			// check-off (and, at the last slot, finishes and resets the run).
			if (state.checked && previousState[index] && !previousState[index].checked) {
				newlyChecked.push(index);
			}
		});

		const startIndex = resolveStartIndex(block, this.settings.startTag);
		for (const index of newlyChecked) {
			await this.handleItemChecked(file, checklist, index, startIndex);
		}
	}

	private async handleItemChecked(
		file: TFile,
		checklist: NamedChecklist,
		index: number,
		startIndex: number,
	) {
		const { block } = checklist;
		if (index < startIndex) return;

		const session = this.activeSession;
		const isSameBlock =
			session !== null &&
			session.filePath === file.path &&
			session.blockStartLine === block.startLine;

		if (index === startIndex) {
			if (session) {
				if (isSameBlock) {
					this.notify(
						`Checklist timer: "${session.title}" is already being timed.`,
						this.resultFileOptions(session),
					);
					return;
				}
				if (this.settings.autoSwitchSessions) {
					this.notify(
						`Checklist timer: starting a new checklist — stopping "${session.title}" first.`,
						this.resultFileOptions(session),
					);
					// suppressAutoOpen: the user is mid-check-off on a *new*
					// checklist, not asking to see the old one's results — see
					// finishSession's doc comment on this parameter.
					await this.finishSession('stopped', undefined, undefined, { suppressAutoOpen: true });
				} else {
					this.notify(
						`Checklist timer: "${session.title}" is already being timed — this checklist won't be tracked. Turn on auto-switch in settings to switch automatically instead.`,
						this.resultFileOptions(session),
					);
					return;
				}
			}
			this.startSession(file, checklist, startIndex);
			// The start item can also be the block's last item (e.g. a
			// single-item checklist) — without this, the session would start
			// but nothing would ever trigger its finish, since the "last item
			// checked" check below only runs for indices *after* startIndex.
			if (startIndex === block.items.length - 1) {
				await this.finishSession('completed', file, block);
			}
			return;
		}

		if (!session || !isSameBlock) {
			if (session) {
				this.notify(
					`Checklist timer: not tracked — "${session.title}" is currently being timed.`,
					this.resultFileOptions(session),
				);
			}
			return;
		}

		const item = block.items[index];
		if (!item) return;

		// A check-off while still paused is an implicit resume — fold the
		// paused span out first so it doesn't inflate this item's recorded time.
		this.applyPauseOffset(session);

		const duration = this.now() - session.lastEventTime;
		session.lastEventTime = this.now();
		session.results.push({ index, text: item.text, durationMs: duration });
		session.items = block.items;
		session.renameNotified = false;
		this.onStatusChange();

		const wrote = await this.appendItem(session, item.text, duration);
		if (wrote) {
			this.notify(`⏱ ${formatDuration(duration)} - ${item.text}`, this.routineOptions(session));
		}

		if (index === block.items.length - 1) {
			await this.finishSession('completed', file, block);
		}
	}

	// A tick from the checklist sidebar: flips the step's checkbox in the note,
	// then handles the new content exactly as an editor change, so a tick is
	// timed the same wherever it happens. The editor or vault event the write
	// itself fires is then a no-op (the block-state cache has already moved
	// on). Returns false, writing nothing, when the line no longer holds that
	// step (the note changed after the sidebar last drew it).
	async toggleStep(file: TFile, line: number, text: string): Promise<boolean> {
		// One tick at a time: each reads the note and writes it back, so two
		// overlapping ticks would otherwise both start from the same content
		// and the second write would drop the first tick.
		const result = this.toggleQueue.then(() => this.toggleStepNow(file, line, text));
		this.toggleQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	private toggleQueue: Promise<void> = Promise.resolve();

	private async toggleStepNow(file: TFile, line: number, text: string): Promise<boolean> {
		let written: string | null = null;
		await this.writeNoteContent(file, (current) => {
			written = toggleStep(current, line, text);
			// The sidebar can tick a note this manager has never seen (no editor
			// change or vault write since Obsidian started), so record the state
			// before the tick as the baseline; otherwise the tick itself would
			// become the baseline and never be timed. Done before returning,
			// since the write can fire editor-change synchronously.
			if (written !== null) this.seedBlockState(file, current);
			return written;
		});
		if (written === null) return false;
		await this.handleFileContent(file, written);
		return true;
	}

	async stopActiveSession() {
		if (!this.activeSession) {
			this.notify('Checklist timer: no active timer.');
			return;
		}
		await this.finishSession('stopped');
	}

	private startSession(file: TFile, { block, listName, tagLine }: NamedChecklist, startIndex: number) {
		const title = checklistName(file.basename, listName);
		const startedAt = this.now();
		this.activeSession = {
			filePath: file.path,
			blockStartLine: block.startLine,
			startTime: startedAt,
			lastEventTime: startedAt,
			title,
			listName,
			writtenName: parseListName(tagLine),
			renameNotified: false,
			outputPath: this.resolveOutputPath(file.basename, listName),
			outputFile: null,
			results: [],
			items: block.items,
			startIndex,
			pausedAt: null,
			pausedMs: 0,
		};
		this.notify(`▶️ "${title}" started`, { routine: true });
		this.onStatusChange();
	}

	private normalizedFolder(): string {
		const folder = this.settings.outputFolder.trim();
		return folder ? this.normalizePath(folder) : '';
	}

	private resolveOutputPath(noteName: string, listName: string): string {
		const filename = renderFilename(this.settings.filenameTemplate, noteName, listName);
		const folder = this.normalizedFolder();
		const rawPath = folder ? `${folder}/${filename}.md` : `${filename}.md`;
		return this.normalizePath(rawPath);
	}

	// Vault-relative path (no extension) for the `source` property's [[wikilink]] back to
	// the checklist note that was timed — using the full path rather than just
	// the title avoids resolving to the wrong note if another note elsewhere
	// in the vault happens to share the same basename.
	private sourceLinkTarget(session: ActiveSession): string {
		return session.filePath.replace(/\.md$/, '');
	}

	// With updateSummaryEachStep on, refreshes the summary (body block and the
	// five summary properties) from every step checked off so far. Returns the
	// content unchanged when the setting is off, so the summary is then written
	// only by finishSession.
	private withStepSummary(content: string, results: readonly TimedResult[]): string {
		if (!this.settings.updateSummaryEachStep) return content;
		return applySummary(content, buildSummary(results));
	}

	// Appends one step's line and, if enabled, refreshes the summary in the same
	// write. session.results already includes this step (handleItemChecked pushes
	// before calling this), so the summary covers it.
	private async appendItem(
		session: ActiveSession,
		text: string,
		durationMs: number,
	): Promise<boolean> {
		const line = `- ${formatDuration(durationMs)} - ${text}\n`;
		try {
			if (!session.outputFile) {
				const folder = this.normalizedFolder();
				if (folder && !this.vault.getAbstractFileByPath(folder)) {
					try {
						await this.vault.createFolder(folder);
					} catch {
						// Folder may already exist (e.g. a race with another writer,
						// or our existence check was briefly stale) — harmless.
					}
				}
				// Static, written once into the note itself (rather than e.g. only
				// in a notice) so the hint is still there for anyone who opens the
				// note later on, not just right after the session ends.
				const barChartHint = this.settings.showReadingViewBarChart
					? '> [!tip] Switch to Reading view (📖 the book icon) to see each item as a bar chart.\n\n'
					: '';
				// Every key is declared here, so the Properties panel has the same shape from
				// the first line on, and a note left by a crash or abandoned run reads as
				// "running" rather than missing fields. `end` and `status` stay empty/running
				// until finishSession. The summary keys are empty here and filled by the first
				// step's write (when updateSummaryEachStep is on). `source` is a quoted wikilink
				// so Dataview can link it; `list_name` tells apart checklists that
				// share a note.
				const source = yamlQuoted(`[[${this.sourceLinkTarget(session)}]]`);
				const listName = session.listName ? yamlQuoted(session.listName) : '';
				const frontmatter =
					`---\nstart: ${formatTimestamp(session.startTime)}\nend: \nstatus: running\n` +
					`source: ${source}\nlist_name: ${listName}\ntotal: \ntotal_minutes: \nlongest: \nlongest_minutes: \nlongest_item: \n---\n\n`;
				const header = `${frontmatter}# ${session.title} timing\n\n${barChartHint}${OUTPUT_NOTE_MARKER}\n\n`;
				// The first write also carries the summary, when enabled, so a run that
				// stops after one step already has its totals.
				const firstWrite = this.withStepSummary(header + line, session.results);
				const existing = this.settings.overwriteExistingFile
					? this.vault.getExistingFile(session.outputPath)
					: null;
				if (existing) {
					// Fully replace — the mutate callback ignores `current` rather than
					// appending to it, so any prior content is discarded. Still routed
					// through writeNoteContent (not a raw vault.modify) so a same-path
					// note already open in an editor is overwritten there too,
					// consistent with every other write path — see docs/history.md. skipRead
					// avoids reading the very content this call is about to discard.
					await this.writeNoteContent(existing, () => firstWrite, { skipRead: true });
					session.outputFile = existing;
				} else {
					session.outputFile = await this.vault.create(session.outputPath, firstWrite);
				}
			} else {
				await this.writeNoteContent(session.outputFile, (current) =>
					this.withStepSummary(appendStepLine(current, line), session.results),
				);
			}
			return true;
		} catch (err) {
			this.notify(
				`Checklist timer: failed to write to ${session.outputPath} (${String(err)})`,
				this.resultFileOptions(session),
			);
			return false;
		}
	}

	private async finishSession(
		reason: 'completed' | 'stopped',
		sourceFile?: TFile,
		sourceBlock?: ChecklistBlock,
		// True only for the incidental stop inside handleItemChecked's
		// auto-switch branch: there, "finishing" the old session is a side
		// effect of the user starting a *new* checklist, not something they
		// asked to see — auto-opening the old session's note there would yank
		// them away from the checklist they just started checking off. A real
		// user-initiated stop (stopActiveSession) leaves this false, since
		// seeing the result *is* what they asked for.
		{ suppressAutoOpen = false }: { suppressAutoOpen?: boolean } = {},
	) {
		const session = this.activeSession;
		if (!session) return;
		this.activeSession = null;
		this.onStatusChange();

		const outputFile = session.outputFile;
		let totalMs = 0;
		let suffix = '';
		// Stringified inside the catch (matching resetChecklistBlock's pattern
		// below) rather than storing the raw `unknown` error — narrowing an
		// `unknown` variable with a later truthy check turns it into a bare
		// `{}` for the type checker, which no-base-to-string then flags as
		// unsafe to String().
		let footerErrorMessage: string | null = null;
		if (outputFile) {
			suffix = reason === 'stopped' ? ' (stopped early)' : '';
			const summary = buildSummary(session.results);
			totalMs = summary.totalMs;
			try {
				await this.writeNoteContent(outputFile, (current) => {
					// Each property is filled by replacing its whole line; see
					// setFrontmatterLine (utils/summary.ts) for why the match is `.*`. `status` is the finish
					// reason itself: `completed`, or `stopped` (manual stop or auto-switch).
					//
					// `end` uses lastEventTime (the last check-off), not this.now() (the moment
					// finishSession itself runs). For a natural completion those are the same instant,
					// but for a manual stop there can be an idle gap before the stop. `pausedMs` is
					// subtracted so paused spans don't inflate it: item durations already exclude
					// pause time, so `total` does too, and `end` has to match. Together that keeps
					// `end - start` equal to `total`, which a Dataview query relies on.
					//
					// The summary properties and body block get their final values here. With
					// updateSummaryEachStep on they were already refreshed after the last step.
					// Properties and the summary block are written together by applySummary, the same
					// helper the per-step writes use, so the final values replace the last step's.
					return applySummary(current, summary, [
						['end', formatTimestamp(session.lastEventTime - session.pausedMs)],
						['status', reason],
					]);
				});
			} catch (err) {
				footerErrorMessage = String(err);
			}
		}

		// Reset (when applicable) before the finish notice below, since that
		// notice may itself navigate a leaf (autoOpenOutputNote) — the reset
		// write needs the source note's live editor still discoverable via
		// EditorAccess.getOpenEditor, which a navigation away from it could
		// otherwise race. Only a natural finish (last item checked) resets
		// the checklist — a manual stop means the run was intentionally left
		// incomplete, so the checklist is left as-is rather than blanking out
		// real progress. Runs even when nothing was ever timed (e.g. the
		// start item is also the block's last item), since that's still a
		// completed run.
		if (reason === 'completed' && this.settings.resetOnCompletion && sourceFile && sourceBlock) {
			await this.resetChecklistBlock(sourceFile, sourceBlock);
		}

		if (!outputFile) {
			this.notify('Checklist timer: stopped (no items timed).');
		} else if (footerErrorMessage !== null) {
			this.notify(
				`Checklist timer: failed to write total to ${session.outputPath} (${footerErrorMessage})`,
				{ outputFile },
			);
		} else {
			this.notify(
				`✅ "${session.title}" finished in ${formatDuration(totalMs)}${suffix} — click to open results`,
				{
					outputFile,
					durationMs: FINISH_NOTICE_DURATION_MS,
					openInReadingView: this.settings.showReadingViewBarChart,
					autoOpen: !suppressAutoOpen && this.settings.autoOpenOutputNote,
				},
			);
		}
	}

	private async resetChecklistBlock(file: TFile, block: ChecklistBlock) {
		try {
			await this.writeNoteContent(file, (current) => uncheckBlock(current, block));
			// Record the reset as this block's state straight away. Otherwise the
			// cache still says "all checked" until the write's own editor or
			// vault event arrives, and a tick before then (quick in the
			// checklist sidebar) is compared against that and missed.
			this.blockStateCache.set(
				this.blockKey(file, block),
				block.items.map((item) => ({ checked: false, text: item.text })),
			);
		} catch (err) {
			this.notify(`Checklist timer: failed to reset checklist in ${file.path} (${String(err)})`);
		}
	}

	// Shared write path for both the output note (appendItem/finishSession)
	// and resetting the source checklist. When the target note is open in an
	// editor, mutate *that* buffer directly instead of writing to disk out
	// from under it — see the EditorAccess doc comment in timer-port.ts for
	// why a raw vault.modify() is unsafe in that case. Always reads the
	// live/current content (from the editor, or fresh off disk) rather than a
	// stale snapshot, so callers never need to thread content through.
	private async writeNoteContent(
		file: TFile,
		// Returning null leaves the note untouched (no write at all).
		mutate: (current: string) => string | null,
		// skipRead: for a caller whose mutate() ignores `current` entirely
		// (a full overwrite) — skips the disk read of content that's about to
		// be discarded anyway. Only safe when no editor has the file open,
		// which is exactly the branch below that would otherwise call
		// vault.read(); the editor branch already gets its content for free
		// via editor.getValue(), so it's unaffected either way.
		{ skipRead = false }: { skipRead?: boolean } = {},
	): Promise<void> {
		const editor = this.editorAccess.getOpenEditor(file.path);
		if (editor) {
			const next = mutate(editor.getValue());
			if (next !== null) editor.setValue(next);
			return;
		}
		const current = skipRead ? '' : await this.vault.read(file);
		const next = mutate(current);
		if (next !== null) await this.vault.modify(file, next);
	}

	// Only worth attaching a click-to-open target once the output file
	// actually exists — it's created lazily on the first timed item (see
	// ActiveSession.outputFile), so early-session notices have nothing to
	// point to yet.
	private resultFileOptions(session: ActiveSession): NotifyOptions | undefined {
		return session.outputFile ? { outputFile: session.outputFile } : undefined;
	}

	// For the notices the checklist sidebar makes redundant (see
	// NotifyOptions.routine).
	private routineOptions(session: ActiveSession): NotifyOptions {
		return { ...this.resultFileOptions(session), routine: true };
	}
}
