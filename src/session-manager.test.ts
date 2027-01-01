import { describe, it, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import type { TFile } from 'obsidian';
import { SessionManager } from './session-manager';
import { DEFAULT_SETTINGS, ChecklistTimerSettings } from './settings-schema';
import type { EditorAccess, NotifyOptions, OpenEditor, VaultAccess } from './timer-port';

// In-memory stand-in for Obsidian's Vault — real TFile objects are opaque to
// SessionManager (it never inspects them beyond passing them back into
// read()/modify()), so a plain object with a `path` is a faithful enough
// double.
class FakeVault implements VaultAccess {
	// Output notes created via create() — the only files SessionManager ever
	// creates itself, so this also doubles as "does an output note exist yet".
	files = new Map<string, string>();
	folders = new Set<string>();
	// Any other on-disk content a test seeds — models a source checklist note
	// that was never create()'d by SessionManager but can still be read()/
	// modify()'d (e.g. by the reset-on-completion feature).
	disk = new Map<string, string>();
	// Test hook: makes the next modify() call reject, to exercise write-failure paths.
	failNextModify = false;
	// Test hook: makes the next modify() call for this specific path reject —
	// lets a test target one write (e.g. the reset) when another modify()
	// call (e.g. the finish footer) legitimately happens first in the same tick.
	failModifyForPath: string | null = null;
	// Test hook: when set, create()/modify() await this before proceeding —
	// lets a test pause mid-write to inspect state during the await window
	// (e.g. between the last item's check-off and closeRun completing).
	gate: Promise<void> | null = null;

	getAbstractFileByPath(path: string): unknown {
		if (this.files.has(path) || this.folders.has(path)) return { path };
		return null;
	}

	// Mirrors real Obsidian's TFile/TFolder distinction: only a path tracked
	// in `files` (created via create(), never createFolder()) counts.
	getExistingFile(path: string): TFile | null {
		return this.files.has(path) ? ({ path } as unknown as TFile) : null;
	}

	async createFolder(path: string): Promise<unknown> {
		this.folders.add(path);
		return { path };
	}

	async create(path: string, content: string): Promise<TFile> {
		if (this.gate) await this.gate;
		if (this.files.has(path) || this.folders.has(path)) {
			throw new Error('File already exists.');
		}
		this.files.set(path, content);
		return { path } as unknown as TFile;
	}

	async read(file: TFile): Promise<string> {
		const path = (file as unknown as { path: string }).path;
		if (this.files.has(path)) return this.files.get(path) as string;
		if (this.disk.has(path)) return this.disk.get(path) as string;
		throw new Error(`read missing file: ${path}`);
	}

	async modify(file: TFile, content: string): Promise<void> {
		if (this.gate) await this.gate;
		const path = (file as unknown as { path: string }).path;
		if (this.failNextModify || this.failModifyForPath === path) {
			this.failNextModify = false;
			this.failModifyForPath = null;
			throw new Error('simulated disk error');
		}
		if (this.files.has(path)) {
			this.files.set(path, content);
		} else {
			this.disk.set(path, content);
		}
	}

	// Test helper: find the single stored file whose path contains `needle`.
	findContent(needle: string): string | undefined {
		const path = [...this.files.keys()].find((p) => p.includes(needle));
		return path ? this.files.get(path) : undefined;
	}
}

// Stand-in for Obsidian's Editor — just enough surface (getValue/setValue)
// for writeNoteContent to treat it as the source of truth when a note is
// open in a pane, instead of falling back to FakeVault's read/modify.
class FakeEditor implements OpenEditor {
	// Test hook: fired from inside setValue, as the real editor's
	// editor-change can be.
	onChange: ((content: string) => void) | null = null;
	constructor(private content: string) {}
	getValue(): string {
		return this.content;
	}
	setValue(value: string): void {
		this.content = value;
		this.onChange?.(value);
	}
}

class FakeEditorAccess implements EditorAccess {
	private editors = new Map<string, FakeEditor>();

	// Simulates the note at `path` being open in a pane with `content` as the
	// editor's current (possibly unsaved) buffer.
	open(path: string, content: string): FakeEditor {
		const editor = new FakeEditor(content);
		this.editors.set(path, editor);
		return editor;
	}

	getOpenEditor(path: string): OpenEditor | null {
		return this.editors.get(path) ?? null;
	}
}

function sourceFile(path: string): TFile {
	const basename = path.replace(/\.md$/, '');
	return { path, basename } as unknown as TFile;
}

// Manually advanceable clock so recorded durations are exact and tests don't
// depend on wall-clock timing.
class FakeClock {
	private time = 0;
	now = (): number => this.time;
	advance(ms: number) {
		this.time += ms;
	}
}

function makeManager(
	vault: FakeVault,
	clock: FakeClock,
	overrides: Partial<ChecklistTimerSettings> = {},
	normalizePath: (path: string) => string = (path) => path,
	editorAccess?: EditorAccess,
) {
	const notices: string[] = [];
	const noticeOptions: (NotifyOptions | undefined)[] = [];
	let statusChangeCount = 0;
	const settings: ChecklistTimerSettings = { ...DEFAULT_SETTINGS, ...overrides };
	const manager = new SessionManager(
		vault,
		settings,
		() => {
			statusChangeCount++;
		},
		(message, options) => {
			notices.push(message);
			noticeOptions.push(options);
		},
		clock.now,
		normalizePath,
		editorAccess,
	);
	return { manager, notices, noticeOptions, getStatusChangeCount: () => statusChangeCount };
}

describe('SessionManager — basic sequential timing', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('times each item as the gap since the previous check-off and appends incrementally', async () => {
		const { manager, notices } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');

		const baseline = '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n';
		await manager.handleFileContent(file, baseline);
		assert.equal(vault.files.size, 0, 'baseline scan must not fire events');

		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		assert.ok(notices.includes('▶️ "Week Plan" started'));
		assert.equal(vault.files.size, 0, 'starting the clock does not create the note yet');

		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.equal(
			vault.findContent('Week Plan timing'),
			'---\nstart: 1970-01-01T00:00:00\nend: \nstatus: running\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:05\ntotal_minutes: 0.1\nlongest: 00:00:05\nlongest_minutes: 0.1\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n' +
				'## Slowest first\n\n- 00:00:05 - Two\n\n**Total:** 00:00:05\n\n' +
				'## In order\n\n- 00:00:05 - Two\n',
		);

		clock.advance(3_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		assert.equal(
			vault.findContent('Week Plan timing'),
			'---\nstart: 1970-01-01T00:00:00\nend: 1970-01-01T00:00:08\nstatus: completed\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:08\ntotal_minutes: 0.1\nlongest: 00:00:05\nlongest_minutes: 0.1\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n' +
				'## Slowest first\n\n' +
				'- 00:00:05 - Two\n' +
				'- 00:00:03 - Three\n' +
				'\n**Total:** 00:00:08\n\n' +
				'## In order\n\n' +
				'- 00:00:05 - Two\n' +
				'- 00:00:03 - Three\n',
		);
		assert.ok(notices.some((n) => n.includes('finished in') && n.includes('click to open')));
	});

	it('appends the slowest-first summary + Total instead of dropping them when the "## In order" marker is gone from the body', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		// Simulate the heading being renamed/removed (e.g. edited in an open
		// pane, or restructured by another plugin) before the session finishes.
		const outputPath = [...vault.files.keys()].find((p) => p.includes('Week Plan timing'));
		assert.ok(outputPath);
		vault.files.set(outputPath, vault.files.get(outputPath)!.replace('## In order\n\n', ''));

		clock.advance(3_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('## Slowest first\n\n- 00:00:05 - Two\n- 00:00:03 - Three\n\n**Total:** 00:00:08\n'));
		assert.match(content ?? '', /total: 00:00:08/);
		assert.ok(notices.some((n) => n.includes('finished in') && n.includes('click to open')));
	});

	it('does not time items before the start item', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		const content = '#timed\n- [ ] Prep (not timed)\n- [ ] #start Kickoff\n- [ ] Next\n';

		await manager.handleFileContent(file, content);
		await manager.handleFileContent(
			file,
			'#timed\n- [x] Prep (not timed)\n- [ ] #start Kickoff\n- [ ] Next\n',
		);
		assert.equal(vault.files.size, 0, 'checking a pre-start item must be a no-op');
	});

	it('silently ignores checking an item when nothing has been started', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		const content = '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n';

		await manager.handleFileContent(file, content);
		// "Two" checked without ever checking "Start" first.
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [x] Two\n- [ ] Three\n');

		assert.equal(vault.files.size, 0);
		assert.deepEqual(notices, [], 'no active session — no unrelated notice should fire');
	});

	it('manual stop finalizes early with a distinguishing suffix', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(10_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		await manager.stopActiveSession();

		const content = vault.findContent('Note timing');
		assert.ok(content?.includes('**Total:** 00:00:10\n'));
		assert.ok(!content?.includes('stopped early'), 'the body Total line is always just the duration');
		assert.ok(!content?.includes('Three'), 'unchecked item must not appear');
		assert.ok(
			notices.some((n) => n.includes('finished in') && n.includes('(stopped early)')),
		);
	});

	it('stopping with nothing timed writes no file', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		await manager.stopActiveSession();

		assert.equal(vault.files.size, 0);
		assert.ok(notices.includes('Checklist with timer: stopped (no items timed).'));
	});

	it('finishing fires a single clickable notice with the duration and a longer timeout', async () => {
		const { manager, notices, noticeOptions } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(7_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		const finishIndex = notices.findIndex((n) => n.includes('finished in 00:00:07'));
		assert.notEqual(finishIndex, -1, 'a single finish notice with the total duration should fire');
		assert.ok(notices[finishIndex]?.includes('click to open'), 'it should read as a CTA');
		assert.equal(
			notices.filter((n) => n.includes('finished in') || n.includes('saved timing to')).length,
			1,
			'only one notice should fire at session end, not two',
		);

		const outputPath = [...vault.files.keys()][0];
		assert.equal(
			noticeOptions[finishIndex]?.outputFile?.path,
			outputPath,
			'the finish notice should carry the output file so it can be opened on click',
		);
		assert.ok(
			(noticeOptions[finishIndex]?.durationMs ?? 0) > 5000,
			'the finish notice should stay visible longer than Obsidian’s default',
		);
		assert.equal(
			noticeOptions[finishIndex]?.autoOpen,
			true,
			'only the finish notice should be eligible for auto-opening the output note',
		);
		assert.ok(
			noticeOptions.filter((options) => options?.autoOpen).length === 1,
			'per-item notices must not set autoOpen even though they also carry outputFile',
		);
	});

	it('does not fire a misleading per-item notice when the write actually fails', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');

		// First item creates the file successfully...
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.ok(notices.some((n) => n.includes('⏱ 00:00:01 - Two')));

		// ...but the write for the second item fails.
		vault.failNextModify = true;
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		assert.ok(
			notices.some((n) => n.includes('failed to write to')),
			'the failure must be reported',
		);
		assert.ok(
			!notices.some((n) => n.includes('⏱ 00:00:01 - Three')),
			'no success-looking notice should fire for an item that was never actually saved',
		);
	});

	it('stopActiveSession with no session running just notifies', async () => {
		const { manager, notices } = makeManager(vault, clock);
		await manager.stopActiveSession();
		assert.deepEqual(notices, ['Checklist with timer: no active timer.']);
	});
});

describe('SessionManager — output note frontmatter', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('captures the session start time even though the note itself is created later, on the first timed item', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		// Time passes between the start item and the first note-creating
		// check-off — the frontmatter's `start` must still reflect the former,
		// not the latter.
		clock.advance(4_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(
			content?.startsWith('---\nstart: 1970-01-01T00:00:00\n'),
			`start should be the session's start time, not the note's creation time:\n${content}`,
		);
	});

	it('with updateSummaryEachStep off, leaves end/total/longest empty until the session finishes', async () => {
		const { manager } = makeManager(vault, clock, { updateSummaryEachStep: false });
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nend: \n'));
		assert.ok(content?.includes('\ntotal: \n'));
		assert.ok(content?.includes('\nlongest: \n'));
	});

	it('fills in end/total/longest on finish, with longest matching the slowest item', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(2_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nend: 1970-01-01T00:00:07\n'));
		assert.ok(content?.includes('\ntotal: 00:00:07\n'));
		assert.ok(
			content?.includes('\nlongest: 00:00:05\n'),
			'longest must be Three\'s 5s, not the 2s of Two',
		);
	});

	it('fills in end/total/longest on a manual stop too, with no "(stopped early)" suffix anywhere in the note', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(3_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		// An idle gap between the last check-off and the stop command itself —
		// `end` must reflect the former (the last metered instant), not the
		// latter, so `end - start` stays equal to `total` rather than
		// over-counting the idle tail. See closeRun's comment on this.
		clock.advance(10 * 60_000);
		await manager.stopActiveSession();

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nend: 1970-01-01T00:00:03\n'), 'end must be the last check-off, not the later stop time');
		assert.ok(content?.includes('\ntotal: 00:00:03\n'));
		assert.ok(content?.includes('\nlongest: 00:00:03\n'));
		assert.ok(content?.includes('**Total:** 00:00:03\n'));
		assert.ok(!content?.includes('stopped early'));
	});

	it('still fills in end/total/longest when the placeholder lines no longer have their exact original spacing', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		// Simulates Obsidian rewriting the note's raw frontmatter out from
		// under us — e.g. its Properties panel (shown while the note is open
		// in a pane, a documented case here via autoOpenOutputNote/
		// EditorAccess) strips the trailing space from an empty `end: ` down
		// to `end:` when it re-serializes the YAML block. The fill-in must
		// still find and replace these lines, not silently no-op.
		const outputPath = [...vault.files.keys()][0] as string;
		const rewritten = (vault.files.get(outputPath) as string)
			.replace('end: \n', 'end:\n')
			.replace('total: \n', 'total:\n')
			.replace('longest: \n', 'longest:\n');
		vault.files.set(outputPath, rewritten);

		await manager.stopActiveSession();

		const content = vault.files.get(outputPath);
		assert.ok(content?.includes('\nend: 1970-01-01T00:00:01\n'));
		assert.ok(content?.includes('\ntotal: 00:00:01\n'));
		assert.ok(content?.includes('\nlongest: 00:00:01\n'));
	});
});

