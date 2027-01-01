import type { TFile } from 'obsidian';

// The narrow slice of Obsidian's Vault API that SessionManager needs. Lets
// tests supply an in-memory fake instead of a real Obsidian App/Vault — the
// `obsidian` npm package is types-only and has no runtime implementation.
export interface VaultAccess {
	getAbstractFileByPath(path: string): unknown;
	// Like getAbstractFileByPath, but returns null unless the path is a real
	// note (TFile) — never a folder mistyped as one. Real Obsidian's
	// getAbstractFileByPath can return a TFolder, and the correct guard is
	// `instanceof TFile`; session-manager.ts can't do that check itself since
	// the `obsidian` npm package is types-only (no runtime `TFile` class to
	// check against outside a real Obsidian host — see FakeVault in
	// session-manager.test.ts), so this is a port, same as EditorAccess below.
	getExistingFile(path: string): TFile | null;
	createFolder(path: string): Promise<unknown>;
	// Null when the file was created but Obsidian doesn't index it (a path with
	// a dot-prefixed folder); its types don't say so.
	create(path: string, content: string): Promise<TFile | null>;
	read(file: TFile): Promise<string>;
	modify(file: TFile, content: string): Promise<void>;
}

// The narrow slice of Obsidian's Workspace that SessionManager needs to write
// safely into a note that might already be open in a live editor. When a
// pane has the target note open, writing through *that* editor keeps it as
// the single source of truth; writing straight to disk instead (vault.modify)
// risks the editor's own — possibly stale — buffer being saved back
// afterwards and silently clobbering the write. See docs/history.md ("A note the plugin
// writes to could lose data") for the concrete failure mode this avoids.
export interface EditorAccess {
	// Returns a handle for the editor currently displaying `path` in some
	// pane, or null if the note isn't open anywhere.
	getOpenEditor(path: string): OpenEditor | null;
}

// Matches the subset of Obsidian's real `Editor` that writeNoteContent
// needs — Obsidian's Editor already satisfies this structurally.
export interface OpenEditor {
	getValue(): string;
	setValue(value: string): void;
}

export interface NotifyOptions {
	// The output note to open (in the active leaf) if the user clicks the
	// notice — used for the finish notice so it doubles as a shortcut to the
	// result note. Carries the TFile itself rather than a path string so a
	// click/auto-open can't race a rename/move: Obsidian updates a TFile's
	// .path in place rather than issuing a new object, so the reference
	// stays valid without a second, potentially-stale lookup.
	outputFile?: TFile;
	// Overrides Obsidian's default auto-dismiss timeout (ms) for this notice.
	durationMs?: number;
	// Only set on the finish notice (and only when showReadingViewBarChart is
	// on) — tells the click handler to open outputFile straight into Reading
	// view instead of whatever mode the leaf would otherwise default to.
	// Deliberately per-notice rather than a blanket check against the
	// setting at click time: several other notices during a session also
	// carry an outputFile (e.g. the per-item "⏱ ..." notice, via
	// resultFileOptions), and forcing those into Reading view too would
	// yank a still-in-progress session's note out from under the user while
	// they're mid-edit.
	openInReadingView?: boolean;
	// True only for the session-finish notice, and only when
	// autoOpenOutputNote is on and this isn't the incidental stop of an
	// auto-switch (see announceFinish's suppressAutoOpen) — tells main.ts to
	// open outputFile immediately, not just on click. Resolved here rather
	// than left for main.ts to re-check the setting, so main.ts can treat
	// every flag on this object the same way (read, don't reinterpret).
	// Per-item notices also carry an outputFile (so they stay clickable) but
	// never set this, since opening the note on every single check-off
	// would be disruptive rather than helpful.
	autoOpen?: boolean;
	// True for the routine progress notices (run started, a step's time,
	// target passed, paused, resumed), which the checklist sidebar also shows. main.ts may
	// leave these out, per the stepNotices setting. Never set on the finish
	// notice or on warnings: those always show, since without them a check-off
	// that wasn't timed would go unnoticed.
	routine?: boolean;
	// Set on reset notices: adds an Undo button that calls this, which puts
	// the check marks back.
	undo?: () => Promise<void>;
}

export type Notifier = (message: string, options?: NotifyOptions) => void;
