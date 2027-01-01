import type { TFile } from 'obsidian';
import {
	ChecklistBlock,
	ChecklistItem,
	resolveStartIndex,
	checkStep,
	toggleStep,
	uncheckBlock,
} from './utils/checklist';
import { checklistName, findNamedChecklists, NamedChecklist, parseListName } from './utils/checklist-name';
import { formatDuration, formatMinutes, formatTimestamp, renderFilename, yamlQuoted } from './utils/format';
import { OUTPUT_NOTE_MARKER } from './utils/duration-bars';
import { appendStepLine, applySummary, buildSummary, TimedResult } from './utils/summary';
import { describeResult, isPastTarget, parseTarget, targetMet, targetProblem, TargetTime } from './utils/target-time';
import { ChecklistTimerSettings } from './settings-schema';
import { EditorAccess, Notifier, NotifyOptions, VaultAccess } from './timer-port';

// Obsidian's default notice timeout is short (~5s); the finish notice is a
// clickable CTA to open the result note, so give the user more time to
// notice and click it.
const FINISH_NOTICE_DURATION_MS = 10_000;
// Same for a reset notice, which carries the Undo button.
const RESET_NOTICE_DURATION_MS = 10_000;

// A recorded step, with its position in the checklist so the checklist
// sidebar can show the time next to the right step even when two steps share
// their text.
interface IndexedResult extends TimedResult {
	index: number;
}

// What is remembered about a checklist between two looks at its note.
interface BlockState {
	// The steps as last seen: the baseline the check-off diff compares against.
	// Text is kept next to the checked flag so processBlock can tell a genuine
	// check-off (same slot, text unchanged, flag flipped) from the list
	// shifting under it (an insert, delete, or rename).
	steps: { checked: boolean; text: string }[];
	// Whether the "you changed ..." warning was shown for the edit going on
	// now. handleFileContent runs per editor-change (≈ per keystroke), so
	// without this a single mid-run edit stacks a notice per keystroke.
	// Cleared at the next check-off, not when the list next parses
	// without a shift: autosave does that between two keystrokes.
	shiftNotified: boolean;
	// Which steps the last reset unchecked, to recognise that reset being
	// undone in the editor (see undoesReset).
	resetFrom: boolean[] | null;
}

// A reset that unchecked something.
interface Reset {
	// The checklist's name (see GLOSSARY.md).
	name: string;
	// Puts the check marks back.
	undo: () => Promise<void>;
}

// A run that has ended and whose run note is written, but which hasn't been
// announced yet: a reset goes in between (see processBlock).
interface FinishedRun {
	session: ActiveSession;
	reason: 'completed' | 'stopped';
	totalMs: number;
	// How the run did against its target time, for the finish notice; empty
	// when there is nothing to say.
	targetResult: string;
	// Set when the final write to the run note failed.
	writeError: string | null;
}

interface ActiveSession {
	// The checklist's note. Obsidian updates its path on a rename, so read the
	// path from here rather than keeping a copy.
	file: TFile;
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
	// That name when the run started: going back to it isn't a rename.
	startWrittenName: string;
	renameNotified: boolean;
	// The target time when the run started. Like the name, a change during the
	// run doesn't count for it; see warnIfRetargeted.
	target: TargetTime | null;
	// The target's tag as last seen, and when the run started.
	writtenTarget: string;
	startWrittenTarget: string;
	retargetNotified: boolean;
	// Whether the notice for passing the target was shown.
	targetPassed: boolean;
	// No step is being timed any more; the run ends once the last one is written.
	lastStepDone: boolean;
	// Where the run note goes if that name is free; see createRunNote. The
	// note's actual path is outputFile.path.
	outputPath: string;
	// Settles once every step write so far is done. Steps can be checked faster
	// than they're written, and the first write creates the note: a second one
	// overlapping it would find no note yet and make another.
	pendingWrites: Promise<unknown>;
	// null until the first item is timed — the output note is created lazily
	// so a session with zero timed items leaves no stray file behind.
	outputFile: TFile | null;
	// The run note was created somewhere Obsidian doesn't look (a folder like
	// ".timings"), so nothing more can be written to it.
	noteHidden: boolean;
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
	// applyPauseOffset). closeRun subtracts this from lastEventTime when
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
	startIndex: number;
	target: TargetTime | null;
	// When the run would have started had it never been paused, so the time it
	// has been going is the time since then.
	activeSince: number;
}

// How Obsidian and the file system refuse a name that's in use. Anchored, since
// error messages can also hold the path.
const NAME_TAKEN = /^(Error: )?(File already exists|EEXIST)/;