describe('SessionManager — reading view bar chart hint', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('omits the hint when the setting is off', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(!content?.includes('[!tip]'), `hint should not appear:\n${content}`);
	});

	it('writes a static hint pointing at Reading view once, right after the note is created', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: true });
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		clock.advance(3_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		const content = vault.findContent('Week Plan timing');
		assert.equal(
			content,
			'---\nstart: 1970-01-01T00:00:00\nend: 1970-01-01T00:00:08\nstatus: completed\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:08\ntotal_minutes: 0.1\nlongest: 00:00:05\nlongest_minutes: 0.1\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n' +
				'> [!tip] Switch to Reading view (📖 the book icon) to see each item as a bar chart.\n\n' +
				'## Slowest first\n\n' +
				'- 00:00:05 - Two\n' +
				'- 00:00:03 - Three\n' +
				'\n**Total:** 00:00:08\n\n' +
				'## In order\n\n' +
				'- 00:00:05 - Two\n' +
				'- 00:00:03 - Three\n',
		);
		assert.equal(content?.match(/\[!tip\]/g)?.length, 1, 'the hint must appear exactly once, not per item');
	});
});

describe('SessionManager — getActiveTask', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('is null when nothing is running', async () => {
		const { manager } = makeManager(vault, clock);
		assert.equal(manager.getActiveTask(), null);
	});

	it('reports the item after start as the active task once the clock starts', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');

		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 0, pausedAt: null });
	});

	it('advances to the next item, with a fresh start time, on each check-off', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');

		clock.advance(5_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		assert.deepEqual(manager.getActiveTask(), { name: 'Three', startTime: 5_000, pausedAt: null });
	});

	it('is null again once the session finishes', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.equal(manager.getActiveTask(), null);
	});

	it('is null again after a manual stop', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		await manager.stopActiveSession();

		assert.equal(manager.getActiveTask(), null);
	});

	it('reports the first still-unchecked item after start, not the positionally-next one, when items are checked out of order', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(
			file,
			'#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n- [ ] Four\n- [ ] Five\n',
		);
		await manager.handleFileContent(
			file,
			'#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n- [ ] Four\n- [ ] Five\n',
		);

		// "Four" gets checked out of order (e.g. via a bulk edit, or another
		// plugin's sidebar), skipping "Two" and "Three".
		await manager.handleFileContent(
			file,
			'#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n- [x] Four\n- [ ] Five\n',
		);

		assert.equal(
			manager.getActiveTask()?.name,
			'Two',
			'must report the first still-unchecked item, not "Five" (positionally after "Four")',
		);
	});

	it('returns null as soon as the last item is checked, even before the async finish write completes', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');

		let releaseGate!: () => void;
		vault.gate = new Promise((resolve) => {
			releaseGate = resolve;
		});

		const finishing = manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');
		// Flush already-queued microtasks without letting the gated vault write
		// (creating the output note) resolve — this is the exact window between
		// the last item's check-off and closeRun nulling the session.
		await Promise.resolve();
		await Promise.resolve();

		assert.equal(
			manager.getActiveTask(),
			null,
			'must not show a stale/misleading task while the finish write is still pending',
		);

		releaseGate();
		await finishing;
	});
});

describe('SessionManager — pause and resume', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	async function startAndCheckStart(manager: SessionManager, file: TFile) {
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
	}

	it('drops the paused span from the in-progress item’s recorded time', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(2_000); // active
		manager.pauseSession();
		clock.advance(60_000); // paused — must not count
		manager.resumeSession();
		clock.advance(3_000); // active again

		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		assert.equal(
			vault.findContent('Week Plan timing'),
			'---\nstart: 1970-01-01T00:00:00\nend: \nstatus: running\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:05\ntotal_minutes: 0.1\nlongest: 00:00:05\nlongest_minutes: 0.1\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n## Slowest first\n\n- 00:00:05 - Two\n\n**Total:** 00:00:05\n\n## In order\n\n- 00:00:05 - Two\n',
		);
	});

	it('a check-off while still paused is an implicit resume that excludes the paused span', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(4_000); // active
		manager.pauseSession();
		clock.advance(30_000); // paused

		// "Two" checked without an explicit resume first.
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:00:04 - Two\n'));

		// The clock is running again for "Three" — the pause did not carry over.
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:00:01 - Three\n'));
	});

	it('leaves earlier items and the total untouched when paused before a manual stop', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(6_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		manager.pauseSession();
		clock.advance(120_000);
		await manager.stopActiveSession();

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('**Total:** 00:00:06\n'));
		assert.ok(!content?.includes('stopped early'));
		assert.ok(!content?.includes('Three'));
	});

	it('keeps the end/total frontmatter invariant (end - start == total) across pauses', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(5_000); // active for "Two"
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		manager.pauseSession();
		clock.advance(90_000); // a long break — must not land in end/total
		manager.resumeSession();

		clock.advance(3_000); // active for "Three"
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		const content = vault.findContent('Week Plan timing');
		// start 1970-01-01T00:00:00, total 00:00:08 -> end must be
		// 1970-01-01T00:00:08, not ...:01:38 (which would include the 90s pause).
		assert.ok(content?.includes('start: 1970-01-01T00:00:00\n'), content);
		assert.ok(content?.includes('end: 1970-01-01T00:00:08\n'), content);
		assert.ok(content?.includes('total: 00:00:08\n'), content);
	});

	it('getActiveTask reports the pause instant while paused, then null again after resume', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(2_000);
		manager.pauseSession();
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 0, pausedAt: 2_000 });

		clock.advance(5_000);
		manager.resumeSession();
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 5_000, pausedAt: null });
	});

	it('fires a status change on pause and on resume so the status bar refreshes', async () => {
		const { manager, getStatusChangeCount } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		const before = getStatusChangeCount();
		manager.pauseSession();
		manager.resumeSession();
		assert.equal(getStatusChangeCount(), before + 2);
	});

	it('notifies rather than throwing when there is nothing to pause or resume', async () => {
		const { manager, notices } = makeManager(vault, clock);
		manager.pauseSession();
		manager.resumeSession();
		assert.deepEqual(notices, [
			'Checklist with timer: no active timer to pause.',
			'Checklist with timer: no active timer to resume.',
		]);
	});

	it('a second pause, or a resume while running, just notifies', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		manager.resumeSession();
		assert.ok(notices.some((n) => n.includes('is not paused')));

		manager.pauseSession();
		manager.pauseSession();
		assert.ok(notices.some((n) => n.includes('is already paused')));
	});

	it('togglePause pauses a running run', async () => {
		const { manager, getStatusChangeCount } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(2_000);
		const before = getStatusChangeCount();
		manager.togglePause();
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 0, pausedAt: 2_000 });
		assert.equal(getStatusChangeCount(), before + 1);
	});

	it('togglePause resumes a paused run, and the paused span is excluded from the step’s time', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		clock.advance(2_000); // active
		manager.togglePause(); // pause
		clock.advance(60_000); // paused — must not count
		manager.togglePause(); // resume
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 60_000, pausedAt: null });

		clock.advance(3_000); // active again
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:00:05 - Two\n'));
	});

	it('togglePause with no active run does nothing and fires no notice', async () => {
		const { manager, notices, getStatusChangeCount } = makeManager(vault, clock);
		manager.togglePause();
		assert.deepEqual(notices, []);
		assert.equal(getStatusChangeCount(), 0);
	});

	it('togglePause resumes a run paused at clock time 0', async () => {
		const { manager, getStatusChangeCount } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await startAndCheckStart(manager, file);

		// Clock has not advanced: the pause lands at exactly 0.
		manager.togglePause();
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 0, pausedAt: 0 });

		clock.advance(4_000);
		const before = getStatusChangeCount();
		manager.togglePause();
		assert.deepEqual(manager.getActiveTask(), { name: 'Two', startTime: 4_000, pausedAt: null });
		assert.equal(getStatusChangeCount(), before + 1);
	});
});

