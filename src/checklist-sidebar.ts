import {
	Component,
	ItemView,
	Keymap,
	MarkdownRenderer,
	MarkdownView,
	Notice,
	TFile,
	WorkspaceLeaf,
	debounce,
	setIcon,
	TagCache,
} from 'obsidian';
import type { SessionManager } from './session-manager';
import type { ChecklistTimerSettings } from './settings-schema';
import { buildSidebar, SidebarChecklist, SidebarGroup, SidebarNote, SidebarStep } from './utils/sidebar-model';

// The checklist sidebar: every checklist in the vault, grouped by note, with
// the run's step times next to its steps. See
// docs/adr/0001-own-checklist-sidebar.md. What to show is worked out in
// utils/sidebar-model.ts; this file only draws it and handles clicks.

export const CHECKLIST_SIDEBAR_VIEW_TYPE = 'checklist-timer-sidebar';

const TICK_MS = 1_000;
// How long a step's row flashes once its time is recorded; matches the
// checklist-timer-recorded animation in styles.css.
const FLASH_MS = 1_500;

// Identifies a step across redraws: its note and line.
function stepKey(path: string, line: number): string {
	return `${path}:${line}`;
}

export interface ChecklistSidebarHost {
	settings: ChecklistTimerSettings;
	sessionManager: SessionManager;
}

export class ChecklistSidebarView extends ItemView {
	// Note contents as of the last full render, so the per-second tick can
	// update times without reading notes again.
	private notes: SidebarNote[] = [];
	// Time cells by `path:line`, updated in place by the tick.
	private timeCells = new Map<string, HTMLElement>();
	// One child Component per render: Dataview's inline queries (and other
	// post-processors) hang their own children on it, and unloading it on the
	// next render cleans them up.
	private renderChild: Component | null = null;
	// Guards against an older, slower render finishing after a newer one.
	private renderGeneration = 0;
	private tickId: number | null = null;
	// Steps (`path:line`) seen with a recorded time in the run in progress, to
	// spot the one that was just recorded; null while no run is going.
	private knownRecorded: Set<string> | null = null;
	// When each step's time was recorded, for the flash. Survives redraws, so
	// a redraw mid-flash carries on instead of restarting it.
	private recordedAt = new Map<string, number>();

	constructor(
		leaf: WorkspaceLeaf,
		private readonly host: ChecklistSidebarHost,
	) {
		super(leaf);
	}

	getViewType(): string {
		return CHECKLIST_SIDEBAR_VIEW_TYPE;
	}

	getDisplayText(): string {
		return 'Checklists';
	}

	getIcon(): string {
		return 'list-checks';
	}

	async onOpen(): Promise<void> {
		// Not reset by each new event, so a burst of ticks still redraws within
		// 200 ms instead of waiting for the burst to end.
		const refresh = debounce(() => void this.refresh(), 200, false);
		// Only a note that is or was a checklist note changes the sidebar;
		// skipping the rest saves a redraw (Dataview included) on every typing
		// pause anywhere in the vault.
		this.registerEvent(
			this.app.metadataCache.on('changed', (file, _data, cache) => {
				const wasShown = this.notes.some((note) => note.path === file.path);
				if (wasShown || this.hasChecklistTag(cache.tags)) refresh();
			}),
		);
		// Typing in a note shown here updates it without waiting for a save.
		this.registerEvent(
			this.app.workspace.on('editor-change', (_editor, info) => {
				const path = info.file?.path;
				if (path && this.notes.some((note) => note.path === path)) refresh();
			}),
		);
		this.registerEvent(this.app.vault.on('delete', refresh));
		this.registerEvent(this.app.vault.on('rename', refresh));
		await this.refresh();
	}

	async onClose(): Promise<void> {
		this.stopTicker();
		this.renderChild?.unload();
		this.renderChild = null;
	}

	// On screen now: its sidebar is expanded and it is the tab shown there.
	isVisible(): boolean {
		return this.containerEl.isShown();
	}

	// Rereads the tagged notes and redraws everything.
	async refresh(): Promise<void> {
		const generation = ++this.renderGeneration;
		const notes = await this.readTaggedNotes();
		if (generation !== this.renderGeneration) return;
		this.notes = notes;
		await this.render(generation);
	}

	// Called when the run starts, records a step, pauses, resumes or ends:
	// redraws the run header and the times, or everything when the run moved
	// to another note. The per-second tick goes through updateTimes instead.
	onRunChanged(): void {
		// A run that started or ended in another note moves which group comes
		// first, so that needs a full redraw.
		const runPath = this.host.sessionManager.getActiveRun()?.filePath ?? null;
		if (runPath !== this.drawnRunPath) {
			void this.refresh();
			return;
		}
		this.renderHeader();
		this.updateTimes();
	}