// Whether this many steps getting checked at once is the last reset being undone
// in the editor (Cmd+Z), not check-offs: read as those, it would start a run and
// reset the list right away again. An undo brings back what the reset
// unchecked, except perhaps the step ticked just before, which the editor can
// undo in the same go. A late event with the note's content from before the
// reset looks the same, and is no check-off either. The reset left every step
// unchecked, so with any step checked just before, these are check-offs.
function undoesReset(before: BlockState['steps'], { steps, resetFrom }: BlockState): boolean {
	if (!resetFrom || resetFrom.length !== steps.length) return false;
	if (before.some((step) => step.checked)) return false;
	if (steps.some((step, i) => step.checked && !resetFrom[i])) return false;
	return steps.filter((step, i) => !step.checked && resetFrom[i]).length <= 1;
}

function sameTexts(block: ChecklistBlock, texts: string[]): boolean {
	return block.items.length === texts.length && block.items.every((item, i) => item.text === texts[i]);
}

function targetMetProperty(met: boolean | null): [key: string, value: string] {
	return ['target_met', met === null ? '' : String(met)];
}

// Tracks at most one running session across the whole vault (see docs/design.md:
// "only one timer active at a time"). The output note is written
// incrementally, one item at a time, so progress survives even if the
// checklist is never finished. Starting a second timed checklist while one
// is running either auto-switches to it or is blocked, per settings — see
// handleItemChecked.
export class SessionManager {
	private activeSession: ActiveSession | null = null;
	// Per note, each checklist's state by the line of its first step. Keyed by
	// the TFile itself, which stays the same object when a note is renamed.
	private readonly blockStates = new WeakMap<TFile, Map<number, BlockState>>();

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
		// Null once no step is left (the block is done but closeRun hasn't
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
			filePath: session.file.path,
			blockStartLine: session.blockStartLine,
			recorded: session.results.map(({ index, durationMs }) => ({ index, durationMs })),
			currentIndex: currentIndex === -1 ? null : currentIndex,
			currentStartTime: session.lastEventTime,
			pausedAt: session.pausedAt,
			startIndex: session.startIndex,
			target: session.target,
			activeSince: session.startTime + session.pausedMs,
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
			this.notify('Checklist with timer: no active timer to pause.');
			return;
		}
		if (session.pausedAt !== null) {
			this.notify(
				`Checklist with timer: "${session.title}" is already paused.`,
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
			this.notify('Checklist with timer: no active timer to resume.');
			return;
		}
		if (session.pausedAt === null) {
			this.notify(
				`Checklist with timer: "${session.title}" is not paused.`,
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
		const checklists = this.checklistsIn(content);
		this.followMoves(file, checklists);
		for (const checklist of checklists) {
			if (checklist.timed) {
				this.warnIfRenamed(file, checklist);
				this.warnIfRetargeted(file, checklist);
			}
			await this.processBlock(file, checklist);
		}
	}

	// Compares the text next to the tag rather than the list name: adding a
	// second checklist turns an unnamed one into "List 1", which isn't a rename.
	// Warns once until the next check-off, not on every keystroke.
	private warnIfRenamed(file: TFile, { block, tagLine }: NamedChecklist) {
		const session = this.activeSession;
		if (!session || !this.isRunOn(file, block.startLine)) return;
		const writtenName = parseListName(tagLine);
		if (writtenName === session.writtenName) return;
		session.writtenName = writtenName;
		if (session.renameNotified || writtenName === session.startWrittenName) return;
		session.renameNotified = true;
		this.notify(
			`Checklist with timer: you renamed "${session.title}" while it's being timed. This run keeps the old name.`,
			this.resultFileOptions(session),
		);
	}

	// Same as warnIfRenamed, for the target time.
	private warnIfRetargeted(file: TFile, { block, tagLine }: NamedChecklist) {
		const session = this.activeSession;
		if (!session || !this.isRunOn(file, block.startLine)) return;
		const { written } = parseTarget(tagLine, this.settings.targetTag);
		if (written === session.writtenTarget) return;
		session.writtenTarget = written;
		if (session.retargetNotified || written === session.startWrittenTarget) return;
		session.retargetNotified = true;
		this.notify(
			`Checklist with timer: you changed the target of "${session.title}" while it's being timed. The change counts from the next run.`,
			this.resultFileOptions(session),
		);
	}

	// Time the run has been going, without pauses, including the step being
	// timed. Right after a check-off this equals the sum of the recorded steps,
	// and after the last one it stays that, however long writing it takes.
	private activeMs(session: ActiveSession): number {
		const until = session.lastStepDone ? session.lastEventTime : (session.pausedAt ?? this.now());
		return until - session.startTime - session.pausedMs;
	}

	// Whether the run can still pass its target, so main.ts only keeps checking
	// while there is something to wait for.
	awaitsTarget(): boolean {
		const session = this.activeSession;
		if (!session?.target || session.targetPassed || session.lastStepDone) return false;
		return session.pausedAt === null;
	}

	// Says so, once, when the run has gone past its target. Called every second.
	checkTarget() {
		const session = this.activeSession;
		if (!session?.target || session.targetPassed || !isPastTarget(this.activeMs(session), session.target)) return;
		session.targetPassed = true;
		this.notify(`⏱ ${session.target.label} target passed`, this.routineOptions(session));
	}

	// Lines each checklist's state up with where the checklist is now: a list
	// that moved (a line added above it) keeps its state, and state for a line
	// nothing is on any more goes. Left behind, it would be compared with a list
	// that gets there later, and steps checked since would read as check-offs.
	private followMoves(file: TFile, checklists: NamedChecklist[]) {
		const old = new Map(this.statesOf(file));
		const states = new Map<number, BlockState>();
		const claim = (matches: (block: ChecklistBlock, state: BlockState, line: number) => boolean) => {
			for (const { block } of checklists) {
				if (states.has(block.startLine)) continue;
				const found = [...old].find(([line, state]) => matches(block, state, line));
				if (!found) continue;
				old.delete(found[0]);
				states.set(block.startLine, found[1]);
			}
		};
		const sameSteps = (block: ChecklistBlock, state: BlockState) =>
			sameTexts(block, state.steps.map((step) => step.text));
		claim((block, state, line) => line === block.startLine && sameSteps(block, state));
		claim(sameSteps);
		// Same place, but its steps were edited.
		claim((block, _state, line) => line === block.startLine);
		this.blockStates.set(file, states);
	}

	private checklistsIn(content: string): NamedChecklist[] {
		return findNamedChecklists(content, this.settings.checklistTag, this.settings.timedTag);
	}

	// Records a baseline for every checklist that has none yet, without
	// detecting any check-off. Checklists already tracked are left alone.
	// main.ts calls this when a note opens, so the first tick in it counts.
	seedBlockState(file: TFile, content: string) {
		for (const { block } of this.checklistsIn(content)) {
			if (!this.statesOf(file).has(block.startLine)) this.recordSteps(file, block);
		}
	}

	private statesOf(file: TFile): Map<number, BlockState> {
		let states = this.blockStates.get(file);
		if (!states) {
			states = new Map();
			this.blockStates.set(file, states);
		}
		return states;
	}

	// Makes the checklist's current steps its baseline, and returns its state.
	private recordSteps(file: TFile, block: ChecklistBlock): BlockState {
		const states = this.statesOf(file);
		const state = states.get(block.startLine) ?? { steps: [], shiftNotified: false, resetFrom: null };
		state.steps = block.items.map(({ checked, text }) => ({ checked, text }));
		states.set(block.startLine, state);
		return state;
	}

	private isRunOn(file: TFile, startLine: number): boolean {
		const session = this.activeSession;
		return session !== null && session.file.path === file.path && session.blockStartLine === startLine;
	}

	private async processBlock(file: TFile, checklist: NamedChecklist) {
		const { block, timed } = checklist;
		const previousState = this.statesOf(file).get(block.startLine)?.steps;
		const state = this.recordSteps(file, block);
		const currentState = state.steps;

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
		// docs/design.md). Detect that by comparing item text at each shared
		// slot: if any differs, the list moved under us. Skip detection for this
		// event (the cache is already re-baselined above, so the next
		// genuine check-off is measured cleanly against the new shape). A pure tail add/remove leaves every shared slot aligned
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
				session.file.path === file.path &&
				session.blockStartLine === block.startLine
			) {
				// Keep the status-bar's active-item view (getActiveTask) in step
				// with the edited list even though nothing was timed this event.
				// (A shift that deletes or moves the start item itself isn't fully
				// handled — see BACKLOG.md; recomputing startIndex here at least
				// keeps getActiveTask's pivot right for the common insert case.)
				session.items = block.items;
				session.startIndex = resolveStartIndex(block, this.settings.startTag);
				if (!state.shiftNotified) {
					state.shiftNotified = true;
					this.notify(
						`Checklist with timer: you changed "${session.title}" while it's being timed. The timer keeps going, but it can't follow changes. Better to edit the list after the run.`,
						this.resultFileOptions(session),
					);
				}
			}
			return;
		}

		const newlyChecked: number[] = [];
		currentState.forEach((step, index) => {
			// previousState[index] is undefined for a brand-new tail slot — an
			// item that just appeared, not one that transitioned false -> true.
			// Without this guard a freshly appended `- [x]` line reads as a
			// check-off (and, at the last slot, finishes and resets the run).
			if (step.checked && previousState[index] && !previousState[index].checked) {
				newlyChecked.push(index);
			}
		});

		if (newlyChecked.length === 0) {
			const unticked = currentState.some((step, index) => !step.checked && previousState[index]?.checked);
			if (unticked && this.activeSession && this.isRunOn(file, block.startLine)) {
				// The unticked step may come before the current one, and so be the
				// current step again.
				this.activeSession.items = block.items;
				this.onStatusChange();
			}
			return;
		}
		state.shiftNotified = false;

		if (newlyChecked.length > 1 && undoesReset(previousState, state)) return;

		let finished: FinishedRun | null = null;
		if (timed) {
			const startIndex = resolveStartIndex(block, this.settings.startTag);
			for (const index of newlyChecked) {
				finished = (await this.handleItemChecked(file, checklist, index, startIndex)) ?? finished;
			}
		}
		const allChecked = currentState.every((step) => step.checked);
		// With the last step already checked before its turn, checking it off can't
		// end the run; no step being left after the start step does.
		if (!finished && this.isRunOn(file, block.startLine)) {
			const startIndex = this.activeSession?.startIndex ?? 0;
			if (!currentState.some((step, index) => index > startIndex && !step.checked)) {
				finished = await this.closeRun('completed');
			}
		}

		// The reset comes before the finish notice, since that notice may itself
		// navigate a leaf (autoOpenOutputNote): the reset needs the note's live
		// editor still discoverable via EditorAccess.getOpenEditor.
		let reset: Reset | null = null;
		if (this.settings.resetOnCompletion && (finished || allChecked)) {
			// Never inside the editor-change event itself: writing to the editor
			// while it is still applying a change is an error in CodeMirror.
			await Promise.resolve();
			reset = await this.uncheckChecklist(file, block);
		}
		if (finished) {
			this.announceFinish(finished);
		} else if (reset) {
			this.notifyReset(`✅ "${reset.name}" done, checklist reset`, reset);
		}
	}

	// Returns the run this check-off completed, if it did; the caller announces
	// it. (A run stopped by auto-switch is announced here.)
	private async handleItemChecked(
		file: TFile,
		checklist: NamedChecklist,
		index: number,
		startIndex: number,
	): Promise<FinishedRun | null> {
		const { block } = checklist;
		if (index < startIndex) return null;

		const session = this.activeSession;
		const isSameBlock = this.isRunOn(file, block.startLine);

		if (index === startIndex) {
			let stopping: Promise<FinishedRun | null> = Promise.resolve(null);
			if (session) {
				if (isSameBlock) {
					this.notify(
						`Checklist with timer: "${session.title}" is already being timed.`,
						this.resultFileOptions(session),
					);
					return null;
				}
				if (this.settings.autoSwitchSessions) {
					this.notify(
						`Checklist with timer: starting a new checklist — stopping "${session.title}" first.`,
						this.resultFileOptions(session),
					);
					stopping = this.closeRun('stopped');
				} else {
					this.notify(
						`Checklist with timer: "${session.title}" is already being timed — this checklist won't be tracked. Turn on auto-switch in settings to switch automatically instead.`,
						this.resultFileOptions(session),
					);
					return null;
				}
			}
			// Started before the old run is written, so that the new one's next
			// steps count meanwhile.
			const started = this.startSession(file, checklist, startIndex, stopping);
			const stopped = await stopping;
			// suppressAutoOpen: the user is mid-check-off on a *new*
			// checklist, not asking to see the old one's results — see
			// announceFinish's doc comment on this parameter.
			if (stopped) this.announceFinish(stopped, { suppressAutoOpen: true });
			// The start item can also be the block's last item (e.g. a
			// single-item checklist) — without this, the session would start
			// but nothing would ever trigger its finish, since the "last item
			// checked" check below only runs for indices *after* startIndex.
			if (startIndex === block.items.length - 1) {
				return this.closeRun('completed', started);
			}
			return null;
		}

		if (!session || !isSameBlock) {
			if (session) {
				this.notify(
					`Checklist with timer: not tracked — "${session.title}" is currently being timed.`,
					this.resultFileOptions(session),
				);
			}
			return null;
		}

		const item = block.items[index];
		if (!item) return null;

		// A check-off while still paused is an implicit resume — fold the
		// paused span out first so it doesn't inflate this item's recorded time.
		this.applyPauseOffset(session);

		const duration = this.now() - session.lastEventTime;
		session.lastEventTime = this.now();
		session.results.push({ index, text: item.text, durationMs: duration });
		session.items = block.items;
		session.renameNotified = false;
		session.retargetNotified = false;
		session.lastStepDone =
			index === block.items.length - 1 || !block.items.some((other, i) => i > startIndex && !other.checked);
		this.onStatusChange();

		const wrote = await this.appendItem(session, item.text, duration);
		if (wrote) {
			this.notify(`⏱ ${formatDuration(duration)} - ${item.text}`, this.routineOptions(session));
		}

		if (index === block.items.length - 1) {
			return this.closeRun('completed', session);
		}
		return null;
	}

	// A tick from the checklist sidebar: flips the step's checkbox in the note,
	// then handles the new content exactly as an editor change, so a tick is
	// timed the same wherever it happens. The editor or vault event the write
	// itself fires is then a no-op (the checklist's recorded state has already moved
	// on). Returns false, writing nothing, when the line no longer holds that
	// step (the note changed after the sidebar last drew it).
	async toggleStep(file: TFile, line: number, text: string): Promise<boolean> {
		return this.enqueue(() => this.changeStep(file, (current) => toggleStep(current, line, text)));
	}

	// A tick from the run card. Unlike toggleStep it never unchecks: the step may
	// have been checked elsewhere just before the card caught up.
	async checkStep(file: TFile, line: number, text: string): Promise<boolean> {
		return this.enqueue(() => this.changeStep(file, (current) => checkStep(current, line, text)));
	}

	// One sidebar action at a time: each reads the note and writes it back, so
	// two overlapping ticks would otherwise both start from the same content
	// and the second write would drop the first tick. Don't enqueue from code
	// that a queued action awaits (such as processBlock): it would wait forever.
	private enqueue<T>(action: () => Promise<T>): Promise<T> {
		const result = this.actionQueue.then(action);
		this.actionQueue = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	private actionQueue: Promise<void> = Promise.resolve();

	private async changeStep(file: TFile, change: (current: string) => string | null): Promise<boolean> {
		let written: string | null = null;
		await this.writeNoteContent(file, (current) => {
			written = change(current);
			// The sidebar can tick a note this manager has never seen (no editor
			// change or vault write since Obsidian started), so record the state
			// before the tick as the baseline; otherwise the tick itself would
			// become the baseline and never be timed. Done before returning,
			// since the write can fire editor-change synchronously.
			if (written !== null) this.seedBlockState(file, current);
			return written === current ? null : written;
		});
		if (written === null) return false;
		// In an open editor the write's own editor-change may already have
		// handled the tick, and even reset the checklist: `written` would then be
		// out of date and read as new check-offs, so take what's there now.
		const live = this.editorAccess.getOpenEditor(file.path)?.getValue();
		await this.handleFileContent(file, live ?? written);
		return true;
	}

	async stopActiveSession() {
		if (!this.activeSession) {
			this.notify('Checklist with timer: no active timer.');
			return;
		}
		const stopped = await this.closeRun('stopped');
		if (stopped) this.announceFinish(stopped);
	}

	// Resets one checklist by hand (the checklist sidebar's reset button). If
	// it holds the run in progress, that run is stopped first. Returns false,
	// changing nothing, when the checklist at that line no longer has these
	// steps (the note changed after the sidebar last drew it). Any other
	// failure shows its own notice and returns true.
	resetChecklist(file: TFile, startLine: number, texts: string[]): Promise<boolean> {
		return this.enqueue(() =>
			this.resetNow(file, startLine, (block) => sameTexts(block, texts)),
		);
	}

	// Resets the checklist holding the run in progress, wherever it is.
	async resetActiveChecklist() {
		const session = this.activeSession;
		if (!session) {
			this.notify('Checklist with timer: no run in progress to reset.');
			return;
		}
		const { startIndex } = session;
		const startText = session.items[startIndex]?.text;
		// Only the start step is compared: steps added at the end since the last
		// check-off are fine, but another checklist that moved to this line isn't.
		const done = await this.enqueue(() =>
			this.resetNow(
				session.file,
				session.blockStartLine,
				(block) => block.items[startIndex]?.text === startText,
			),
		);
		if (!done) {
			this.notify(
				`Checklist with timer: "${session.title}" changed in the note, so it wasn't reset. Timing continues.`,
				this.resultFileOptions(session),
			);
		}
	}

	private async resetNow(
		file: TFile,
		startLine: number,
		matches: (block: ChecklistBlock) => boolean,
	): Promise<boolean> {
		let block: ChecklistBlock | null;
		try {
			const content =
				this.editorAccess.getOpenEditor(file.path)?.getValue() ?? (await this.vault.read(file));
			block = this.checklistAt(content, startLine);
		} catch (err) {
			this.notifyResetFailure(file, err);
			return true;
		}
		// Checked before stopping the run, so a refused reset leaves it going.
		if (!block || !matches(block)) return false;
		const stopped = this.isRunOn(file, startLine) ? await this.closeRun('stopped') : null;
		const reset = await this.uncheckChecklist(file, block);
		if (stopped) this.announceFinish(stopped);
		if (reset) this.notifyReset(`"${reset.name}": checklist reset`, reset);
		return true;
	}

	// `previousRun` settles once the run this one replaces is written. Waiting
	// for it keeps the two from picking or replacing the same run note.
	private startSession(
		file: TFile,
		{ block, listName, fileListName, tagLine }: NamedChecklist,
		startIndex: number,
		previousRun: Promise<unknown>,
	): ActiveSession {
		const title = checklistName(file.basename, listName);
		const startedAt = this.now();
		const target = parseTarget(tagLine, this.settings.targetTag);
		const session: ActiveSession = {
			file,
			blockStartLine: block.startLine,
			startTime: startedAt,
			lastEventTime: startedAt,
			title,
			listName,
			writtenName: parseListName(tagLine),
			startWrittenName: parseListName(tagLine),
			renameNotified: false,
			target: target.time,
			writtenTarget: target.written,
			startWrittenTarget: target.written,
			retargetNotified: false,
			targetPassed: false,
			lastStepDone: false,
			outputPath: this.resolveOutputPath(file.basename, fileListName),
			outputFile: null,
			noteHidden: false,
			pendingWrites: previousRun,
			results: [],
			items: block.items,
			startIndex,
			pausedAt: null,
			pausedMs: 0,
		};
		this.activeSession = session;
		this.notify(`▶️ "${title}" started`, { routine: true });
		// Only now, not while the tag is being typed; the sidebar shows it before.
		const problem = targetProblem(tagLine, true, this.settings);
		if (problem) this.notify(`Checklist with timer: ${problem}. This run has no target.`);
		this.onStatusChange();
		return session;
	}

	private normalizedFolder(): string {
		const folder = this.settings.outputFolder.trim();
		return folder ? this.normalizePath(folder) : '';
	}

	private resolveOutputPath(noteName: string, fileListName: string): string {
		const filename = renderFilename(this.settings.filenameTemplate, noteName, fileListName);
		const folder = this.normalizedFolder();
		const rawPath = folder ? `${folder}/${filename}.md` : `${filename}.md`;
		return this.normalizePath(rawPath);
	}

	// Creates the run note, numbering its name ("... timing 2") if something
	// already has it, such as an earlier run the same day. Failing instead would
	// lose the run's times. Creating it can be refused although the lookup finds
	// nothing: the lookup is case-sensitive, most macOS and Windows disks aren't.
	private async createRunNote(session: ActiveSession, content: string): Promise<TFile> {
		for (let n = 1; !session.noteHidden; n++) {
			const path = n === 1 ? session.outputPath : session.outputPath.replace(/\.md$/, ` ${n}.md`);
			const numbering = !this.settings.overwriteExistingFile;
			if (numbering && this.vault.getAbstractFileByPath(path)) continue;
			try {
				const file = await this.vault.create(path, content);
				if (file) return file;
				session.noteHidden = true;
			} catch (err) {
				if (!numbering || !NAME_TAKEN.test(String(err))) throw err;
			}
		}
		throw new Error("Obsidian can't see the new note; does its folder's name start with a dot?");
	}

	// Vault-relative path (no extension) for the `source` property's [[wikilink]] back to
	// the checklist note that was timed — using the full path rather than just
	// the title avoids resolving to the wrong note if another note elsewhere
	// in the vault happens to share the same basename.
	private sourceLinkTarget(session: ActiveSession): string {
		return session.file.path.replace(/\.md$/, '');
	}

	// With updateSummaryEachStep on, refreshes the summary (body block and the
	// five summary properties) from every step checked off so far, and records a
	// missed target as soon as a step shows it. Returns the
	// content unchanged when the setting is off, so the summary is then written
	// only by closeRun.
	private withStepSummary(content: string, { results, target }: ActiveSession): string {
		if (!this.settings.updateSummaryEachStep) return content;
		const summary = buildSummary(results);
		return applySummary(content, summary, [targetMetProperty(targetMet(summary.totalMs, target, false))]);
	}

	// Appends one step's line and, if enabled, refreshes the summary in the same
	// write. session.results already includes this step (handleItemChecked pushes
	// before calling this), so the summary covers it.
	private appendItem(session: ActiveSession, text: string, durationMs: number): Promise<boolean> {
		const write = session.pendingWrites.then(() => this.writeItem(session, text, durationMs));
		session.pendingWrites = write;
		return write;
	}

	private async writeItem(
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
				// until closeRun. The summary keys are empty here and filled by the first
				// step's write (when updateSummaryEachStep is on). `source` is a quoted wikilink
				// so Dataview can link it; `list_name` tells apart checklists that
				// share a note. The target is known from the start, whether it was met
				// isn't.
				const source = yamlQuoted(`[[${this.sourceLinkTarget(session)}]]`);
				const listName = session.listName ? yamlQuoted(session.listName) : '';
				const target = session.target
					? `target: ${formatDuration(session.target.ms)}\ntarget_minutes: ${formatMinutes(session.target.ms)}\n`
					: 'target: \ntarget_minutes: \n';
				const frontmatter =
					`---\nstart: ${formatTimestamp(session.startTime)}\nend: \nstatus: running\n` +
					`source: ${source}\nlist_name: ${listName}\ntotal: \ntotal_minutes: \nlongest: \nlongest_minutes: \nlongest_item: \n` +
					`${target}target_met: \n---\n\n`;
				const header = `${frontmatter}# ${session.title} timing\n\n${barChartHint}${OUTPUT_NOTE_MARKER}\n\n`;
				// The first write also carries the summary, when enabled, so a run that
				// stops after one step already has its totals.
				const firstWrite = this.withStepSummary(header + line, session);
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
					session.outputFile = await this.createRunNote(session, firstWrite);
				}
			} else {
				await this.writeNoteContent(session.outputFile, (current) =>
					this.withStepSummary(appendStepLine(current, line), session),
				);
			}
			return true;
		} catch (err) {
			this.notify(
				`Checklist with timer: failed to write to ${session.outputFile?.path ?? session.outputPath} (${String(err)})`,
				this.resultFileOptions(session),
			);
			return false;
		}
	}

	// Ends the run in progress and writes its final totals to the run note.
	// Says nothing yet: the caller announces it with announceFinish, after a
	// reset if there is one.
	// Does nothing if `session` ended in the meantime, so that a step written
	// late can't end the run after it.
	private async closeRun(
		reason: 'completed' | 'stopped',
		session = this.activeSession,
	): Promise<FinishedRun | null> {
		if (!session || session !== this.activeSession) return null;
		// Before waiting for writes below. A stopped run counts the step it was
		// stopped in, whose time isn't recorded: giving up past the target is a miss.
		const completed = reason === 'completed';
		if (completed) session.lastStepDone = true;
		const activeMs = this.activeMs(session);
		const { target } = session;
		this.activeSession = null;
		this.onStatusChange();

		// A stop, reset or auto-switch can come while a step is still being written.
		await session.pendingWrites;
		const outputFile = session.outputFile;
		let totalMs = 0;
		// Stringified inside the catch rather than storing the raw `unknown` error — narrowing an
		// `unknown` variable with a later truthy check turns it into a bare
		// `{}` for the type checker, which no-base-to-string then flags as
		// unsafe to String().
		let writeError: string | null = null;
		if (outputFile) {
			const summary = buildSummary(session.results);
			totalMs = summary.totalMs;
			try {
				await this.writeNoteContent(outputFile, (current) => {
					// Each property is filled by replacing its whole line; see
					// setFrontmatterLine (utils/summary.ts) for why the match is `.*`. `status` is the finish
					// reason itself: `completed`, or `stopped` (manual stop or auto-switch).
					//
					// `end` uses lastEventTime (the last check-off), not this.now() (the moment
					// closeRun itself runs). For a natural completion those are the same instant,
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
						targetMetProperty(targetMet(activeMs, target, completed)),
					]);
				});
			} catch (err) {
				writeError = String(err);
			}
		}

		return { session, reason, totalMs, targetResult: describeResult(activeMs, target, completed), writeError };
	}

	private announceFinish(
		{ session, reason, totalMs, targetResult, writeError }: FinishedRun,
		// True only for the incidental stop inside handleItemChecked's
		// auto-switch branch: there, "finishing" the old run is a side effect of
		// the user starting a *new* checklist, not something they asked to see —
		// auto-opening the old run's note there would yank them away from the
		// checklist they just started checking off. A stop or reset by hand
		// leaves this false, since the times are then the result they asked for.
		{ suppressAutoOpen = false }: { suppressAutoOpen?: boolean } = {},
	) {
		const outputFile = session.outputFile;
		if (!outputFile) {
			this.notify('Checklist with timer: stopped (no items timed).');
		} else if (writeError !== null) {
			this.notify(
				`Checklist with timer: failed to write total to ${outputFile.path} (${writeError})`,
				{ outputFile },
			);
		} else {
			const suffix = (reason === 'stopped' ? ' (stopped early)' : '') + (targetResult && `, ${targetResult}`);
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

	private checklistAt(content: string, startLine: number): ChecklistBlock | null {
		return this.checklistsIn(content).find(({ block }) => block.startLine === startLine)?.block ?? null;
	}

	private nameAt(file: TFile, content: string, startLine: number): string {
		const checklist = this.checklistsIn(content).find(({ block }) => block.startLine === startLine);
		return checklistName(file.basename, checklist?.listName ?? '');
	}

	// The reset itself: unchecks every step of `expected`, if the note still
	// has that checklist there. Returns null when nothing was unchecked.
	private async uncheckChecklist(
		file: TFile,
		expected: ChecklistBlock,
	): Promise<Reset | null> {
		const texts = expected.items.map((item) => item.text);
		let found: ChecklistBlock | null = null as ChecklistBlock | null;
		let checkedLines: string[] = [];
		let name = file.basename;
		try {
			await this.writeNoteContent(file, (current) => {
				const block = this.checklistAt(current, expected.startLine);
				if (!block || !sameTexts(block, texts)) return null;
				found = block;
				name = this.nameAt(file, current, expected.startLine);
				if (!block.items.some((item) => item.checked)) return null;
				const lines = current.split('\n');
				checkedLines = block.items.map((item) => lines[item.line] ?? '');
				return uncheckBlock(current, block);
			});
		} catch (err) {
			this.notifyResetFailure(file, err);
			return null;
		}
		if (!found) {
			this.notify(`Checklist with timer: "${file.basename}" changed in the note, so its checklist wasn't reset.`);
			return null;
		}
		// Record the reset as the baseline straight away. Otherwise that still
		// says "all checked" until the write's own editor or vault event arrives,
		// and a tick before then (quick in the checklist sidebar) is compared
		// against that and missed.
		const state = this.recordSteps(file, {
			...found,
			items: found.items.map((item) => ({ ...item, checked: false })),
		});
		if (checkedLines.length === 0) return null;
		state.resetFrom = found.items.map((item) => item.checked);
		return {
			name,
			undo: () => this.enqueue(() => this.undoReset(file, expected.startLine, texts, checkedLines)),
		};
	}

	// Puts the check marks a reset removed back, unless the checklist was used
	// or edited since. A run the reset stopped stays stopped.
	private async undoReset(file: TFile, startLine: number, texts: string[], checkedLines: string[]) {
		let before: ChecklistBlock | null = null as ChecklistBlock | null;
		let restored = false;
		try {
			await this.writeNoteContent(file, (current) => {
				const block = this.checklistAt(current, startLine);
				if (!block || !sameTexts(block, texts)) return null;
				if (block.items.some((item) => item.checked) || this.isRunOn(file, startLine)) return null;
				before = block;
				const lines = current.split('\n');
				block.items.forEach((item, index) => {
					lines[item.line] = checkedLines[index] ?? '';
				});
				const next = lines.join('\n');
				const checked = this.checklistAt(next, startLine);
				// Recorded before the write, which can fire editor-change
				// synchronously: the restored marks are not check-offs.
				if (checked) this.recordSteps(file, checked);
				restored = true;
				return next;
			});
		} catch (err) {
			if (before) this.recordSteps(file, before);
			this.notify(`Checklist with timer: failed to undo the reset in ${file.path} (${String(err)})`);
			return;
		}
		if (!restored) {
			this.notify(`Checklist with timer: "${file.basename}" moved or changed since the reset, so it can't be undone.`);
		}
	}

	private notifyReset(message: string, { undo }: Reset) {
		this.notify(message, { undo, durationMs: RESET_NOTICE_DURATION_MS });
	}

	private notifyResetFailure(file: TFile, err: unknown) {
		this.notify(`Checklist with timer: failed to reset checklist in ${file.path} (${String(err)})`);
	}

	// Shared write path for both the output note (appendItem/closeRun)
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