describe('SessionManager — two checklists started while one is running', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('auto-switch (default): stops the first checklist and starts the second', async () => {
		const { manager, notices, noticeOptions } = makeManager(vault, clock, {
			autoSwitchSessions: true,
		});
		const fileA = sourceFile('Checklist A.md');
		const fileB = sourceFile('Checklist B.md');

		await manager.handleFileContent(fileA, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(2_000);
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		// B's checklist starts while A is still mid-flight (A never reached "Three").
		await manager.handleFileContent(fileB, '#timed\n- [ ] Kickoff\n- [ ] Wrap up\n');
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [ ] Wrap up\n');

		assert.ok(
			notices.some((n) => n.includes('stopping "Checklist A" first')),
			'should explain why A was stopped',
		);
		const aFinishIndex = notices.findIndex((n) => n.includes('finished in'));
		assert.notEqual(aFinishIndex, -1, 'A must be saved');
		assert.ok(notices.includes('▶️ "Checklist B" started'), 'B must start');
		assert.ok(
			!noticeOptions[aFinishIndex]?.autoOpen,
			"A's incidental auto-switch stop must not auto-open its note — the user is mid-check-off on B, not asking to see A's results",
		);

		const aContent = vault.findContent('Checklist A timing');
		assert.ok(aContent?.includes('**Total:** 00:00:02\n'));
		assert.ok(!aContent?.includes('stopped early'), 'the body Total line never carries the suffix');
		assert.ok(!aContent?.includes('Three'), 'A never reached its last item');
		assert.ok(aContent?.includes('\nstatus: stopped\n'), 'an auto-switched run is recorded as stopped');

		// B keeps timing normally after the switch.
		clock.advance(1_000);
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [x] Wrap up\n');
		const bContent = vault.findContent('Checklist B timing');
		assert.ok(bContent?.includes('**Total:** 00:00:01\n'));
		assert.ok(!bContent?.includes('stopped early'));
	});

	it('blocking mode: second checklist is not tracked while the first runs', async () => {
		const { manager, notices } = makeManager(vault, clock, { autoSwitchSessions: false });
		const fileA = sourceFile('Checklist A.md');
		const fileB = sourceFile('Checklist B.md');

		await manager.handleFileContent(fileA, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [ ] Two\n');

		await manager.handleFileContent(fileB, '#timed\n- [ ] Kickoff\n- [ ] Wrap up\n');
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [ ] Wrap up\n');

		assert.ok(
			notices.some((n) => n.includes("won't be tracked")),
			'must clearly explain B is not being tracked',
		);
		assert.equal(vault.files.size, 0, 'B produced no file, A has no timed items yet either');

		// Checking B's second item should also be clearly flagged as untracked,
		// not silently ignored (this was the original bug being fixed).
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [x] Wrap up\n');
		assert.ok(
			notices.some((n) => n.includes('not tracked') && n.includes('Checklist A')),
			'checking further items in the blocked checklist should keep notifying',
		);
		assert.equal(vault.files.size, 0, 'B must never produce a file in blocking mode');

		// A is unaffected and keeps timing normally.
		clock.advance(6_000);
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [x] Two\n');
		const aContent = vault.findContent('Checklist A timing');
		assert.ok(aContent?.includes('**Total:** 00:00:06\n'));
		assert.ok(!aContent?.includes('stopped early'));
	});

	it('carries the output path on notices once a file exists, but not before', async () => {
		const { manager, notices, noticeOptions } = makeManager(vault, clock, {
			autoSwitchSessions: false,
		});
		const fileA = sourceFile('Checklist A.md');
		const fileB = sourceFile('Checklist B.md');

		await manager.handleFileContent(fileA, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(fileB, '#timed\n- [ ] Kickoff\n- [ ] Wrap up\n');
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [ ] Wrap up\n');

		const notTrackedYetIndex = notices.findIndex((n) => n.includes("won't be tracked"));
		assert.notEqual(notTrackedYetIndex, -1);
		assert.equal(
			noticeOptions[notTrackedYetIndex]?.outputFile,
			undefined,
			'A has no timed items yet, so there is nothing to open',
		);

		// "Two" is not A's last item, so A stays active (with an output file now).
		clock.advance(4_000);
		await manager.handleFileContent(fileA, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		const outputPath = [...vault.files.keys()][0];

		// B is still blocked; now A has a real output file to point to.
		await manager.handleFileContent(fileB, '#timed\n- [ ] Kickoff\n- [ ] Wrap up\n');
		await manager.handleFileContent(fileB, '#timed\n- [x] Kickoff\n- [ ] Wrap up\n');
		const notTrackedIndex = notices.findIndex(
			(n, i) => n.includes("won't be tracked") && i > notTrackedYetIndex,
		);
		assert.notEqual(notTrackedIndex, -1);
		assert.equal(noticeOptions[notTrackedIndex]?.outputFile?.path, outputPath);
	});

	it('re-checking the start item of the already-active checklist is a no-op, not a restart', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');

		// Simulate unchecking and rechecking the start item mid-session.
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');

		assert.ok(notices.some((n) => n.includes('already being timed')));

		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');
		const content = vault.findContent('Note timing');
		assert.ok(content?.includes('00:00:01 - Two'), 'the original session must still be intact');
	});
});

describe('SessionManager — checklist edited mid-run', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	// Keeps FakeVault's "disk" in sync so the resetOnCompletion read/modify
	// fallback works, mirroring how main.ts always re-hands the content it read.
	async function tick(manager: SessionManager, file: TFile, content: string) {
		vault.disk.set(file.path, content);
		await manager.handleFileContent(file, content);
	}

	it('does not record a phantom item when an unchecked item is inserted above the current one', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n');
		const beforeInsert = vault.findContent('Week Plan timing');
		assert.ok(beforeInsert?.endsWith('## In order\n\n- 00:00:05 - A\n'), 'only "A" timed so far');

		// "X" inserted between the last checked item and the current one — every
		// slot from "B" down shifts, which the old positional diff misread as a
		// check-off.
		clock.advance(60_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] X\n- [ ] B\n- [ ] C\n');

		assert.equal(
			vault.findContent('Week Plan timing'),
			beforeInsert,
			'no phantom line should be appended for the insertion',
		);
		assert.ok(
			notices.some((n) => n.includes('you changed')),
			'the user should be told the edit was not recorded',
		);

		// Timing carries on: "B" still accrues from when "A" was checked, the
		// 60s spent editing included (the clock was never reset by a phantom).
		clock.advance(3_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] X\n- [x] B\n- [ ] C\n');
		assert.ok(
			vault.findContent('Week Plan timing')?.includes('- 00:01:03 - B\n'),
			'B should be timed normally after the insert, with its clock intact',
		);
	});

	it('does not finish or reset the checklist when an item is inserted among already-checked items', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		clock.advance(2_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n');

		await tick(manager, file, '#timed\n- [x] Start\n- [ ] X\n- [x] A\n- [ ] B\n- [ ] C\n');

		assert.equal(manager.hasActiveSession(), true, 'the session must stay active');
		assert.ok(!notices.some((n) => n.includes('finished in')), 'no premature finish');
		assert.equal(
			vault.disk.get('Week Plan.md'),
			'#timed\n- [x] Start\n- [ ] X\n- [x] A\n- [ ] B\n- [ ] C\n',
			'the checklist must not be reset/unchecked',
		);
	});

	it('does not record a phantom item when a checked item is deleted after an out-of-order check-off', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n- [ ] C\n- [ ] D\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n- [ ] C\n- [ ] D\n');
		clock.advance(2_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n- [ ] D\n');
		// "C" checked out of order, before "B".
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [x] C\n- [ ] D\n');

		const before = vault.findContent('Week Plan timing');
		// Delete "A" (a checked item) — slots below it shift up.
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] B\n- [x] C\n- [ ] D\n');

		assert.equal(
			vault.findContent('Week Plan timing'),
			before,
			'deleting a checked item must not append anything to the output note',
		);
		assert.ok(notices.some((n) => n.includes('you changed')));
	});

	it('still times an item appended at the end of the list mid-run', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n');

		// Append "C" — a pure tail add, no slot shifts.
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n');
		assert.ok(
			!notices.some((n) => n.includes('you changed')),
			'a tail append is benign and should not warn',
		);

		clock.advance(3_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [x] B\n- [ ] C\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [x] B\n- [x] C\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('- 00:00:03 - B\n'));
		assert.ok(content?.includes('- 00:00:01 - C\n'), 'the appended item is timed like any other');
		assert.ok(notices.some((n) => n.includes('finished in')));
	});

	it('is unaffected by deleting a trailing unchecked item', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n');

		// Drop the trailing "C" — every remaining slot stays aligned.
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n');
		assert.ok(!notices.some((n) => n.includes('you changed')));

		clock.advance(3_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [x] B\n');

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('- 00:00:03 - B\n'));
		assert.ok(notices.some((n) => n.includes('finished in')), 'B is now the last item and finishes the run');
	});

	it('does not finish or reset the run when an already-checked item is appended at the tail', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n');

		const before = vault.findContent('Week Plan timing');
		// A pasted-in, already-checked item lands at the end — it never
		// transitioned false -> true, so it must not read as a check-off (which
		// at the last slot would finish + reset the run).
		clock.advance(60_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [x] C\n');

		assert.equal(vault.findContent('Week Plan timing'), before, 'no phantom line for the appended item');
		assert.equal(manager.hasActiveSession(), true, 'the run must not have finished');
		assert.ok(!notices.some((n) => n.includes('finished in')));
		assert.equal(
			vault.disk.get('Week Plan.md'),
			'#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [x] C\n',
			'the source checklist must not be reset',
		);

		// The real current item still times normally afterwards.
		clock.advance(3_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [x] B\n- [x] C\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:01:03 - B\n'));
	});

	it('warns once, not once per keystroke, while an item is being renamed mid-run', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n');

		// Successive editor-change events as the user types into "B".
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B r\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B re\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B rev\n');

		assert.equal(
			notices.filter((n) => n.includes('you changed')).length,
			1,
			'a multi-keystroke rename should produce a single notice',
		);
		assert.equal(manager.hasActiveSession(), true);

		// Checking the renamed item is a clean event — it re-arms the warning.
		clock.advance(3_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [x] B rev\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:00:03 - B rev\n'));
	});

	it('does not repeat the warning when autosave comes between keystrokes', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n');
		for (const text of ['A r', 'A re', 'A rev']) {
			const content = `#timed\n- [x] Start\n- [ ] ${text}\n- [ ] B\n`;
			await tick(manager, file, content);
			await tick(manager, file, content); // the save's own modify event
		}

		assert.equal(notices.filter((n) => n.includes('you changed')).length, 1);
	});

	it('warns and records nothing when two items are reordered mid-run', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n- [ ] B\n- [ ] C\n');
		clock.advance(5_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] B\n- [ ] C\n');

		const before = vault.findContent('Week Plan timing');
		// Swap the two still-pending items.
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n- [ ] C\n- [ ] B\n');

		assert.equal(vault.findContent('Week Plan timing'), before, 'a reorder must not append anything');
		assert.ok(notices.some((n) => n.includes('you changed')));
		assert.equal(manager.hasActiveSession(), true);
	});

	it('re-baselines silently, with no notice, when no session is active', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		// Insert an item before anything has been started.
		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] X\n- [ ] A\n- [ ] B\n');

		assert.deepEqual(notices, [], 'no session — the edit is absorbed silently');
		assert.equal(vault.files.size, 0);

		// A subsequent normal run still works against the new shape.
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] X\n- [ ] A\n- [ ] B\n');
		clock.advance(2_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] X\n- [ ] A\n- [ ] B\n');
		assert.ok(vault.findContent('Week Plan timing')?.includes('- 00:00:02 - X\n'));
	});
});

describe('SessionManager — checklist names', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	async function tick(manager: SessionManager, file: TFile, content: string) {
		vault.disk.set(file.path, content);
		await manager.handleFileContent(file, content);
	}

	it('uses the full name in notices, the run note and its filename, and sets list_name', async () => {
		const { manager, notices } = makeManager(vault, clock, { filenameTemplate: '{{title}} timing' });
		const file = sourceFile('Week Plan.md');
		await tick(manager, file, '#timed Morning: "early"\n- [ ] Start\n- [ ] A\n');
		await tick(manager, file, '#timed Morning: "early"\n- [x] Start\n- [ ] A\n');
		await tick(manager, file, '#timed Morning: "early"\n- [x] Start\n- [x] A\n');

		assert.ok(notices.some((n) => n === '▶️ "Week Plan - Morning: "early"" started'));
		const content = vault.files.get('Week Plan - Morning- -early- timing.md');
		assert.ok(content, `unexpected files: ${[...vault.files.keys()].join()}`);
		assert.ok(content.includes('\n# Week Plan - Morning: "early" timing\n'));
		assert.ok(content.includes('\nlist_name: "Morning: \\"early\\""\n'));
	});

	it('numbers an unnamed checklist as the sidebar does, counting untimed ones', async () => {
		const { manager } = makeManager(vault, clock, { filenameTemplate: '{{title}}' });
		const file = sourceFile('Week Plan.md');
		const before = '#checklist\n- [ ] X\n\n#timed\n';
		await tick(manager, file, `${before}- [ ] Start\n- [ ] A\n`);
		await tick(manager, file, `${before}- [x] Start\n- [ ] A\n`);
		await tick(manager, file, `${before}- [x] Start\n- [x] A\n`);

		assert.ok(vault.files.get('Week Plan - List 2.md')?.includes('\nlist_name: "List 2"\n'));
	});

	it('leaves list_name empty and the filename as it was for one unnamed checklist', async () => {
		const { manager } = makeManager(vault, clock, { filenameTemplate: '{{title}} timing' });
		const file = sourceFile('Week Plan.md');
		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [x] A\n');

		assert.ok(vault.files.get('Week Plan timing.md')?.includes('\nlist_name: \n'));
	});

	it('keeps the old name when renamed during a run, warning once per rename', async () => {
		const { manager, notices } = makeManager(vault, clock, { filenameTemplate: '{{title}}' });
		const file = sourceFile('Week Plan.md');
		const renamed = () => notices.filter((n) => n.includes('you renamed "Week Plan - Old"')).length;
		await tick(manager, file, '#timed Old\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed Old\n- [x] Start\n- [ ] A\n- [ ] B\n');
		// Typed one key at a time.
		await tick(manager, file, '#timed Ol\n- [x] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, '#timed New\n- [x] Start\n- [ ] A\n- [ ] B\n');
		assert.equal(renamed(), 1);

		await tick(manager, file, '#timed New\n- [x] Start\n- [x] A\n- [ ] B\n');
		assert.equal(renamed(), 1, 'a check-off is not a rename');
		await tick(manager, file, '#timed Newer\n- [x] Start\n- [x] A\n- [ ] B\n');
		assert.equal(renamed(), 2, 'a later rename warns again');
		assert.deepEqual([...vault.files.keys()], ['Week Plan - Old.md']);
	});

	it('does not warn when the old name is put back after a check-off', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		const steps = '- [x] Start\n- [ ] A\n- [ ] B\n';
		await tick(manager, file, '#timed Old\n- [ ] Start\n- [ ] A\n- [ ] B\n');
		await tick(manager, file, `#timed Old\n${steps}`);
		await tick(manager, file, `#timed New\n${steps}`);
		await tick(manager, file, '#timed New\n- [x] Start\n- [x] A\n- [ ] B\n');
		await tick(manager, file, '#timed Old\n- [x] Start\n- [x] A\n- [ ] B\n');

		assert.equal(notices.filter((n) => n.includes('you renamed')).length, 1);
	});

	it('writes separate run notes for two lists whose long names start the same', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		const start = '#timed Go through these steps every morning before opening the mail';
		const note = (home: string, work: string) =>
			`${start} at home\n- [${home[0]}] Start\n- [${home[1]}] A\n\n${start} at work\n- [${work[0]}] Start\n- [${work[1]}] A\n`;
		await tick(manager, file, note('  ', '  '));
		await tick(manager, file, note('x ', '  '));
		await tick(manager, file, note('xx', '  '));
		await tick(manager, file, note('  ', '  '));
		await tick(manager, file, note('  ', 'x '));
		await tick(manager, file, note('  ', 'xx'));

		assert.equal(vault.files.size, 2);
	});

	it('does not call it a rename when a second checklist is added during a run', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] A\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] A\n\n#timed\n- [ ] Other\n');

		assert.ok(!notices.some((n) => n.includes('you renamed')));
	});
});

