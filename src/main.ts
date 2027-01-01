import {
	MarkdownFileInfo,
	MarkdownView,
	Notice,
	normalizePath,
	Plugin,
	TFile,
} from 'obsidian';
import {
	DEFAULT_SETTINGS,
	ChecklistTimerSettings,
	ChecklistTimerSettingTab,
} from './settings';
import { SessionManager } from './session-manager';
import { EditorAccess, OpenEditor, VaultAccess } from './timer-port';
import { formatElapsed, formatStatusBar } from './utils/format';
import { computeBarFractions, OUTPUT_NOTE_MARKER, parseDurationMs } from './utils/duration-bars';
import { CHECKLIST_SIDEBAR_VIEW_TYPE, ChecklistSidebarView } from './checklist-sidebar';
import { shouldShowNotice } from './utils/notices';
import {
	CollapsedChecklists,
	isCollapsed,
	removePath,
	renamePath,
	setCollapsed,
} from './utils/collapsed-checklists';

// Status bar tick cadence. formatElapsed only changes visibly every minute
// for the 'hh:mm' format, but ticking every second regardless is simpler
// than reconfiguring the interval whenever the format setting changes, and
// costs nothing noticeable per tick — the interval itself is only alive
// while there's actually something to tick (see start/stopActiveTaskTicker).
const ACTIVE_TASK_TICK_MS = 1_000;
// How often a run with a target time is checked for having passed it.
const TARGET_CHECK_MS = 1_000;

// What data.json holds: the settings, plus sidebar state that isn't a setting.
type PluginData = Partial<ChecklistTimerSettings> & { collapsedChecklists?: CollapsedChecklists };

export default class ChecklistTimerPlugin extends Plugin {
	settings!: ChecklistTimerSettings;
	sessionManager!: SessionManager;
	private collapsedChecklists: CollapsedChecklists = {};
	private statusBarItemEl!: HTMLElement;
	// Not registerInterval()'d — its lifetime is shorter than the plugin's
	// (started only while the status bar item is actually showing), so it's
	// started/stopped by hand and swept up in onunload() instead.
	private activeTaskIntervalId: number | null = null;
	// Separate from the status bar's ticker, which can be turned off in settings.
	private targetIntervalId: number | null = null;

