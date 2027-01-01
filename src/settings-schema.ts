import { TimeFormat } from './utils/format';

// When the routine progress notices appear (see NotifyOptions.routine).
export type StepNotices = 'sidebar-hidden' | 'always' | 'never';

// Plain data shape for settings, kept free of any Obsidian runtime import so
// it (and anything that only needs it, like SessionManager) can be unit
// tested without a real Obsidian environment. The UI (ChecklistTimerSettingTab
// in settings.ts) does need real Obsidian classes and is not unit tested.
export interface ChecklistTimerSettings {
	// A list is a checklist, shown in the checklist sidebar, when the line
	// immediately above it contains this tag (same convention as the Checklist
	// plugin). The timed tag alone also makes a list a checklist.
	checklistTag: string;
	// When false (default), a checklist whose steps are all checked drops out
	// of the checklist sidebar, as in the Checklist plugin.
	showCompletedChecklists: boolean;
	// When the routine notices (run started, a step's time, target passed,
	// paused, resumed) appear. Default 'sidebar-hidden': the checklist sidebar shows the same
	// thing, and the notices appear in the same top-right corner it sits in.
	stepNotices: StepNotices;
	// A checklist is timed when the line immediately above it contains this
	// tag (same convention as the Checklist plugin). See docs/design.md.
	timedTag: string;
	// Within a timed checklist, whichever item's text contains this tag is
	// the start item. If no item has it, the first item is the start item.
	startTag: string;
	// On the line above a timed checklist, this tag with a time after it
	// (#target/15m) sets how long a run should take at most. See
	// utils/target-time.ts.
	targetTag: string;
	// Only one session can run at a time (see docs/design.md). When true, starting
	// a second timed checklist while one is running automatically stops the
	// first (saving whatever it had timed) and starts the new one. When
	// false, the second checklist is blocked instead — its check-offs are
	// not tracked until the first session ends.
	autoSwitchSessions: boolean;
	// Vault-relative folder for timing output notes. Empty = vault root.
	outputFolder: string;
	// Supports {{date}}, {{title}} and {{list}} placeholders (see renderFilename).
	filenameTemplate: string;
	// When true (default), a finished checklist, timed or not, has every item
	// unchecked, so a recurring process (e.g. a weekly review template) is
	// ready to use again without manual cleanup. Finished means every item is
	// checked, or a timed run reached its last item. A manual stop doesn't
	// count — an intentionally incomplete run leaves the checklist as-is.
	resetOnCompletion: boolean;
	// Show the currently timed item and its elapsed time in the status bar.
	// Default on — it's the plugin's main "yes, it's working" signal.
	showActiveTaskTimer: boolean;
	// Time format for the status bar elapsed time (see utils/format.ts).
	activeTaskTimerFormat: TimeFormat;
	// When true, whatever file already exists at the resolved output path —
	// not necessarily one this plugin wrote — is fully replaced (old content
	// discarded) instead of the new note getting a numbered name.
	// outputFolder/filenameTemplate are both user-configurable, so this can
	// collide with an unrelated, manually authored note of the same name.
	// Default off — silently discarding a file's contents is a data-loss
	// risk, so it's an opt-in convenience rather than the default.
	overwriteExistingFile: boolean;
	// When true, each timed item gets a small rendered bar next to it, sized
	// relative to the slowest item, when the output note is viewed in
	// Reading view. Computed at render time (not write time), so it applies
	// to both the "In order" and "Slowest first" lists. Reading view only;
	// Live Preview/Source mode are a separate rendering path and are
	// intentionally not touched. Default on — seeing which item was the
	// bottleneck at a glance (rather than comparing HH:MM:SS by eye) is the
	// whole point of the output note, so it's on unless the user opts out.
	showReadingViewBarChart: boolean;
	// When true (default), the output note is opened automatically the
	// moment a session finishes (completed or stopped early) — the same note
	// the finish notice already links to, just without needing the click.
	autoOpenOutputNote: boolean;
	// When true (default), the run note's summary (the slowest-first list, the
	// Total line) and its summary properties are rewritten after every
	// check-off, so a run that never finishes still has them. When false, they
	// are written only when the run ends. The step lines themselves are always
	// written as you go either way. See docs/design.md, "Output / data storage".
	updateSummaryEachStep: boolean;
}

export const DEFAULT_SETTINGS: ChecklistTimerSettings = {
	checklistTag: '#checklist',
	showCompletedChecklists: false,
	stepNotices: 'sidebar-hidden',
	timedTag: '#Timed',
	startTag: '#Start',
	targetTag: '#target',
	autoSwitchSessions: true,
	outputFolder: '',
	filenameTemplate: '{{date}} {{title}} timing',
	resetOnCompletion: true,
	showActiveTaskTimer: true,
	activeTaskTimerFormat: 'mm:ss',
	overwriteExistingFile: false,
	showReadingViewBarChart: true,
	autoOpenOutputNote: true,
	updateSummaryEachStep: true,
};