describe('SessionManager — reset checklist on completion', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	// Mirrors production: main.ts always hands SessionManager the same content
	// it just read (from the editor or a fresh vault.cachedRead), so keeping
	// FakeVault's "disk" in sync with each call is what makes the no-open-
	// editor fallback path (vault.read then vault.modify) exercisable here.
	async function tick(manager: SessionManager, file: TFile, content: string) {
		vault.disk.set(file.path, content);
		await manager.handleFileContent(file, content);
	}

	it('unchecks every item (including pre-start ones) once the session finishes naturally', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [x] Prep\n- [ ] #start Kickoff\n- [ ] Two\n');
		await tick(manager, file, '#timed\n- [x] Prep\n- [x] #start Kickoff\n- [ ] Two\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Prep\n- [x] #start Kickoff\n- [x] Two\n');

		assert.equal(
			vault.disk.get('Week Plan.md'),
			'#timed\n- [ ] Prep\n- [ ] #start Kickoff\n- [ ] Two\n',
			'the source note should have every box in the block unchecked, pre-start items included',
		);
	});

	it('writes through the open editor instead of vault.modify when the source note is open', async () => {
		const editorAccess = new FakeEditorAccess();
		const { manager } = makeManager(vault, clock, {}, undefined, editorAccess);
		const file = sourceFile('Week Plan.md');
		const editor = editorAccess.open(file.path, '#timed\n- [ ] Start\n- [ ] Two\n');

		await manager.handleFileContent(file, editor.getValue());
		editor.setValue('#timed\n- [x] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, editor.getValue());
		clock.advance(1_000);
		editor.setValue('#timed\n- [x] Start\n- [x] Two\n');
		await manager.handleFileContent(file, editor.getValue());

		assert.equal(
			editor.getValue(),
			'#timed\n- [ ] Start\n- [ ] Two\n',
			'the live editor buffer should be reset directly',
		);
		assert.equal(vault.disk.size, 0, 'no raw vault write should happen while an editor is open');
	});

	it('also appends to the output note through its open editor, not vault.modify', async () => {
		const editorAccess = new FakeEditorAccess();
		const { manager } = makeManager(vault, clock, {}, undefined, editorAccess);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		// The output note now exists (created via vault.create) — simulate the
		// user opening it mid-session, before the second item is checked off.
		const outputPath = [...vault.files.keys()][0];
		assert.ok(outputPath);
		const contentAtOpenTime = vault.files.get(outputPath) as string;
		const outputEditor = editorAccess.open(outputPath, contentAtOpenTime);

		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		assert.ok(
			outputEditor.getValue().includes('00:00:01 - Three') &&
				outputEditor.getValue().includes('**Total:** 00:00:02'),
			'the per-item line and the finish footer should both land in the open editor',
		);
		assert.equal(
			vault.files.get(outputPath),
			contentAtOpenTime,
			'vault.modify must not have overwritten the note out from under the open editor',
		);
	});

	it('does not reset when the session is stopped early', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		const beforeStop = vault.disk.get('Week Plan.md');

		await manager.stopActiveSession();

		assert.equal(
			vault.disk.get('Week Plan.md'),
			beforeStop,
			'stopping early must leave the checklist untouched',
		);
	});

	it('leaves the checklist alone when the setting is off', async () => {
		const { manager } = makeManager(vault, clock, { resetOnCompletion: false });
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.equal(
			vault.disk.get('Week Plan.md'),
			'#timed\n- [x] Start\n- [x] Two\n',
			'the checklist must be left exactly as the last check-off left it',
		);
	});

	it('reports a failure to reset without throwing', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		// Target the reset write specifically — the finish footer write (a
		// separate vault.modify call, on the output note) must be allowed to
		// succeed first.
		vault.failModifyForPath = file.path;
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.ok(notices.some((n) => n.includes('failed to reset checklist in Week Plan.md')));
	});

	it('resets the source checklist before firing the finish notice, so an auto-opened note can never race a not-yet-reset editor', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		let noticeCountWhenReset: number | null = null;
		const originalModify = vault.modify.bind(vault);
		vault.modify = async (target, content) => {
			const path = (target as unknown as { path: string }).path;
			if (path === file.path && noticeCountWhenReset === null) {
				noticeCountWhenReset = notices.length;
			}
			await originalModify(target, content);
		};

		await tick(manager, file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await tick(manager, file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await tick(manager, file, '#timed\n- [x] Start\n- [x] Two\n');

		const finishIndex = notices.findIndex((n) => n.includes('finished in'));
		assert.notEqual(finishIndex, -1);
		assert.notEqual(noticeCountWhenReset, null, 'the reset write must have happened');
		assert.ok(
			(noticeCountWhenReset ?? Infinity) <= finishIndex,
			'the checklist reset must complete before the finish notice (and its possible auto-open navigation) fires',
		);
	});
});

describe('SessionManager — start item is also the block’s last item', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('finishes immediately instead of leaving the session running forever', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Quick Task.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Only step\n');
		await manager.handleFileContent(file, '#timed\n- [x] Only step\n');

		assert.equal(manager.hasActiveSession(), false, 'the session must not be left running');
		assert.equal(manager.getActiveTask(), null);
		assert.ok(notices.includes('▶️ "Quick Task" started'));
		assert.ok(
			notices.includes('Checklist with timer: stopped (no items timed).'),
			'zero items were timed — starting and ending on the same item',
		);
	});

	it('also finishes immediately when the tagged start item is the last item in a multi-item block', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		const content = '#timed\n- [ ] Prep (not timed)\n- [ ] #start Last step\n';

		await manager.handleFileContent(file, content);
		await manager.handleFileContent(
			file,
			'#timed\n- [ ] Prep (not timed)\n- [x] #start Last step\n',
		);

		assert.equal(manager.hasActiveSession(), false);
	});

	it('still resets the checklist on this immediate finish when resetOnCompletion is on', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Quick Task.md');

		vault.disk.set(file.path, '#timed\n- [ ] Only step\n');
		await manager.handleFileContent(file, '#timed\n- [ ] Only step\n');
		vault.disk.set(file.path, '#timed\n- [x] Only step\n');
		await manager.handleFileContent(file, '#timed\n- [x] Only step\n');

		assert.equal(
			vault.disk.get('Quick Task.md'),
			'#timed\n- [ ] Only step\n',
			'a completed run resets the checklist even when nothing was ever timed',
		);
	});
});