	async onload() {
		await this.loadSettings();

		// The active task timer, shown only while enabled in settings and a
		// session is running. A click toggles pause/resume via
		// SessionManager.togglePause().
		this.statusBarItemEl = this.addStatusBarItem();
		this.statusBarItemEl.addClass('checklist-timer-active-task');
		this.statusBarItemEl.addClass('mod-clickable');
		this.statusBarItemEl.setAttribute('data-tooltip-position', 'top');
		this.statusBarItemEl.hide();
		this.registerDomEvent(this.statusBarItemEl, 'click', () =>
			this.sessionManager.togglePause(),
		);

		this.sessionManager = new SessionManager(
			this.vaultAccess(),
			this.settings,
			() => {
				this.updateActiveTaskStatusBar();
				this.updateTargetTicker();
				for (const view of this.sidebarViews()) view.onRunChanged();
			},
			(message, options) => {
				const sidebarVisible = this.sidebarViews().some((view) => view.isVisible());
				if (!shouldShowNotice(options?.routine ?? false, this.settings.stepNotices, sidebarVisible)) return;
				const notice = new Notice(message, options?.durationMs);
				const undo = options?.undo;
				if (undo) {
					const button = notice.noticeEl.createEl('button', {
						cls: 'checklist-timer-notice-undo',
						text: 'Undo',
					});
					button.addEventListener('click', () => void undo());
				}
				const file = options?.outputFile;
				if (!file) return;
				// noticeEl (not the 1.8.7+ messageEl) so click-to-open still works
				// down to this plugin's minAppVersion.
				notice.noticeEl.addClass('checklist-timer-clickable-notice');
				// Guards against opening the note twice — once via autoOpen below,
				// once more if the user then clicks the same notice (it stays
				// clickable for its full visible duration) — which would otherwise
				// re-run getLeaf(false).openFile() on a file already open there.
				let opened = false;
				const open = () => {
					if (opened) return;
					opened = true;
					this.openOutputFile(file, options?.openInReadingView);
				};
				notice.noticeEl.addEventListener('click', open);
				// autoOpen is already resolved against autoOpenOutputNote (and
				// against the auto-switch edge case) in session-manager.ts — see
				// the NotifyOptions doc comment — so it's read as-is here rather
				// than re-checked against settings.
				if (options?.autoOpen) open();
			},
			Date.now,
			normalizePath,
			this.editorAccess(),
		);

		this.registerView(CHECKLIST_SIDEBAR_VIEW_TYPE, (leaf) => new ChecklistSidebarView(leaf, this));

		this.addRibbonIcon('list-checks', 'Open checklists', () => {
			void this.openSidebar();
		});

		this.addCommand({
			id: 'open-checklist-sidebar',
			name: 'Open checklists',
			callback: () => {
				void this.openSidebar();
			},
		});

		this.addCommand({
			id: 'stop-active-timer',
			name: 'Stop active timer',
			callback: () => {
				void this.sessionManager.stopActiveSession();
			},
		});

		this.addCommand({
			id: 'pause-active-timer',
			name: 'Pause active timer',
			callback: () => {
				this.sessionManager.pauseSession();
			},
		});

		this.addCommand({
			id: 'resume-active-timer',
			name: 'Resume active timer',
			callback: () => {
				this.sessionManager.resumeSession();
			},
		});

		this.addCommand({
			id: 'reset-active-checklist',
			name: 'Reset active checklist',
			callback: () => {
				void this.sessionManager.resetActiveChecklist();
			},
		});

		this.addSettingTab(new ChecklistTimerSettingTab(this.app, this));

		// Reading view only (see docs/design.md/the bar chart brief) — this
		// post-processor runs on Reading view's rendered HTML, a separate path
		// from Live Preview/Source mode's CodeMirror editor, which this plugin
		// deliberately does not touch for this feature (an earlier attempt at
		// injecting into Live Preview crashed the plugin with internal
		// CodeMirror errors).
		this.registerMarkdownPostProcessor((el, ctx) => {
			if (!this.settings.showReadingViewBarChart) return;
			// Scopes rendering to this plugin's own output notes — without this,
			// any rendered list item elsewhere that happens to read
			// "HH:MM:SS - text" (e.g. a personal log entry) would get a fake bar
			// too. getSectionInfo's `text` is the whole document's raw source
			// (not just this element's section), so these checks are accurate
			// regardless of which part of the note this particular call covers.
			// A null sectionInfo (which the Obsidian API says can happen) fails
			// closed — no bar — rather than risk a false positive elsewhere.
			const sectionInfo = ctx.getSectionInfo(el);
			if (!sectionInfo) return;
			// Two independent signals, both required. The "## In order" heading
			// alone (OUTPUT_NOTE_MARKER) is a generic string a workout log or a
			// cooking-times note could plausibly carry alongside HH:MM:SS list
			// items — an acceptable false-positive risk while this was opt-in,
			// but not now that it renders for everyone by default. The plugin's
			// own output notes also always carry a `longest:` frontmatter key,
			// written the moment the note is created (filled in from the first
			// check-off, or only at finish when updateSummaryEachStep is off — see
			// session-manager.ts), which a stray note won't have.
			if (!sectionInfo.text.includes(OUTPUT_NOTE_MARKER)) return;
			if (!/^longest:/m.test(sectionInfo.text)) return;
			this.renderDurationBars(el);
		});

		// Records what's already checked when a note opens, so the first tick in
		// it is seen as a check-off. Without this the first change itself becomes
		// the baseline, and a checklist with one step left never resets.
		this.registerEvent(
			this.app.workspace.on('file-open', (file) => {
				if (file) void this.recordBaseline(file);
			}),
		);
		this.app.workspace.onLayoutReady(() => {
			// Notes already open when the plugin loads fire no file-open.
			for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
				if (leaf.view instanceof MarkdownView && leaf.view.file) void this.recordBaseline(leaf.view.file);
			}
		});

		this.registerEvent(
			this.app.workspace.on('editor-change', (editor, info) => {
				const file = this.resolveFile(info);
				if (!file) return;
				void this.sessionManager.handleFileContent(file, editor.getValue());
			}),
		);