	// The note whose group was drawn first as holding the run.
	private drawnRunPath: string | null = null;

	private async readTaggedNotes(): Promise<SidebarNote[]> {
		// The metadata cache knows each note's tags; only notes carrying one of
		// the two tags are read.
		const files = this.app.vault
			.getMarkdownFiles()
			.filter((file) => this.hasChecklistTag(this.app.metadataCache.getFileCache(file)?.tags));
		return Promise.all(
			files.map(async (file) => ({
				path: file.path,
				title: file.basename,
				// A note open in a pane can be ahead of the saved file (a tick
				// written into the editor isn't saved yet), so its editor wins.
				content: this.openEditorContent(file.path) ?? (await this.app.vault.cachedRead(file)),
			})),
		);
	}

	private openEditorContent(path: string): string | null {
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) return view.editor.getValue();
		}
		return null;
	}

	private hasChecklistTag(tags: TagCache[] | undefined): boolean {
		const needles = [this.host.settings.checklistTag, this.host.settings.timedTag].map((t) =>
			t.toLowerCase(),
		);
		return (tags ?? []).some((t) => needles.some((needle) => t.tag.toLowerCase().includes(needle)));
	}

	private model(showCompleted = this.host.settings.showCompletedChecklists): SidebarGroup[] {
		const settings = this.host.settings;
		return buildSidebar(
			this.notes,
			{
				checklistTag: settings.checklistTag,
				timedTag: settings.timedTag,
				showCompleted,
			},
			this.host.sessionManager.getActiveRun(),
			Date.now(),
		);
	}

	private async render(generation: number): Promise<void> {
		this.renderChild?.unload();
		const child = new Component();
		this.renderChild = child;
		this.addChild(child);

		const root = this.contentEl;
		const scrollTop = root.scrollTop;
		root.empty();
		root.addClass('checklist-timer-sidebar');
		this.timeCells.clear();
		root.createDiv({ cls: 'checklist-timer-sidebar-header' });
		this.renderHeader();

		const groups = this.model();
		this.noteRecorded(groups);
		this.drawnRunPath = this.host.sessionManager.getActiveRun()?.filePath ?? null;
		if (groups.length === 0) {
			// Hidden because they're all done, or none exist at all?
			const allDone = this.model(true).length > 0;
			root.createEl('p', {
				cls: 'checklist-timer-sidebar-empty',
				text: allDone
					? 'Every checklist is done.'
					: `No checklists yet. Put ${this.host.settings.checklistTag} on the line above a list of checkboxes.`,
			});
		}
		for (const group of groups) {
			if (generation !== this.renderGeneration) return;
			await this.renderGroup(root, group, child);
		}
		root.scrollTop = scrollTop;
		this.syncTicker();
	}

	// The run card at the top: note, current step with its running time, how
	// far along the run is, and pause/resume and stop.
	private renderHeader(): void {
		const header = this.contentEl.querySelector<HTMLElement>('.checklist-timer-sidebar-header');
		if (!header) return;
		header.empty();
		this.headerTimeEl = null;
		const run = this.host.sessionManager.getActiveRun();
		if (!run) {
			header.hide();
			return;
		}
		header.show();
		const paused = run.pausedAt !== null;
		header.toggleClass('is-paused', paused);
		const title = this.notes.find((note) => note.path === run.filePath)?.title ?? run.filePath;
		const steps =
			this.model()
				.find((group) => group.hasRun)
				?.checklists.find((checklist) => checklist.startLine === run.blockStartLine)?.steps ?? [];
		const current = steps.find((step) => step.live);

		const top = header.createDiv({ cls: 'checklist-timer-run-top' });
		setIcon(top.createSpan({ cls: 'checklist-timer-run-icon' }), paused ? 'pause' : 'timer');
		top.createSpan({ cls: 'checklist-timer-run-title', text: paused ? `${title} · paused` : title });
		const buttons = top.createDiv({ cls: 'checklist-timer-run-buttons' });
		this.iconButton(buttons, paused ? 'play' : 'pause', paused ? 'Resume timer' : 'Pause timer', () =>
			this.host.sessionManager.togglePause(),
		);
		this.iconButton(buttons, 'square', 'Stop timer', () => {
			void this.host.sessionManager.stopActiveSession();
		});

		const body = header.createDiv({ cls: 'checklist-timer-run-body' });
		body.createDiv({ cls: 'checklist-timer-run-step', text: current?.text ?? '' });
		this.headerTimeEl = body.createDiv({ cls: 'checklist-timer-run-time', text: current?.time ?? '' });

		if (steps.length > 0) {
			const done = steps.filter((step) => step.checked).length;
			const progress = header.createDiv({ cls: 'checklist-timer-run-progress' });
			const track = progress.createDiv({ cls: 'checklist-timer-run-track' });
			track.createDiv({ cls: 'checklist-timer-run-fill' }).style.width = `${Math.round((done / steps.length) * 100)}%`;
			progress.createSpan({ cls: 'checklist-timer-run-count', text: `${done} of ${steps.length}` });
		}
	}

	// The running time in the run card, updated by the tick.
	private headerTimeEl: HTMLElement | null = null;

	private iconButton(parent: HTMLElement, icon: string, label: string, onClick: () => void): void {
		const button = parent.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': label } });
		setIcon(button, icon);
		button.addEventListener('click', onClick);
	}

	private async renderGroup(root: HTMLElement, group: SidebarGroup, child: Component): Promise<void> {
		const groupEl = root.createDiv({
			cls: 'checklist-timer-group',
			attr: { 'data-path': group.path },
		});
		if (group.hasRun) groupEl.addClass('has-run');
		const heading = groupEl.createDiv({ cls: 'checklist-timer-group-title' });
		if (group.hasRun) setIcon(heading.createSpan({ cls: 'checklist-timer-group-icon' }), 'timer');
		heading.createSpan({ cls: 'checklist-timer-group-name', text: group.title });
		const open = group.checklists.reduce(
			(count, checklist) => count + checklist.steps.filter((step) => !step.checked).length,
			0,
		);
		heading.createSpan({ cls: 'checklist-timer-group-count', text: String(open) });

		for (const checklist of group.checklists) {
			const listEl = groupEl.createDiv({ cls: 'checklist-timer-list' });
			if (checklist.timed) listEl.addClass('is-timed');
			for (const step of checklist.steps) {
				await this.renderStep(listEl, group.path, step, child);
			}
			if (checklist.steps.some((step) => step.checked)) {
				this.renderReset(listEl, group.path, checklist);
			}
		}
	}

	private renderReset(listEl: HTMLElement, path: string, checklist: SidebarChecklist): void {
		const run = this.host.sessionManager.getActiveRun();
		const running = run?.filePath === path && run.blockStartLine === checklist.startLine;
		const label = running ? 'Stop timer and reset checklist' : 'Reset checklist';
		const actions = listEl.createDiv({ cls: 'checklist-timer-list-actions' });
		this.iconButton(actions, 'rotate-ccw', label, () => void this.reset(path, checklist));
	}

	private async renderStep(
		listEl: HTMLElement,
		path: string,
		step: SidebarStep,
		child: Component,
	): Promise<void> {
		const row = listEl.createDiv({ cls: 'checklist-timer-step' });
		if (step.checked) row.addClass('is-checked');
		row.toggleClass('is-current', step.live);

		const box = row.createEl('input', { type: 'checkbox', cls: 'task-list-item-checkbox' });
		box.checked = step.checked;
		box.addEventListener('click', () => {
			// Show the tick at once; the redraw after Obsidian re-reads the note
			// confirms it (or undoes it, if the write was refused).
			row.toggleClass('is-checked', box.checked);
			void this.toggle(path, step);
		});

		const textEl = row.createDiv({ cls: 'checklist-timer-step-text' });
		await MarkdownRenderer.render(this.app, step.text, textEl, path, child);
		// A single line renders inside a <p>; unwrap it so the text lines up
		// with the checkbox.
		const paragraph = textEl.querySelector(':scope > p');
		if (paragraph && textEl.childElementCount === 1) {
			paragraph.replaceWith(...Array.from(paragraph.childNodes));
		}
		textEl.addEventListener('click', (evt) => this.onTextClick(evt, path, step.line));

		const time = row.createDiv({ cls: 'checklist-timer-step-time', text: step.time ?? '' });
		time.toggleClass('is-live', step.live);
		this.timeCells.set(stepKey(path, step.line), time);
		this.flashIfRecent(row, stepKey(path, step.line));
	}

	// Finds steps whose time was recorded since the last look.
	private noteRecorded(groups: SidebarGroup[]): void {
		if (!this.host.sessionManager.getActiveRun()) {
			this.knownRecorded = null;
			this.recordedAt.clear();
			return;
		}
		const now = new Set<string>();
		for (const group of groups) {
			for (const checklist of group.checklists) {
				for (const step of checklist.steps) {
					if (step.time !== null && !step.live) now.add(stepKey(group.path, step.line));
				}
			}
		}
		// The first look at a run (sidebar opened mid-run) flashes nothing.
		if (this.knownRecorded) {
			for (const key of now) {
				if (!this.knownRecorded.has(key)) this.recordedAt.set(key, Date.now());
			}
		}
		this.knownRecorded = now;
	}

	private flashIfRecent(row: HTMLElement, key: string): void {
		const at = this.recordedAt.get(key);
		if (at === undefined) return;
		const elapsed = Date.now() - at;
		if (elapsed >= FLASH_MS || row.hasClass('is-recorded')) return;
		// A negative delay picks the animation up where it was before a redraw.
		row.style.animationDelay = `-${elapsed}ms`;
		row.addClass('is-recorded');
		// The time pill's shorter animation bubbles up too; only the row's own
		// ends the flash.
		const end = (evt: AnimationEvent) => {
			if (evt.target !== row) return;
			row.removeClass('is-recorded');
			row.removeEventListener('animationend', end);
		};
		row.addEventListener('animationend', end);
	}

	private async toggle(path: string, step: SidebarStep): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		const done = await this.host.sessionManager.toggleStep(file, step.line, step.text);
		if (!done) {
			new Notice('Checklist timer: that step changed in the note; the sidebar is updated.');
			await this.refresh();
		}
	}

	private async reset(path: string, checklist: SidebarChecklist): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		const texts = checklist.steps.map((step) => step.text);
		const done = await this.host.sessionManager.resetChecklist(file, checklist.startLine, texts);
		if (!done) new Notice('Checklist timer: that checklist changed in the note; the sidebar is updated.');
		await this.refresh();
	}

	private onTextClick(evt: MouseEvent, path: string, line: number): void {
		const target = evt.target as HTMLElement;
		// External links open the browser on their own.
		if (target.closest('a.external-link')) return;
		evt.preventDefault();
		const internal = target.closest('a.internal-link');
		const href = internal?.getAttribute('data-href') ?? internal?.getAttribute('href');
		if (href) {
			void this.app.workspace.openLinkText(href, path, Keymap.isModEvent(evt));
			return;
		}
		void this.jumpTo(path, line, evt);
	}

	// Opens the note with the cursor on the step's line.
	private async jumpTo(path: string, line: number, evt: MouseEvent): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return;
		// Reuse a pane that already shows the note, unless a new one was asked for.
		const open = Keymap.isModEvent(evt)
			? undefined
			: this.app.workspace
					.getLeavesOfType('markdown')
					.find((leaf) => leaf.view instanceof MarkdownView && leaf.view.file?.path === path);
		const leaf = open ?? this.app.workspace.getLeaf(Keymap.isModEvent(evt));
		// The `line` ephemeral state scrolls to the line in Reading view as well
		// as in the editor.
		await leaf.openFile(file, { eState: { line } });
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		const view = leaf.view;
		if (view instanceof MarkdownView && view.getMode() === 'source') {
			view.editor.setCursor({ line, ch: 0 });
			view.editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
		} else if (view instanceof MarkdownView) {
			view.setEphemeralState({ line });
		}
	}

	private updateTimes(): void {
		const groups = this.model();
		this.noteRecorded(groups);
		for (const group of groups) {
			for (const checklist of group.checklists) {
				for (const step of checklist.steps) {
					const cell = this.timeCells.get(stepKey(group.path, step.line));
					if (!cell) continue;
					cell.setText(step.time ?? '');
					cell.toggleClass('is-live', step.live);
					cell.parentElement?.toggleClass('is-current', step.live);
					if (cell.parentElement) this.flashIfRecent(cell.parentElement, stepKey(group.path, step.line));
					if (step.live) this.headerTimeEl?.setText(step.time ?? '');
				}
			}
		}
		this.syncTicker();
	}

	// Ticks only while a run is going and not paused.
	private syncTicker(): void {
		const run = this.host.sessionManager.getActiveRun();
		if (run && run.pausedAt === null) {
			if (this.tickId === null) {
				this.tickId = window.setInterval(() => this.updateTimes(), TICK_MS);
			}
		} else {
			this.stopTicker();
		}
	}

	private stopTicker(): void {
		if (this.tickId === null) return;
		window.clearInterval(this.tickId);
		this.tickId = null;
	}
}