describe('SessionManager — overwrite existing file setting', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	// Runs a checklist from its first step to its last, starting from it unchecked.
	async function runChecklist(
		manager: SessionManager,
		file: TFile,
		steps: string[],
		stepMs = 1_000,
	) {
		const content = (checked: number) =>
			'#timed\n' + steps.map((step, i) => `- [${i < checked ? 'x' : ' '}] ${step}\n`).join('');
		await manager.handleFileContent(file, content(0));
		for (let checked = 1; checked <= steps.length; checked++) {
			if (checked > 1) clock.advance(stepMs);
			await manager.handleFileContent(file, content(checked));
		}
	}

	it('off (default): a run keeps its times in the next free name, leaving the existing file alone', async () => {
		const { manager, notices, noticeOptions } = makeManager(vault, clock, {
			filenameTemplate: '{{title}} timing',
		});
		const file = sourceFile('Week Plan.md');

		await runChecklist(manager, file, ['Start', 'Two', 'Three']);
		const first = vault.files.get('Week Plan timing.md');
		await runChecklist(manager, file, ['Start', 'Two', 'Three'], 4_000);
		await runChecklist(manager, file, ['Start', 'Two', 'Three'], 9_000);

		assert.deepEqual(
			[...vault.files.keys()],
			['Week Plan timing.md', 'Week Plan timing 2.md', 'Week Plan timing 3.md'],
			'one run note per run, with every step of a run in the same note',
		);
		assert.equal(vault.files.get('Week Plan timing.md'), first, 'the first run note must not change');
		const second = vault.files.get('Week Plan timing 2.md') ?? '';
		assert.match(second, /## In order\n\n- 00:00:04 - Two\n- 00:00:04 - Three\n$/);
		assert.match(second, /^status: completed$/m);
		assert.match(vault.files.get('Week Plan timing 3.md') ?? '', /\*\*Total:\*\* 00:00:18/);
		assert.ok(!notices.some((n) => n.includes('failed to write')));
		assert.deepEqual(
			noticeOptions.filter((options) => options?.autoOpen).map((options) => options?.outputFile?.path),
			['Week Plan timing.md', 'Week Plan timing 2.md', 'Week Plan timing 3.md'],
			'each finish notice opens its own run note',
		);
	});

	it('off: two checklists whose run notes get the same name each keep their own', async () => {
		const { manager } = makeManager(vault, clock, {
			// Without {{title}} or {{list}}, every checklist gets this name.
			filenameTemplate: 'Timing',
			resetOnCompletion: false,
		});
		const file = sourceFile('Week Plan.md');
		const note = (a: string, b: string) =>
			`#timed\n- [${a[0]}] A1\n- [${a[1]}] A2\n\n#timed\n- [${b[0]}] B1\n- [${b[1]}] B2\n`;

		await manager.handleFileContent(file, note('  ', '  '));
		for (const [a, b] of [['x ', '  '], ['xx', '  '], ['xx', 'x '], ['xx', 'xx']] as const) {
			await manager.handleFileContent(file, note(a, b));
			clock.advance(1_000);
		}

		assert.match(vault.files.get('Timing.md') ?? '', /- 00:00:01 - A2\n$/);
		assert.match(vault.files.get('Timing 2.md') ?? '', /- 00:00:01 - B2\n$/);
	});

	it('off: a folder with the run note’s name is skipped too', async () => {
		const { manager } = makeManager(vault, clock, { filenameTemplate: '{{title}} timing' });
		vault.folders.add('Week Plan timing.md');

		await runChecklist(manager, sourceFile('Week Plan.md'), ['Start', 'Two']);

		assert.deepEqual([...vault.files.keys()], ['Week Plan timing 2.md']);
	});

	it('off: a name that differs only in case counts as taken, as it does on macOS and Windows', async () => {
		const create = vault.create.bind(vault);
		vault.create = async (path, content) => {
			if ([...vault.files.keys()].some((p) => p.toLowerCase() === path.toLowerCase())) {
				throw new Error('File already exists.');
			}
			return create(path, content);
		};
		const { manager, notices } = makeManager(vault, clock, { filenameTemplate: '{{title}} timing' });
		vault.files.set('week plan timing.md', 'an earlier run');

		await runChecklist(manager, sourceFile('Week Plan.md'), ['Start', 'Two']);

		assert.deepEqual([...vault.files.keys()], ['week plan timing.md', 'Week Plan timing 2.md']);
		assert.ok(!notices.some((n) => n.includes('failed to write')));
	});

	it('reports a run note Obsidian cannot see, without making another for each step', async () => {
		for (const overwriteExistingFile of [false, true]) {
			vault = new FakeVault();
			const created: string[] = [];
			// Obsidian writes a note in a folder like ".timings" but doesn't index it.
			vault.create = async (path) => {
				if (created.includes(path)) throw new Error('File already exists.');
				created.push(path);
				return null as unknown as TFile;
			};
			const { manager, notices } = makeManager(vault, clock, {
				filenameTemplate: '{{title}} timing',
				overwriteExistingFile,
			});

			await runChecklist(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three', 'Four']);

			assert.deepEqual(created, ['Week Plan timing.md']);
			assert.equal(notices.filter((n) => n.includes('failed to write')).length, 3);
		}
	});

	it('off: another write error is reported, even when the path says "already exists"', async () => {
		let attempts = 0;
		vault.create = async (path) => {
			// Far past any real number of tries, so a retry loop ends the test.
			if (++attempts > 50) throw new Error('gave up');
			throw new Error(`ENAMETOOLONG: name too long, open '${path}'`);
		};
		const { manager, notices } = makeManager(vault, clock, { filenameTemplate: '{{title}} timing' });

		await runChecklist(manager, sourceFile('Check it already exists.md'), ['Start', 'Two']);

		assert.equal(attempts, 1);
		assert.ok(notices.some((n) => n.includes('failed to write') && n.includes('ENAMETOOLONG')));
	});

	// Both start with checklist A's step "A2" still being written to its run note.
	// Then each of `marksB` is checked in turn, 2 seconds apart, before that write ends.
	async function whileWritingA2(marksA: string, marksB: string[]) {
		const { manager } = makeManager(vault, clock, { resetOnCompletion: false });
		const file = sourceFile('Week Plan.md');
		const list = (name: string, marks: string) =>
			`#timed ${name}\n` + [...marks].map((m, i) => `- [${m}] ${name}${i + 1}\n`).join('');
		const note = (a: string, b: string) =>
			manager.handleFileContent(file, `${list('A', a)}\n${list('B', b)}`);
		await note(marksA.replace(/x/g, ' '), '   ');
		await note(marksA.replace(/x/g, ' ').replace(' ', 'x'), '   ');
		let release = () => {};
		vault.gate = new Promise((resolve) => (release = resolve));
		clock.advance(1_000);
		const pending = [note(marksA, '   ')];
		for (const marks of marksB) {
			// Lets everything but the held-up write finish, as between two real clicks.
			await new Promise((resolve) => setImmediate(resolve));
			clock.advance(2_000);
			pending.push(note(marksA, marks));
		}
		await new Promise((resolve) => setImmediate(resolve));
		release();
		await Promise.all(pending);
		return { manager, note };
	}

	it('auto-switch: a step of the new run counts while the old run is still being written', async () => {
		await whileWritingA2('xx ', ['x  ', 'xx ']);

		assert.match(vault.findContent('- A timing') ?? '', /^status: stopped$/m);
		assert.match(vault.findContent('- B timing') ?? '', /## In order\n\n- 00:00:02 - B2\n$/);
	});

	it('a run whose last step is still being written does not end the next run', async () => {
		const { manager, note } = await whileWritingA2('xx', ['x  ']);

		assert.equal(manager.getActiveTask()?.name, 'B2');
		await note('xx', 'xx ');
		assert.match(vault.findContent('- B timing') ?? '', /^status: running$/m);
	});

	it('off: a step checked while the run note is still being created goes into that same note', async () => {
		const { manager, notices } = makeManager(vault, clock, {
			filenameTemplate: '{{title}} timing',
		});
		const file = sourceFile('Week Plan.md');
		const note = (marks: string) =>
			`#timed\n- [${marks[0]}] Start\n- [${marks[1]}] Two\n- [${marks[2]}] Three\n- [${marks[3]}] Four\n`;
		await manager.handleFileContent(file, note('    '));
		await manager.handleFileContent(file, note('x   '));

		let release = () => {};
		vault.gate = new Promise((resolve) => (release = resolve));
		clock.advance(1_000);
		const two = manager.handleFileContent(file, note('xx  '));
		clock.advance(2_000);
		const three = manager.handleFileContent(file, note('xxx '));
		release();
		await Promise.all([two, three]);

		assert.deepEqual([...vault.files.keys()], ['Week Plan timing.md']);
		assert.match(
			vault.files.get('Week Plan timing.md') ?? '',
			/## In order\n\n- 00:00:01 - Two\n- 00:00:02 - Three\n$/,
		);
		assert.ok(!notices.some((n) => n.includes('failed to write')));
	});

	it('stopping while the run note is still being created keeps the step and closes the note', async () => {
		const { manager, notices } = makeManager(vault, clock, {
			filenameTemplate: '{{title}} timing',
		});
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');

		let release = () => {};
		vault.gate = new Promise((resolve) => (release = resolve));
		clock.advance(1_000);
		const step = manager.handleFileContent(
			file,
			'#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n',
		);
		const stop = manager.stopActiveSession();
		release();
		await Promise.all([step, stop]);

		const content = vault.files.get('Week Plan timing.md') ?? '';
		assert.match(content, /^status: stopped$/m);
		assert.match(content, /## In order\n\n- 00:00:01 - Two\n$/);
		assert.ok(!notices.some((n) => n.includes('no items timed')));
	});

	it('on: fully replaces the existing file’s content rather than appending or erroring', async () => {
		const { manager, notices } = makeManager(vault, clock, {
			overwriteExistingFile: true,
			filenameTemplate: '{{title}} timing',
			showReadingViewBarChart: false,
		});
		const file = sourceFile('Week Plan.md');

		vault.files.set('Week Plan timing.md', 'stale content that must be discarded');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		const content = vault.files.get('Week Plan timing.md');
		assert.ok(
			!content?.includes('stale content'),
			'old content must be completely discarded, not merged or appended to',
		);
		assert.equal(
			content,
			'---\nstart: 1970-01-01T00:00:00\nend: 1970-01-01T00:00:01\nstatus: completed\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:01\ntotal_minutes: 0\nlongest: 00:00:01\nlongest_minutes: 0\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n' +
				'## Slowest first\n\n' +
				'- 00:00:01 - Two\n' +
				'\n**Total:** 00:00:01\n\n' +
				'## In order\n\n' +
				'- 00:00:01 - Two\n',
		);
		assert.ok(
			!notices.some((n) => n.includes('already exists')),
			'overwriting must complete normally, as if the file never existed',
		);
	});

	it('on: writes through an open editor instead of vault.modify when the existing file is open in a pane', async () => {
		const editorAccess = new FakeEditorAccess();
		const { manager } = makeManager(
			vault,
			clock,
			{ overwriteExistingFile: true, filenameTemplate: '{{title}} timing' },
			undefined,
			editorAccess,
		);
		const file = sourceFile('Week Plan.md');

		vault.files.set('Week Plan timing.md', 'stale content');
		const outputEditor = editorAccess.open('Week Plan timing.md', 'stale content');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.ok(
			outputEditor.getValue().includes('00:00:01 - Two') &&
				!outputEditor.getValue().includes('stale content'),
			'the live editor buffer should be fully replaced',
		);
		assert.equal(
			vault.files.get('Week Plan timing.md'),
			'stale content',
			'vault.modify must not have been used while the note is open in an editor',
		);
	});

	it('on: a folder at the resolved path is not mistaken for a file to overwrite', async () => {
		const { manager, notices } = makeManager(vault, clock, {
			overwriteExistingFile: true,
			filenameTemplate: '{{title}} timing',
		});
		const file = sourceFile('Week Plan.md');

		// A folder happens to sit at the exact path the output note would
		// resolve to — getExistingFile must not treat it as an overwritable
		// file, and the normal create() path (which itself fails against a
		// same-path folder) should run instead.
		vault.folders.add('Week Plan timing.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.equal(
			vault.files.has('Week Plan timing.md'),
			false,
			'a folder must never be silently overwritten as if it were the output file',
		);
		assert.ok(
			notices.some((n) => n.includes('failed to write to')),
			'the collision should surface as the normal write-failure notice, not a silent success',
		);
	});

	it('off: does not affect a session whose output file does not yet exist', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.ok(vault.findContent('Week Plan timing')?.includes('00:00:01 - Two'));
	});
});

describe('SessionManager — output path normalization', () => {
	it('runs the configured output folder and final path through normalizePath', async () => {
		const vault = new FakeVault();
		const clock = new FakeClock();
		const normalizeCalls: string[] = [];
		// Stand-in for Obsidian's normalizePath: strips a trailing slash the
		// user might type into the output folder setting.
		const fakeNormalizePath = (path: string) => {
			normalizeCalls.push(path);
			return path.replace(/\/+$/, '');
		};
		const { manager } = makeManager(
			vault,
			clock,
			{ outputFolder: 'Timing Logs/' },
			fakeNormalizePath,
		);
		const file = sourceFile('Note.md');

		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n');

		assert.ok(normalizeCalls.includes('Timing Logs/'), 'the raw folder should be normalized');
		assert.ok(vault.folders.has('Timing Logs'), 'the trailing slash must be stripped before use');
		assert.ok(
			[...vault.files.keys()][0]?.startsWith('Timing Logs/'),
			'the final output path must use the normalized folder',
		);
	});
});

describe('SessionManager — run note properties', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	// Starts the run on the first step, then checks off each following step
	// after its gap. Fewer gaps than steps leaves the run unfinished.
	async function runSteps(manager: SessionManager, file: TFile, steps: string[], gapsMs: number[]) {
		const render = (checkedCount: number) =>
			'#timed\n' + steps.map((text, i) => `- [${i < checkedCount ? 'x' : ' '}] ${text}\n`).join('');
		await manager.handleFileContent(file, render(0));
		await manager.handleFileContent(file, render(1));
		for (const [i, gap] of gapsMs.entries()) {
			clock.advance(gap);
			await manager.handleFileContent(file, render(i + 2));
		}
	}

	it('writes every property in order at creation, with status running and a quoted source link', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);

		assert.equal(
			vault.findContent('Week Plan timing'),
			'---\nstart: 1970-01-01T00:00:00\nend: \nstatus: running\nsource: "[[Week Plan]]"\nlist_name: \ntotal: 00:00:05\ntotal_minutes: 0.1\nlongest: 00:00:05\nlongest_minutes: 0.1\nlongest_item: "Two"\ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n## Slowest first\n\n- 00:00:05 - Two\n\n**Total:** 00:00:05\n\n## In order\n\n- 00:00:05 - Two\n',
		);
	});

	it('sets status to completed when the last step is checked off', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000, 3_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nstatus: completed\n'), content);
		assert.ok(!content?.includes('status: running'), content);
	});

	it('sets status to stopped on a manual stop', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);
		await manager.stopActiveSession();

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nstatus: stopped\n'), content);
		assert.ok(!content?.includes('status: running'), content);
	});

	it('with updateSummaryEachStep off, keeps status running and the summary keys empty for a run that is never finished', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false, updateSummaryEachStep: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three', 'Four'], [5_000, 3_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nstatus: running\n'), content);
		assert.ok(content?.includes('\ntotal_minutes: \n'), content);
		assert.ok(content?.includes('\nlongest_item: \n'), content);
	});

	it('writes the source as a quoted wikilink property, and no Source line in the body', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Planning/Week plan.md'), ['Start', 'Two'], [5_000]);

		const content = vault.findContent('Week plan timing');
		assert.ok(content?.includes('\nsource: "[[Planning/Week plan]]"\n'), content);
		assert.ok(!content?.includes('Source:'), content);
	});

	it('writes total_minutes and longest_minutes as numbers to one decimal place, next to the HH:MM:SS keys', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [18 * 60_000, 24.5 * 60_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\ntotal: 00:42:30\n'), content);
		assert.ok(content?.includes('\ntotal_minutes: 42.5\n'), content);
		assert.ok(content?.includes('\nlongest: 00:24:30\n'), content);
		assert.ok(content?.includes('\nlongest_minutes: 24.5\n'), content);
	});

	it('rounds the minute values to the nearest tenth', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two'], [2.36 * 60_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\ntotal_minutes: 2.4\n'), content);
		assert.ok(content?.includes('\nlongest_minutes: 2.4\n'), content);
	});

	it('writes whole minute values without a trailing .0', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two'], [18 * 60_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\ntotal_minutes: 18\n'), content);
		assert.ok(content?.includes('\nlongest_minutes: 18\n'), content);
	});

	it('picks the first-checked item as longest_item when two items tie for slowest', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three', 'Four'], [5_000, 3_000, 5_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nlongest: 00:00:05\n'), content);
		assert.ok(content?.includes('\nlongest_item: "Two"\n'), content);
	});

	it('writes longest_item as a double-quoted YAML string even when the item text has YAML-significant characters and $&', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const item = 'Review: "quotes" $& [[Link]]';
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', item], [5_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nlongest_item: "Review: \\"quotes\\" $& [[Link]]"\n'), content);
		assert.ok(content?.includes(`- 00:00:05 - ${item}\n`), content);
	});
});

describe('SessionManager — summary updated after each step', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	const render = (steps: string[], checkedCount: number) =>
		'#timed\n' + steps.map((text, i) => `- [${i < checkedCount ? 'x' : ' '}] ${text}\n`).join('');

	// Starts the run on the first step, then checks off each following step after its gap.
	async function runSteps(
		manager: SessionManager,
		file: TFile,
		steps: string[],
		gapsMs: number[],
	) {
		await manager.handleFileContent(file, render(steps, 0));
		await manager.handleFileContent(file, render(steps, 1));
		for (const [i, gap] of gapsMs.entries()) {
			clock.advance(gap);
			await manager.handleFileContent(file, render(steps, i + 2));
		}
	}

	const count = (haystack: string | undefined, needle: string) =>
		(haystack ?? '').split(needle).length - 1;

	it('fills the summary properties after the first check-off', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\ntotal: 00:00:05\n'), content);
		assert.ok(content?.includes('\nlongest: 00:00:05\n'), content);
		assert.ok(content?.includes('\nlongest_item: "Two"\n'), content);
	});

	it('updates the summary properties after a second check-off, without changing status or end', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three', 'Four'], [5_000, 3_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\ntotal: 00:00:08\n'), content);
		assert.ok(content?.includes('\nlongest_item: "Two"\n'), content);
		assert.ok(content?.includes('\nstatus: running\n'), 'status stays running mid-run');
		assert.ok(content?.includes('\nend: \n'), 'end stays empty mid-run');
	});

	it('writes the body summary mid-run, and rewrites it in place without duplicating after several steps', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three', 'Four', 'Five'], [5_000, 3_000, 2_000]);

		const content = vault.findContent('Week Plan timing');
		assert.equal(count(content, '## Slowest first'), 1, content);
		assert.equal(count(content, '**Total:**'), 1, content);
		assert.equal(count(content, '## In order'), 1, content);
		assert.ok(
			content?.includes('## Slowest first\n\n- 00:00:05 - Two\n- 00:00:03 - Three\n- 00:00:02 - Four\n\n**Total:** 00:00:10\n\n## In order\n'),
			content,
		);
	});

	it('with updateSummaryEachStep off, a mid-run note has empty summary properties and no summary', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false, updateSummaryEachStep: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);

		assert.equal(
			vault.findContent('Week Plan timing'),
			'---\nstart: 1970-01-01T00:00:00\nend: \nstatus: running\nsource: "[[Week Plan]]"\nlist_name: \ntotal: \ntotal_minutes: \nlongest: \nlongest_minutes: \nlongest_item: \ntarget: \ntarget_minutes: \ntarget_met: \n---\n\n' +
				'# Week Plan timing\n\n## In order\n\n- 00:00:05 - Two\n',
		);
	});

	it('finishes with the same note whether updateSummaryEachStep is on or off', async () => {
		const steps = ['Start', 'Two', 'Three', 'Four'];
		const onVault = new FakeVault();
		const onClock = new FakeClock();
		const on = makeManager(onVault, onClock, { showReadingViewBarChart: false, updateSummaryEachStep: true });
		await runSteps(on.manager, sourceFile('Week Plan.md'), steps, [5_000, 3_000, 2_000]);

		const offVault = new FakeVault();
		const offClock = new FakeClock();
		const off = makeManager(offVault, offClock, { showReadingViewBarChart: false, updateSummaryEachStep: false });
		await runSteps(off.manager, sourceFile('Week Plan.md'), steps, [5_000, 3_000, 2_000]);

		assert.equal(offVault.findContent('Week Plan timing'), onVault.findContent('Week Plan timing'));
	});

	it('on a manual stop, the body Total has no suffix but the finish notice still says stopped early', async () => {
		const { manager, notices } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);
		await manager.stopActiveSession();

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('**Total:** 00:00:05\n'), content);
		assert.ok(!content?.includes('stopped early'), content);
		assert.ok(notices.some((n) => n.includes('finished in') && n.includes('(stopped early)')));
	});

	it('does not duplicate the summary when the user deleted the In order heading mid-run', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		await runSteps(manager, file, ['Start', 'Two', 'Three', 'Four'], [5_000]);

		const path = [...vault.files.keys()].find((p) => p.includes('Week Plan timing'));
		assert.ok(path);
		vault.files.set(path, vault.files.get(path)!.replace('## In order\n\n', ''));

		clock.advance(3_000);
		await manager.handleFileContent(file, render(['Start', 'Two', 'Three', 'Four'], 3));

		const content = vault.findContent('Week Plan timing');
		assert.equal(count(content, '## Slowest first'), 1, content);
		assert.equal(count(content, '**Total:**'), 1, content);
		assert.ok(content?.includes('**Total:** 00:00:08\n'), content);
	});

	it('keeps a $ in a step name literal in the mid-run summary', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Costs $& $1', 'Three'], [5_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('- 00:00:05 - Costs $& $1\n\n**Total:** 00:00:05'), content);
		assert.ok(content?.includes('\nlongest_item: "Costs $& $1"\n'), content);
	});

	it('on a tie for slowest, longest_item names the step checked off first, mid-run', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'First', 'Second', 'Third'], [4_000, 4_000]);

		const content = vault.findContent('Week Plan timing');
		assert.ok(content?.includes('\nlongest_item: "First"\n'), content);
	});

	it('updates the summary in an overwritten note from its very first write', async () => {
		const { manager } = makeManager(vault, clock, {
			overwriteExistingFile: true,
			filenameTemplate: '{{title}} timing',
			showReadingViewBarChart: false,
		});
		vault.files.set('Week Plan timing.md', 'stale content');
		await runSteps(manager, sourceFile('Week Plan.md'), ['Start', 'Two', 'Three'], [5_000]);

		const content = vault.files.get('Week Plan timing.md');
		assert.ok(content?.includes('\ntotal: 00:00:05\n'), content);
		assert.ok(content?.includes('## Slowest first\n\n- 00:00:05 - Two\n\n**Total:** 00:00:05\n\n## In order'), content);
	});
});