		// Catches check-offs that never pass through a live editor — e.g. the
		// Checklist plugin's sidebar view, or Reading View, both of which write
		// to the file directly via the Vault API. editor-change alone missed
		// these, and previously only "worked" by accident when the note also
		// happened to be open in an editor that received the synced change.
		// SessionManager's block-state cache diffs against previous state, so
		// a change already seen via editor-change is a harmless no-op here.
		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				void this.app.vault.cachedRead(file).then((content) => {
					void this.sessionManager.handleFileContent(file, content);
				});
			}),
		);

		// Here rather than in the sidebar, so collapsed checklists follow their
		// note while the sidebar is closed too.
		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) =>
				this.updateCollapsed(renamePath(this.collapsedChecklists, oldPath, file.path)),
			),
		);
		this.registerEvent(
			this.app.vault.on('delete', (file) =>
				this.updateCollapsed(removePath(this.collapsedChecklists, file.path)),
			),
		);
	}

	isCollapsed(path: string, listName: string): boolean {
		return isCollapsed(this.collapsedChecklists, path, listName);
	}

	setCollapsed(path: string, listName: string, collapsed: boolean) {
		this.updateCollapsed(setCollapsed(this.collapsedChecklists, path, listName, collapsed));
	}

	private updateCollapsed(next: CollapsedChecklists) {
		if (next === this.collapsedChecklists) return;
		this.collapsedChecklists = next;
		// Not saveSettings(): no setting changed, so nothing needs redrawing.
		void this.writeData();
	}

	onunload() {
		this.stopActiveTaskTicker();
		this.stopTargetTicker();
	}

	private async recordBaseline(file: TFile) {
		if (file.extension !== 'md') return;
		this.sessionManager.seedBlockState(file, await this.app.vault.cachedRead(file));
	}

	// Opens the checklist sidebar in the right sidebar, or shows it if it's
	// already open.
	private async openSidebar() {
		const existing = this.app.workspace.getLeavesOfType(CHECKLIST_SIDEBAR_VIEW_TYPE)[0];
		const leaf = existing ?? this.app.workspace.getRightLeaf(false);
		if (!leaf) return;
		if (!existing) await leaf.setViewState({ type: CHECKLIST_SIDEBAR_VIEW_TYPE, active: true });
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	private sidebarViews(): ChecklistSidebarView[] {
		return this.app.workspace
			.getLeavesOfType(CHECKLIST_SIDEBAR_VIEW_TYPE)
			.map((leaf) => leaf.view)
			.filter((view): view is ChecklistSidebarView => view instanceof ChecklistSidebarView);
	}

	private resolveFile(info: MarkdownView | MarkdownFileInfo): TFile | null {
		return info.file ?? null;
	}

	// Finds rendered list items that look like an output note's timed-item
	// lines (see utils/duration-bars.ts) and gives each one a small bar sized
	// relative to the slowest duration among the items in this same call. A
	// single list (e.g. the "In order" list, or the "Slowest first" list) is
	// always rendered as one call rather than split across several, so
	// computing the max within just this call's items is enough — no need to
	// read the rest of the note to find the true document-wide max, since
	// every list in this note format contains the same full set of items.
	private renderDurationBars(el: HTMLElement) {
		const candidates = Array.from(el.querySelectorAll('li'))
			.map((li) => ({ li, durationMs: parseDurationMs(li.textContent?.trim() ?? '') }))
			.filter((entry): entry is { li: HTMLLIElement; durationMs: number } => entry.durationMs !== null);
		if (candidates.length === 0) return;

		const fractions = computeBarFractions(candidates.map((entry) => entry.durationMs));
		candidates.forEach(({ li }, index) => {
			// The post-processor contract doesn't guarantee every call gets a
			// fresh element (e.g. a re-render pass while the note, written
			// incrementally, is open in Reading view) — skip rather than stack a
			// second bar under an item that already has one.
			if (li.querySelector('.checklist-timer-bar-track')) return;
			const track = li.createDiv({ cls: 'checklist-timer-bar-track' });
			const fill = track.createDiv({ cls: 'checklist-timer-bar-fill' });
			fill.style.width = `${Math.round((fractions[index] ?? 0) * 100)}%`;
		});
	}

	// Shared by the finish notice's click handler and its autoOpenOutputNote
	// auto-open — openInReadingView is only ever set on the finish notice
	// (see NotifyOptions), so both paths land in the same place either way.
	// Takes the TFile directly (NotifyOptions.outputFile) rather than a path
	// to resolve — SessionManager already holds the live TFile it just wrote
	// to, so there's no separate lookup here to race a rename/delete.
	private openOutputFile(file: TFile, openInReadingView?: boolean) {
		const openState = openInReadingView ? { state: { mode: 'preview' } } : undefined;
		void this.app.workspace.getLeaf(false).openFile(file, openState);
	}

	// Wraps the real Vault so SessionManager gets a proper TFile-or-null from
	// getExistingFile — real Obsidian's getAbstractFileByPath can return a
	// TFolder, and `instanceof TFile` (only usable here, where the real
	// Obsidian module is actually loaded — see the VaultAccess doc comment in
	// timer-port.ts) is what tells the two apart.
	private vaultAccess(): VaultAccess {
		const vault = this.app.vault;
		return {
			getAbstractFileByPath: (path) => vault.getAbstractFileByPath(path),
			getExistingFile: (path) => {
				const file = vault.getAbstractFileByPath(path);
				return file instanceof TFile ? file : null;
			},
			createFolder: (path) => vault.createFolder(path),
			create: (path, content) => vault.create(path, content),
			read: (file) => vault.read(file),
			modify: (file, content) => vault.modify(file, content),
		};
	}

	// Finds a live editor for `path` across every open pane (not just the
	// active one), so SessionManager can write through it instead of
	// straight to disk — see the EditorAccess doc comment in timer-port.ts.
	private editorAccess(): EditorAccess {
		return {
			getOpenEditor: (path: string): OpenEditor | null => {
				let found: OpenEditor | null = null;
				this.app.workspace.iterateAllLeaves((leaf) => {
					if (found) return;
					const view = leaf.view;
					if (view instanceof MarkdownView && view.file?.path === path) {
						found = view.editor;
					}
				});
				return found;
			},
		};
	}

	// Hidden whenever the setting is off or nothing is running (acceptance
	// criteria: no task running, or the feature disabled, means no status bar
	// item at all — not just an empty one). Mirrors the compact "⏱ item: time"
	// shape of the per-item notices (see SessionManager), plus a trailing
	// action icon (– ⏸ / – ▶) for what a click does (see formatStatusBar),
	// instead of spelling out "Checklist with timer: running" — one glance, not a
	// sentence.
	private updateActiveTaskStatusBar() {
		if (!this.settings.showActiveTaskTimer) {
			this.statusBarItemEl.hide();
			this.stopActiveTaskTicker();
			return;
		}
		const task = this.sessionManager.getActiveTask();
		if (!task) {
			this.statusBarItemEl.hide();
			this.stopActiveTaskTicker();
			return;
		}
		// While paused, freeze the elapsed time at the pause instant and swap
		// the icon — otherwise the status bar would keep ticking up even
		// though no item is accumulating time.
		const reference = task.pausedAt ?? Date.now();
		const elapsed = formatElapsed(reference - task.startTime, this.settings.activeTaskTimerFormat);
		const paused = task.pausedAt !== null;
		this.statusBarItemEl.setText(formatStatusBar(task.name, elapsed, paused));
		this.statusBarItemEl.setAttribute('aria-label', paused ? 'Resume timer' : 'Pause timer');
		this.statusBarItemEl.show();
		if (paused) {
			// The readout is frozen — no reason to keep waking once a second
			// through what could be a long break. resumeSession fires
			// onStatusChange again, which lands back here and restarts it.
			this.stopActiveTaskTicker();
		} else {
			this.startActiveTaskTicker();
		}
	}

	// Only ticks while the status bar item actually has something to show —
	// cheap per-tick, but no reason to run once a second for the plugin's
	// entire lifetime when most of that time nothing is being timed.
	private startActiveTaskTicker() {
		if (this.activeTaskIntervalId !== null) return;
		this.activeTaskIntervalId = window.setInterval(
			() => this.updateActiveTaskStatusBar(),
			ACTIVE_TASK_TICK_MS,
		);
	}

	private stopActiveTaskTicker() {
		if (this.activeTaskIntervalId === null) return;
		window.clearInterval(this.activeTaskIntervalId);
		this.activeTaskIntervalId = null;
	}

	// An interval rather than one timeout for the whole target: a timeout stands
	// still while the computer sleeps, the run's clock doesn't.
	private updateTargetTicker() {
		if (!this.sessionManager.awaitsTarget()) {
			this.stopTargetTicker();
			return;
		}
		if (this.targetIntervalId !== null) return;
		this.targetIntervalId = window.setInterval(() => {
			this.sessionManager.checkTarget();
			this.updateTargetTicker();
		}, TARGET_CHECK_MS);
	}

	private stopTargetTicker() {
		if (this.targetIntervalId === null) return;
		window.clearInterval(this.targetIntervalId);
		this.targetIntervalId = null;
	}

	async loadSettings() {
		// Note the flip of showReadingViewBarChart to default-on only reaches
		// fresh installs and users who never triggered a saveSettings() write —
		// anyone with the old `false` persisted in data.json keeps it, by
		// design. No migration: a write-on-load force-flip can't tell a
		// deliberate opt-out from a `false` persisted as a side-effect of
		// saving some unrelated setting, and that machinery isn't worth it for
		// a cosmetic default. Existing users (the author included) enable it
		// once per vault; called out in the release notes.
		const { collapsedChecklists, ...settings } = ((await this.loadData()) ?? {}) as PluginData;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, settings);
		this.collapsedChecklists = collapsedChecklists ?? {};
	}

	// data.json changed outside this Obsidian window, e.g. by sync (Obsidian
	// 1.5.7+). Without rereading it, the next collapse would write this window's
	// old settings over the new ones.
	async onExternalSettingsChange() {
		await this.loadSettings();
		this.applySettings();
	}

	private async writeData() {
		const data: PluginData = { ...this.settings, collapsedChecklists: this.collapsedChecklists };
		await this.saveData(data);
	}

	async saveSettings() {
		await this.writeData();
		this.applySettings();
	}

	private applySettings() {
		this.sessionManager.updateSettings(this.settings);
		this.updateActiveTaskStatusBar();
		for (const view of this.sidebarViews()) void view.refresh();
	}
}