describe('SessionManager — summary placement while steps keep coming', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	const render = (steps: string[], checkedCount: number) =>
		'#timed\n' + steps.map((text, i) => `- [${i < checkedCount ? 'x' : ' '}] ${text}\n`).join('');

	// Renders the note with `checkedCount` lines ticked (the start line counts), after `gapMs` of clock time.
	async function checkOff(manager: SessionManager, file: TFile, steps: string[], checkedCount: number, gapMs: number) {
		clock.advance(gapMs);
		await manager.handleFileContent(file, render(steps, checkedCount));
	}

	const outputPath = () => [...vault.files.keys()].find((p) => p.includes('Week Plan timing')) as string;

	it('keeps the step lines contiguous and the summary last when the heading is gone and the summary sits at the end', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		const steps = ['Start', 'One', 'Two', 'Three', 'Four'];
		await manager.handleFileContent(file, render(steps, 0));
		await manager.handleFileContent(file, render(steps, 1));
		await checkOff(manager, file, steps, 2, 5_000);

		// The heading and the summary are both gone; the step line stays.
		const path = outputPath();
		vault.files.set(path, vault.files.get(path)!.replace(/## Slowest first[\s\S]*?## In order\n\n/, ''));

		await checkOff(manager, file, steps, 3, 2_000); // Two: no summary left, so one is appended at the end
		await checkOff(manager, file, steps, 4, 3_000); // Three: must land above that summary

		const content = vault.files.get(path);
		assert.ok(
			content?.includes('- 00:00:05 - One\n- 00:00:02 - Two\n- 00:00:03 - Three\n\n## Slowest first'),
			content,
		);
		assert.ok(content?.endsWith('**Total:** 00:00:10\n'), content);
	});

	it('loses no step line when a summary lost its Total line and a later summary is appended', async () => {
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		const steps = ['Start', 'One', 'Two', 'Three', 'Four'];
		await manager.handleFileContent(file, render(steps, 0));
		await manager.handleFileContent(file, render(steps, 1));
		await checkOff(manager, file, steps, 2, 5_000);

		const path = outputPath();
		vault.files.set(path, vault.files.get(path)!.replace(/## Slowest first[\s\S]*?## In order\n\n/, ''));

		await checkOff(manager, file, steps, 3, 2_000); // Two: a summary is appended at the end
		const withSummary = vault.files.get(path)!;
		vault.files.set(path, withSummary.replace('**Total:** 00:00:07\n', '')); // the user deletes that Total line

		await checkOff(manager, file, steps, 4, 3_000); // Three: a new summary is appended; nothing may be swallowed

		const content = vault.files.get(path)!;
		assert.equal(content.split('- 00:00:03 - Three').length - 1, 2, `the Three step line itself plus the new summary's list:\n${content}`);
		assert.equal(content.split('- 00:00:02 - Two').length - 1, 3, `Two kept as a step line, in the old summary's list and in the new one:\n${content}`);
		assert.ok(content.endsWith('**Total:** 00:00:10\n'), content);

		// The old lazy span only swallowed step lines on the write after this one.
		await checkOff(manager, file, steps, 5, 1_000); // Four: the last step, so the run finishes

		const finished = vault.files.get(path)!;
		assert.equal(finished.split('- 00:00:03 - Three').length - 1, 2, `the Three step line survives:\n${finished}`);
		assert.ok(finished.includes('- 00:00:01 - Four\n'), finished);
		assert.ok(finished.trimEnd().endsWith('**Total:** 00:00:11'), finished);
	});

	it('writes to the open editor buffer after a step, and leaves the file on disk untouched', async () => {
		const editorAccess = new FakeEditorAccess();
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false }, (p) => p, editorAccess);
		const file = sourceFile('Week Plan.md');
		const steps = ['Start', 'One', 'Two', 'Three'];
		await manager.handleFileContent(file, render(steps, 0));
		await manager.handleFileContent(file, render(steps, 1));
		await checkOff(manager, file, steps, 2, 5_000);

		const path = outputPath();
		const onDisk = vault.files.get(path)!;
		const editor = editorAccess.open(path, onDisk);

		await checkOff(manager, file, steps, 3, 2_000); // Two: 7s in total

		assert.ok(editor.getValue().includes('\ntotal: 00:00:07\n'), editor.getValue());
		assert.ok(editor.getValue().includes('## Slowest first\n\n- 00:00:05 - One\n- 00:00:02 - Two\n\n**Total:** 00:00:07\n'), editor.getValue());
		assert.equal(vault.files.get(path), onDisk, 'the vault copy is not written while the editor owns the note');
	});
});

describe('SessionManager — target time', () => {
	const MIN = 60_000;
	const file = sourceFile('Daily.md');
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	const render = (checked: number, tagLine = '#timed #target/15m Startup') =>
		`${tagLine}\n` + ['Start', 'Two', 'Three'].map((text, i) => `- [${i < checked ? 'x' : ' '}] ${text}\n`).join('');

	async function start(overrides: Partial<ChecklistTimerSettings> = {}, tagLine?: string) {
		const made = makeManager(vault, clock, overrides);
		await made.manager.handleFileContent(file, render(0, tagLine));
		await made.manager.handleFileContent(file, render(1, tagLine));
		return made;
	}

	const property = (key: string) => new RegExp(`^${key}: (.*)$`, 'm').exec(vault.findContent('timing') ?? '')?.[1];
	const finish = (notices: string[]) => notices.find((n) => n.includes('finished in'));

	it('writes the target with the first step, and a met one only when the run completes', async () => {
		const { manager, notices } = await start();
		clock.advance(5 * MIN);
		await manager.handleFileContent(file, render(2));
		assert.deepEqual([property('target'), property('target_minutes'), property('target_met')], ['00:15:00', '15', '']);

		clock.advance(10 * MIN);
		await manager.handleFileContent(file, render(3));
		assert.equal(property('target_met'), 'true');
		assert.ok(finish(notices)?.includes('finished in 00:15:00, target met —'), finish(notices));
	});

	it('doesn’t count the time it takes to write the last step', async () => {
		const { manager, notices } = await start();
		clock.advance(5 * MIN);
		await manager.handleFileContent(file, render(2));

		let release = () => {};
		vault.gate = new Promise((resolve) => (release = resolve));
		clock.advance(10 * MIN);
		const finishing = manager.handleFileContent(file, render(3));
		await new Promise((resolve) => setImmediate(resolve));
		clock.advance(5_000);
		assert.ok(!manager.awaitsTarget());
		manager.checkTarget();
		release();
		await finishing;

		assert.deepEqual([property('total'), property('target_met')], ['00:15:00', 'true']);
		assert.ok(finish(notices)?.includes('target met'), finish(notices));
		assert.ok(!notices.some((n) => n.includes('target passed')), notices.join());
	});

	it('stops waiting for the target at the last open step, also when it isn’t the last in the list', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const note = (marks: string) =>
			'#timed #target/15m\n' + ['Start', 'Two', 'Three'].map((text, i) => `- [${marks[i]}] ${text}\n`).join('');
		await manager.handleFileContent(file, note('  x'));
		await manager.handleFileContent(file, note('x x'));
		clock.advance(15 * MIN);
		let release = () => {};
		vault.gate = new Promise((resolve) => (release = resolve));
		const finishing = manager.handleFileContent(file, note('xxx'));
		clock.advance(5_000);
		assert.ok(!manager.awaitsTarget());
		release();
		await finishing;
		assert.deepEqual([property('status'), property('target_met')], ['completed', 'true']);
		assert.ok(finish(notices)?.includes('target met'), finish(notices));
	});

	it('leaves the tag out of the checklist’s name', async () => {
		const { notices } = await start();
		assert.ok(notices.includes('▶️ "Daily - Startup" started'), notices.join());
	});

	it('records a miss at the first step past the target, so an abandoned run has it', async () => {
		const { manager } = await start();
		clock.advance(16 * MIN);
		await manager.handleFileContent(file, render(2));
		assert.deepEqual([property('status'), property('target_met')], ['running', 'false']);
	});

	it('waits for the end of the run when the summary is not kept up to date', async () => {
		const { manager, notices } = await start({ updateSummaryEachStep: false });
		clock.advance(16 * MIN);
		await manager.handleFileContent(file, render(2));
		assert.deepEqual([property('target'), property('target_met')], ['00:15:00', '']);

		clock.advance(MIN);
		await manager.handleFileContent(file, render(3));
		assert.equal(property('target_met'), 'false');
		assert.ok(finish(notices)?.includes('finished in 00:17:00, 02:00 over target —'), finish(notices));
	});

	it('has no result when stopped before the target', async () => {
		const { manager, notices } = await start();
		clock.advance(6 * MIN);
		await manager.handleFileContent(file, render(2));
		await manager.stopActiveSession();
		assert.equal(property('target_met'), '');
		assert.ok(finish(notices)?.includes('finished in 00:06:00 (stopped early) —'), finish(notices));
	});

	it('is a miss when stopped past the target, in a step that was never finished', async () => {
		const { manager, notices } = await start();
		clock.advance(12 * MIN);
		await manager.handleFileContent(file, render(2));
		clock.advance(8 * MIN);
		await manager.stopActiveSession();
		assert.deepEqual([property('total'), property('target_met')], ['00:12:00', 'false']);
		assert.ok(finish(notices)?.includes('finished in 00:12:00 (stopped early), target missed —'), finish(notices));
	});

	it('does not count pauses, whether resumed by hand, by a step, or never', async () => {
		const { manager } = await start();
		clock.advance(5 * MIN);
		manager.pauseSession();
		clock.advance(30 * MIN);
		manager.checkTarget();
		manager.resumeSession();
		clock.advance(MIN);
		manager.pauseSession();
		clock.advance(30 * MIN);
		await manager.handleFileContent(file, render(2));
		assert.deepEqual([property('total'), property('target_met')], ['00:06:00', '']);

		manager.pauseSession();
		clock.advance(30 * MIN);
		await manager.stopActiveSession();
		assert.equal(property('target_met'), '');
	});

	it('gives the sidebar the target and a start time without the pauses', async () => {
		const { manager } = await start();
		clock.advance(MIN);
		manager.pauseSession();
		clock.advance(2 * MIN);
		manager.resumeSession();
		const run = manager.getActiveRun();
		assert.deepEqual([run?.target, run?.activeSince], [{ ms: 15 * MIN, label: '15m' }, 2 * MIN]);
	});

	it('says once that the target has passed, as a routine notice', async () => {
		const { manager, notices, noticeOptions } = await start();
		const passed = () => notices.filter((n) => n.includes('target passed'));
		clock.advance(15 * MIN);
		manager.checkTarget();
		assert.deepEqual(passed(), []);
		assert.ok(manager.awaitsTarget());

		clock.advance(1_000);
		manager.checkTarget();
		manager.checkTarget();
		assert.deepEqual(passed(), ['⏱ 15m target passed']);
		assert.equal(noticeOptions[notices.indexOf('⏱ 15m target passed')]?.routine, true);
		assert.ok(!manager.awaitsTarget());
	});

	it('has nothing to wait for while paused, without a target or without a run', async () => {
		const { manager } = await start();
		manager.pauseSession();
		assert.ok(!manager.awaitsTarget());
		manager.resumeSession();
		assert.ok(manager.awaitsTarget());
		await manager.stopActiveSession();
		assert.ok(!manager.awaitsTarget());

		const other = await start({}, '#timed');
		assert.ok(!other.manager.awaitsTarget());
	});

	it('warns about a target it can’t read when the run starts, not before, and times the run without one', async () => {
		const { manager, notices, noticeOptions } = makeManager(vault, clock);
		await manager.handleFileContent(file, render(0, '#timed #target/1'));
		await manager.handleFileContent(file, render(0, '#timed #target/15'));
		assert.equal(notices.length, 0);

		await manager.handleFileContent(file, render(1, '#timed #target/15'));
		const warning = "Checklist with timer: Can't read #target/15, write it like #target/15m. This run has no target.";
		assert.ok(notices.includes(warning), notices.join());
		assert.ok(!noticeOptions[notices.indexOf(warning)]?.routine, 'it shows whatever the Step notices setting');

		clock.advance(MIN);
		await manager.handleFileContent(file, render(2, '#timed #target/15'));
		assert.deepEqual([property('total'), property('target'), property('target_met')], ['00:01:00', '', '']);
	});

	it('keeps the target the run started with, and warns once when it changes', async () => {
		const { manager, notices } = await start();
		for (const tagLine of ['#timed #target/2 Startup', '#timed #target/20 Startup', '#timed #target/20m Startup']) {
			await manager.handleFileContent(file, render(1, tagLine));
		}
		assert.equal(notices.filter((n) => n.includes('you changed the target')).length, 1);

		clock.advance(16 * MIN);
		await manager.handleFileContent(file, render(2, '#timed #target/20m Startup'));
		assert.deepEqual([property('target'), property('target_met')], ['00:15:00', 'false']);
	});
});

// README.md's "Example output" block is what users see before installing, so it
// must be exactly what the plugin writes. A run note format change fails here
// until the README is updated too.
describe('README example output', () => {
	it('matches the note body the plugin writes for the same run', async () => {
		const vault = new FakeVault();
		const clock = new FakeClock();
		const { manager } = makeManager(vault, clock, { showReadingViewBarChart: false });
		const file = sourceFile('Week Plan.md');
		const render = (checked: number) =>
			'#timed\n' +
			['Start week plan', 'Review calendar', 'Draft priorities', 'Send updates']
				.map((text, i) => `- [${i < checked ? 'x' : ' '}] ${text}`)
				.join('\n') +
			'\n';

		await manager.handleFileContent(file, render(0));
		await manager.handleFileContent(file, render(1));
		for (const [checked, ms] of [
			[2, 134_000],
			[3, 521_000],
			[4, 63_000],
		] as const) {
			clock.advance(ms);
			await manager.handleFileContent(file, render(checked));
		}

		const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
		const example = /## Example output\n[\s\S]*?```\n([\s\S]*?)```/.exec(readme)?.[1];
		assert.ok(example, 'README.md has a fenced block under "## Example output"');
		const body = vault.findContent('Week Plan timing')?.replace(/^---\n[\s\S]*?\n---\n\n/, '');
		assert.equal(body?.trim(), example.trim());
	});
});

describe('SessionManager — getActiveRun (for the checklist sidebar)', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('is null when no run is going', () => {
		const { manager } = makeManager(vault, clock);
		assert.equal(manager.getActiveRun(), null);
	});

	it('gives the run’s note, block, recorded step times by index, and the current step', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, 'intro\n#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, 'intro\n#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(5_000);
		await manager.handleFileContent(file, 'intro\n#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		assert.deepEqual(manager.getActiveRun(), {
			filePath: 'Week Plan.md',
			blockStartLine: 2,
			recorded: [{ index: 1, durationMs: 5_000 }],
			currentIndex: 2,
			currentStartTime: 5_000,
			pausedAt: null,
			startIndex: 0,
			target: null,
			activeSince: 0,
		});
	});

	it('shows the pause', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		clock.advance(2_000);
		manager.pauseSession();

		assert.equal(manager.getActiveRun()?.pausedAt, 2_000);
		assert.equal(manager.getActiveRun()?.currentIndex, 1);
	});

	it('goes back to a step that is unticked again, and says so', async () => {
		const { manager, getStatusChangeCount } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.equal(manager.getActiveRun()?.currentIndex, 2);
		const before = getStatusChangeCount();
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');

		assert.equal(manager.getActiveRun()?.currentIndex, 1);
		assert.ok(getStatusChangeCount() > before);
	});

	it('signals a status change on every timed check-off, so the sidebar refreshes its times', async () => {
		const { manager, getStatusChangeCount } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		const afterStart = getStatusChangeCount();
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		assert.ok(getStatusChangeCount() > afterStart);
	});
});

describe('SessionManager — checkStep (a tick from the run card)', () => {
	it('checks a step, times it, and never unchecks one that is already checked', async () => {
		const vault = new FakeVault();
		const clock = new FakeClock();
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		vault.disk.set(file.path, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 1, 'Start');
		clock.advance(4_000);

		// The second one was clicked before the first was handled.
		const ticks = await Promise.all([manager.toggleStep(file, 2, 'Two'), manager.checkStep(file, 2, 'Two')]);

		assert.deepEqual(ticks, [true, true]);
		assert.equal(vault.disk.get(file.path), '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		assert.equal(manager.getActiveRun()?.currentIndex, 2);
		assert.deepEqual(manager.getActiveRun()?.recorded, [{ index: 1, durationMs: 4_000 }]);

		clock.advance(1_000);
		await manager.checkStep(file, 3, 'Three');
		assert.match(vault.findContent('Week Plan timing') ?? '', /- 00:00:01 - Three/);
	});

	it('times a step checked elsewhere that it had not seen yet, and refuses a changed one', async () => {
		const vault = new FakeVault();
		const clock = new FakeClock();
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		vault.disk.set(file.path, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 1, 'Start');
		vault.disk.set(file.path, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');

		assert.equal(await manager.checkStep(file, 2, 'Two'), true);
		assert.equal(manager.getActiveRun()?.currentIndex, 2);
		assert.equal(await manager.checkStep(file, 3, 'Other'), false);
	});
});

describe('SessionManager — toggleStep (a tick from the checklist sidebar)', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	it('ticks the step in the note on disk and times it like a tick in the editor', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		const content = '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n';
		vault.disk.set(file.path, content);
		await manager.handleFileContent(file, content);

		assert.equal(await manager.toggleStep(file, 1, 'Start'), true);
		assert.equal(vault.disk.get(file.path), '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		assert.ok(notices.includes('▶️ "Week Plan" started'));

		clock.advance(4_000);
		await manager.toggleStep(file, 2, 'Two');
		assert.match(vault.findContent('Week Plan timing') ?? '', /- 00:00:04 - Two/);
	});

	it('writes into the open editor when the note is open in a pane', async () => {
		const editors = new FakeEditorAccess();
		const { manager } = makeManager(vault, clock, { resetOnCompletion: false }, undefined, editors);
		const file = sourceFile('List.md');
		const editor = editors.open(file.path, '#checklist\n- [ ] A\n');

		assert.equal(await manager.toggleStep(file, 1, 'A'), true);
		assert.equal(editor.getValue(), '#checklist\n- [x] A\n');
		assert.equal(vault.disk.has(file.path), false, 'no disk write under an open editor');
	});

	it('starts and times a run on a note it has never seen (first tick after a restart)', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		vault.disk.set(file.path, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');

		await manager.toggleStep(file, 1, 'Start');
		assert.ok(notices.includes('▶️ "Week Plan" started'));

		clock.advance(4_000);
		await manager.toggleStep(file, 2, 'Two');
		assert.match(vault.findContent('Week Plan timing') ?? '', /- 00:00:04 - Two/);
	});

	it('starts a run on a never-seen note that is open in an editor', async () => {
		const editors = new FakeEditorAccess();
		const { manager, notices } = makeManager(vault, clock, {}, undefined, editors);
		const file = sourceFile('Week Plan.md');
		editors.open(file.path, '#timed\n- [ ] Start\n- [ ] Two\n');

		await manager.toggleStep(file, 1, 'Start');
		assert.ok(notices.includes('▶️ "Week Plan" started'));
	});

	it('starts a new run on the first tick after a finished run reset the checklist', async () => {
		const { manager, notices } = makeManager(vault, clock, { resetOnCompletion: true });
		const file = sourceFile('Week Plan.md');
		vault.disk.set(file.path, '#timed\n- [ ] Start\n- [ ] Two\n');

		await manager.toggleStep(file, 1, 'Start');
		clock.advance(1_000);
		await manager.toggleStep(file, 2, 'Two');
		assert.equal(vault.disk.get(file.path), '#timed\n- [ ] Start\n- [ ] Two\n', 'reset after the run');
		const startsBefore = notices.filter((n) => n.includes('started')).length;

		await manager.toggleStep(file, 1, 'Start');
		assert.equal(
			notices.filter((n) => n.includes('started')).length,
			startsBefore + 1,
			'the tick after the reset starts a new run',
		);
	});

	it('keeps every tick when several come in before the first has finished writing', async () => {
		const { manager } = makeManager(vault, clock, { resetOnCompletion: false });
		const file = sourceFile('List.md');
		vault.disk.set(file.path, '#checklist\n- [ ] A\n- [ ] B\n- [ ] C\n');

		await Promise.all([
			manager.toggleStep(file, 1, 'A'),
			manager.toggleStep(file, 2, 'B'),
			manager.toggleStep(file, 3, 'C'),
		]);

		assert.equal(vault.disk.get(file.path), '#checklist\n- [x] A\n- [x] B\n- [x] C\n');
	});

	it('refuses, and leaves the note alone, when the line no longer holds that step', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('List.md');
		vault.disk.set(file.path, '#checklist\n- [ ] Renamed\n');

		assert.equal(await manager.toggleStep(file, 1, 'A'), false);
		assert.equal(vault.disk.get(file.path), '#checklist\n- [ ] Renamed\n');
	});
});

describe('SessionManager — routine notices', () => {
	it('marks start, step, pause and resume notices as routine, and the finish notice and warnings not', async () => {
		const vault = new FakeVault();
		const clock = new FakeClock();
		const { manager, notices, noticeOptions } = makeManager(vault, clock);
		const file = sourceFile('Week Plan.md');
		await manager.handleFileContent(file, '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		clock.advance(1_000);
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		manager.pauseSession();
		manager.resumeSession();
		manager.pauseSession();
		manager.pauseSession(); // warning: already paused
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [x] Two\n- [x] Three\n');

		const routine = notices.filter((_, i) => noticeOptions[i]?.routine === true);
		assert.deepEqual(routine, [
			'▶️ "Week Plan" started',
			'⏱ 00:00:01 - Two',
			'⏸️ "Week Plan" paused — run "Resume active timer" or check off the next step to continue',
			'▶️ "Week Plan" resumed',
			'⏸️ "Week Plan" paused — run "Resume active timer" or check off the next step to continue',
			'⏱ 00:00:00 - Three',
		]);
		assert.ok(notices.some((n, i) => n.startsWith('✅') && noticeOptions[i]?.routine !== true));
		assert.ok(notices.some((n, i) => n.includes('already paused') && noticeOptions[i]?.routine !== true));
	});
});

describe('SessionManager — reset, automatic and by hand', () => {
	let vault: FakeVault;
	let clock: FakeClock;

	beforeEach(() => {
		vault = new FakeVault();
		clock = new FakeClock();
	});

	const settle = () => new Promise((resolve) => setImmediate(resolve));

	// A note open in a pane, whose every change reaches the manager the way
	// main.ts's editor-change handler passes it on.
	function openNote(content: string, overrides: Partial<ChecklistTimerSettings> = {}) {
		const editors = new FakeEditorAccess();
		const made = makeManager(vault, clock, overrides, undefined, editors);
		const file = sourceFile('Note.md');
		const editor = editors.open(file.path, content);
		made.manager.seedBlockState(file, content);
		let writing = false;
		editor.onChange = (value) => {
			// CodeMirror throws on an update started from within an update.
			assert.equal(writing, false, 'the editor was written to from inside its own change event');
			writing = true;
			void made.manager.handleFileContent(file, value);
			writing = false;
		};
		const undo = async () => {
			const options = made.noticeOptions.filter((o) => o?.undo).at(-1);
			assert.ok(options?.undo, 'a notice offers Undo');
			await options.undo();
			await settle();
		};
		return { ...made, file, editor, undo };
	}

	it('resets an untimed checklist once every step is checked, in any order', async () => {
		const { editor, notices } = openNote('#checklist\n- [ ] A\n- [ ] B\n');
		editor.setValue('#checklist\n- [ ] A\n- [x] B\n');
		await settle();
		assert.equal(editor.getValue(), '#checklist\n- [ ] A\n- [x] B\n', 'not done yet');
		editor.setValue('#checklist\n- [x] A\n- [x] B\n');
		await settle();
		assert.equal(editor.getValue(), '#checklist\n- [ ] A\n- [ ] B\n');
		assert.deepEqual(notices, ['✅ "Note" done, checklist reset']);
		assert.equal(vault.files.size, 0, 'an untimed checklist has no run note');
	});

	it('resets once, with one notice, on a sidebar tick in an open note', async () => {
		const { manager, file, editor, notices } = openNote('#checklist\n- [x] A\n- [ ] B\n');
		await manager.toggleStep(file, 2, 'B');
		await settle();
		assert.equal(editor.getValue(), '#checklist\n- [ ] A\n- [ ] B\n');
		assert.equal(notices.length, 1);
	});

	it('leaves an untimed checklist checked when the setting is off', async () => {
		const { editor, notices } = openNote('#checklist\n- [ ] A\n', { resetOnCompletion: false });
		editor.setValue('#checklist\n- [x] A\n');
		await settle();
		assert.equal(editor.getValue(), '#checklist\n- [x] A\n');
		assert.deepEqual(notices, []);
	});

	it('leaves lists without a tag, and other checklists in the note, alone', async () => {
		const { editor } = openNote('- [ ] Loose\n\n#checklist\n- [ ] A\n\n#checklist\n- [x] B\n- [ ] C\n');
		editor.setValue('- [x] Loose\n\n#checklist\n- [ ] A\n\n#checklist\n- [x] B\n- [ ] C\n');
		await settle();
		editor.setValue('- [x] Loose\n\n#checklist\n- [x] A\n\n#checklist\n- [x] B\n- [ ] C\n');
		await settle();
		assert.equal(
			editor.getValue(),
			'- [x] Loose\n\n#checklist\n- [ ] A\n\n#checklist\n- [x] B\n- [ ] C\n',
		);
	});

	it('does not reset a checklist that was already fully checked when first seen', async () => {
		const content = '#checklist\n- [x] A\n- [x] B\n';
		const { manager, file, editor } = openNote(content);
		await manager.handleFileContent(file, content);
		assert.equal(editor.getValue(), content);
	});

	it('resets a timed checklist whose run was lost, without starting a run', async () => {
		const { manager, file, editor, notices } = openNote('#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 3, 'Three');
		await settle();
		assert.equal(editor.getValue(), '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		assert.equal(manager.hasActiveSession(), false);
		assert.deepEqual(notices, ['✅ "Note" done, checklist reset']);
	});

	it('completes the run when the last step was already checked at the start', async () => {
		const { manager, file, editor } = openNote('#timed\n- [ ] Start\n- [ ] Two\n- [x] Three\n');
		await manager.toggleStep(file, 1, 'Start');
		clock.advance(2_000);
		await manager.toggleStep(file, 2, 'Two');
		await settle();
		assert.equal(manager.hasActiveSession(), false);
		assert.match(vault.findContent('Note timing') ?? '', /status: completed/);
		assert.equal(editor.getValue(), '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
	});

	it('does not read Cmd+Z after a completed run as a new run', async () => {
		const { manager, file, editor, notices } = openNote('#timed\n- [ ] Start\n- [ ] Two\n', {
			overwriteExistingFile: true,
		});
		await manager.toggleStep(file, 1, 'Start');
		clock.advance(2_000);
		await manager.toggleStep(file, 2, 'Two');
		await settle();
		const runNote = vault.findContent('Note timing');
		const noticeCount = notices.length;

		clock.advance(60_000);
		editor.setValue('#timed\n- [x] Start\n- [x] Two\n');
		await settle();
		assert.equal(editor.getValue(), '#timed\n- [x] Start\n- [x] Two\n', 'the undo sticks');
		assert.equal(vault.findContent('Note timing'), runNote, 'the run note is untouched');
		assert.equal(notices.length, noticeCount);
	});

	it('Undo puts the check marks back without resetting again or starting a run', async () => {
		const { manager, file, editor, undo, notices } = openNote('#timed\n- [x] Start\n- [X] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 3, 'Three');
		await settle();
		await undo();
		assert.equal(editor.getValue(), '#timed\n- [x] Start\n- [X] Two\n- [x] Three\n');
		assert.equal(manager.hasActiveSession(), false);
		assert.equal(notices.length, 1);
	});

	it('Undo refuses once the checklist was used again', async () => {
		const { manager, file, editor, undo, notices } = openNote('#checklist\n- [x] A\n- [ ] B\n');
		await manager.toggleStep(file, 2, 'B');
		await manager.toggleStep(file, 1, 'A');
		await settle();
		await undo();
		assert.equal(editor.getValue(), '#checklist\n- [x] A\n- [ ] B\n');
		assert.ok(notices.at(-1)?.includes("can't be undone"));
	});

	it('resets a half-checked checklist by hand, and the next tick still starts a run', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		vault.disk.set(file.path, '#timed\n- [x] Start\n- [ ] Two\n');
		assert.equal(await manager.resetChecklist(file, 1, ['Start', 'Two']), true);
		assert.equal(vault.disk.get(file.path), '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.toggleStep(file, 1, 'Start');
		assert.ok(notices.includes('▶️ "Note" started'));
	});

	it('stops the run, keeping its times, when its checklist is reset by hand', async () => {
		const { manager, file, editor, noticeOptions } = openNote('#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 1, 'Start');
		clock.advance(3_000);
		await manager.toggleStep(file, 2, 'Two');
		await manager.resetActiveChecklist();
		await settle();
		assert.equal(manager.hasActiveSession(), false);
		assert.equal(editor.getValue(), '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		const runNote = vault.findContent('Note timing') ?? '';
		assert.match(runNote, /status: stopped/);
		assert.match(runNote, /total: 00:00:03/);
		assert.ok(noticeOptions.some((o) => o?.autoOpen), 'opens the run note like Stop does');
		assert.ok(!noticeOptions.some((o) => o?.undo && o.outputFile), 'Undo has a notice of its own');
	});

	it('refuses a stale reset and leaves the run going', async () => {
		const { manager, file, editor } = openNote('#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.toggleStep(file, 1, 'Start');
		assert.equal(await manager.resetChecklist(file, 1, ['Start', 'Old name']), false);
		assert.equal(manager.hasActiveSession(), true);
		assert.equal(editor.getValue(), '#timed\n- [x] Start\n- [ ] Two\n');
	});

	it('resets the active checklist even after a step was added at the end', async () => {
		const { manager, file, editor } = openNote('#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.toggleStep(file, 1, 'Start');
		editor.setValue('#timed\n- [x] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.resetActiveChecklist();
		assert.equal(editor.getValue(), '#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
	});

	it('stops the run when its note was renamed since the run started', async () => {
		const { manager } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		vault.disk.set(file.path, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.toggleStep(file, 1, 'Start');
		// Obsidian changes the path of the same TFile.
		(file as unknown as { path: string }).path = 'Renamed.md';
		vault.disk.set('Renamed.md', vault.disk.get('Note.md') ?? '');
		await manager.resetActiveChecklist();
		assert.equal(manager.hasActiveSession(), false);
		assert.equal(vault.disk.get('Renamed.md'), '#timed\n- [ ] Start\n- [ ] Two\n');
	});

	it('times the first tick in the editor after the note was renamed mid-run', async () => {
		const { manager, file, editor } = openNote('#timed\n- [ ] Start\n- [ ] Two\n- [ ] Three\n');
		await manager.toggleStep(file, 1, 'Start');
		(file as unknown as { path: string }).path = 'Renamed.md';
		clock.advance(5_000);
		editor.setValue('#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n');
		await settle();
		assert.match(vault.findContent('Note timing') ?? '', /- 00:00:05 - Two/);
	});

	for (const tag of ['#timed', '#checklist']) {
		it(`does not reset again when Cmd+Z goes past a later tick to the reset (${tag})`, async () => {
			const { manager, file, editor } = openNote(`${tag}\n- [x] A\n- [x] B\n- [ ] C\n`);
			await manager.toggleStep(file, 3, 'C');
			await settle();
			editor.setValue(`${tag}\n- [ ] A\n- [x] B\n- [ ] C\n`);
			await settle();
			editor.setValue(`${tag}\n- [ ] A\n- [ ] B\n- [ ] C\n`);
			await settle();
			editor.setValue(`${tag}\n- [x] A\n- [x] B\n- [x] C\n`);
			await settle();
			assert.equal(editor.getValue(), `${tag}\n- [x] A\n- [x] B\n- [x] C\n`);
			assert.equal(vault.files.size, 0, 'no run note');
		});
	}

	it('does not read Cmd+Z as a run when it also takes back the last tick', async () => {
		const { manager, file, editor, notices } = openNote('#timed\n- [x] A\n- [x] B\n- [ ] C\n');
		await manager.toggleStep(file, 3, 'C');
		await settle();
		editor.setValue('#timed\n- [x] A\n- [x] B\n- [ ] C\n');
		await settle();
		assert.equal(manager.hasActiveSession(), false);
		assert.equal(notices.length, 1);
	});

	it('still counts several check-offs in one change after a reset', async () => {
		const { manager, file, editor } = openNote('#timed\n- [x] A\n- [x] B\n- [x] C\n- [ ] D\n');
		await manager.toggleStep(file, 4, 'D');
		await settle();
		editor.setValue('#timed\n- [x] A\n- [x] B\n- [ ] C\n- [ ] D\n');
		await settle();
		assert.equal(manager.hasActiveSession(), true);
	});

	it('does not reset when a finished checklist moves back to a line it was on before', async () => {
		const { manager, file, editor, undo } = openNote('#checklist\n- [x] A\n- [ ] B\n');
		editor.setValue('\n#checklist\n- [x] A\n- [ ] B\n');
		await manager.toggleStep(file, 3, 'B');
		await settle();
		await undo();
		editor.setValue('#checklist\n- [x] A\n- [x] B\n');
		await settle();
		assert.equal(editor.getValue(), '#checklist\n- [x] A\n- [x] B\n');
	});

	it('completes the run when only a step before the start is still unchecked', async () => {
		const { manager, file } = openNote('#timed\n- [ ] Pre\n- [ ] #start Go\n- [ ] Two\n- [x] Three\n');
		await manager.toggleStep(file, 2, '#start Go');
		clock.advance(1_000);
		await manager.toggleStep(file, 3, 'Two');
		await settle();
		assert.equal(manager.hasActiveSession(), false);
	});

	it('counts the first tick in the editor once the note was recorded on opening', async () => {
		const { manager, notices } = makeManager(vault, clock);
		const file = sourceFile('Note.md');
		manager.seedBlockState(file, '#timed\n- [ ] Start\n- [ ] Two\n');
		await manager.handleFileContent(file, '#timed\n- [x] Start\n- [ ] Two\n');
		assert.ok(notices.includes('▶️ "Note" started'));
	});

	it('ends the next run when its last steps are checked in one change', async () => {
		const { manager, file, editor } = openNote('#timed\n- [x] A\n- [x] B\n- [ ] C\n');
		await manager.toggleStep(file, 3, 'C');
		await manager.toggleStep(file, 1, 'A');
		clock.advance(2_000);
		editor.setValue('#timed\n- [x] A\n- [x] B\n- [x] C\n');
		await settle();
		assert.equal(manager.hasActiveSession(), false);
		assert.match(vault.findContent('Note timing') ?? '', /- 00:00:02 - B/);
	});

	it('still recognises Cmd+Z of a reset after a line above the list came and went', async () => {
		const { manager, file, editor } = openNote('#timed\n- [x] A\n- [x] B\n- [ ] C\n');
		await manager.toggleStep(file, 3, 'C');
		await settle();
		editor.setValue('Text\n#timed\n- [ ] A\n- [ ] B\n- [ ] C\n');
		editor.setValue('#timed\n- [ ] A\n- [ ] B\n- [ ] C\n');
		editor.setValue('#timed\n- [x] A\n- [x] B\n- [x] C\n');
		await settle();
		assert.equal(editor.getValue(), '#timed\n- [x] A\n- [x] B\n- [x] C\n');
		assert.equal(vault.files.size, 0, 'no run note');
	});

	it('keeps each checklist its own state when one moves to where another was', async () => {
		const one = '#checklist\n- [ ] A\n- [ ] B\n\n';
		const { editor, notices } = openNote(`${one}#checklist\n- [x] C\n- [ ] D\n`);
		editor.setValue(`x\n\ny\n\n${one}#checklist\n- [x] C\n- [ ] D\n`);
		editor.setValue(`x\n\ny\n\n${one}#checklist\n- [x] C\n- [x] D\n`);
		await settle();
		assert.equal(editor.getValue(), `x\n\ny\n\n${one}#checklist\n- [ ] C\n- [ ] D\n`);
		assert.equal(notices.length, 1);
	});

	it('names the checklist that was reset when its note holds several', async () => {
		const { manager, file, notices } = openNote('#checklist Groceries\n- [ ] A\n\n#checklist\n- [ ] B\n- [ ] C\n');
		await manager.toggleStep(file, 1, 'A');
		await manager.toggleStep(file, 4, 'B');
		await manager.resetChecklist(file, 4, ['B', 'C']);
		assert.deepEqual(notices, ['✅ "Note - Groceries" done, checklist reset', '"Note - List 2": checklist reset']);
	});

	it('only notifies when there is no run to reset', async () => {
		const { manager, notices } = makeManager(vault, clock);
		await manager.resetActiveChecklist();
		assert.deepEqual(notices, ['Checklist with timer: no run in progress to reset.']);
	});
});
