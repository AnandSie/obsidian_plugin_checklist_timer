import './mocks/obsidian-dom';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceLeaf } from 'obsidian';
import type { ChecklistSidebarHost, ChecklistSidebarView as View } from './checklist-sidebar';
import type { ActiveRun } from './session-manager';
import { DEFAULT_SETTINGS } from './settings-schema';
import { queryResults } from './mocks/obsidian-stub';

const { ChecklistSidebarView } = await import('./checklist-sidebar');
const { TFile } = await import('obsidian');

const CARD_STEP = '.checklist-timer-run-step';
const CARD_BOX = '.checklist-timer-run-body input';
const LIST_STEP = '.checklist-timer-step.is-current .checklist-timer-step-text';

describe('ChecklistSidebarView — run card', () => {
	let view: View;
	let run: ActiveRun | null;
	let content: string;
	// Where a click went: a link's target, or the line jumped to.
	let opened: (string | number)[];
	// Ticks passed on, as `check 2` or `toggle 1` (the step's line).
	let ticks: string[];
	// What handling a tick from the card does to the run.
	let onCheck: () => void;

	beforeEach(async () => {
		queryResults.clear();
		queryResults.set('open', '3');
		content = '#timed\n- [x] Start\n- [ ] Do `= open` of [[Inbox]]\n- [ ] Wrap up\n- [ ] Wrap up\n';
		run = {
			filePath: 'Week.md',
			blockStartLine: 1,
			recorded: [{ index: 0, durationMs: 1_000 }],
			currentIndex: 1,
			currentStartTime: Date.now(),
			pausedAt: null,
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		opened = [];
		ticks = [];
		onCheck = () => {};
		const file = Object.assign(new TFile(), { path: 'Week.md', basename: 'Week' });
		const app = {
			vault: {
				on() {},
				getMarkdownFiles: () => [file],
				cachedRead: async () => content,
				getAbstractFileByPath: () => file,
			},
			metadataCache: { on() {}, getFileCache: () => ({ tags: [{ tag: '#timed' }] }) },
			workspace: {
				on() {},
				getLeavesOfType: () => [],
				setActiveLeaf() {},
				openLinkText: (target: string) => opened.push(target),
				getLeaf: () => ({
					openFile: async (_file: unknown, state: { eState: { line: number } }) =>
						opened.push(state.eState.line),
				}),
			},
		};
		const host = {
			settings: DEFAULT_SETTINGS,
			sessionManager: {
				getActiveRun: () => run,
				checkStep: async (_file: unknown, line: number) => {
					ticks.push(`check ${line}`);
					onCheck();
					return true;
				},
				toggleStep: async (_file: unknown, line: number) => {
					ticks.push(`toggle ${line}`);
					return true;
				},
			},
			isCollapsed: () => false,
			setCollapsed() {},
		};
		view = new ChecklistSidebarView(
			{ app } as unknown as WorkspaceLeaf,
			host as unknown as ChecklistSidebarHost,
		);
		await view.onOpen();
		await drawn();
	});

	// Stops the view's one-second tick, which would keep the test process alive.
	afterEach(() => view.onClose());

	// The card's step is drawn without anything waiting for it.
	const drawn = () => new Promise((resolve) => setTimeout(resolve, 0));

	// Compare elements with `===` in assert.ok, never with assert.equal: when that
	// fails it prints the whole DOM and runs out of memory.
	function find(selector: string): HTMLElement {
		const el = view.contentEl.querySelector<HTMLElement>(selector);
		assert.ok(el, `${selector} is not drawn`);
		return el;
	}

	it('renders the current step like the list does', () => {
		assert.equal(find(CARD_STEP).textContent, 'Do 3 of Inbox');
		assert.equal(find(LIST_STEP).textContent, 'Do 3 of Inbox');
	});

	it('shows a changed query result when the list does', async () => {
		queryResults.set('open', '4');
		await view.refresh();
		await drawn();

		assert.equal(find(LIST_STEP).textContent, 'Do 4 of Inbox');
		assert.equal(find(CARD_STEP).textContent, 'Do 4 of Inbox');
	});

	it('keeps the drawn step on a pause, so its query does not run again', async () => {
		const before = find(CARD_STEP);
		assert.ok(run);
		run = { ...run, pausedAt: Date.now() };
		view.onRunChanged();
		await drawn();

		assert.ok(find('.checklist-timer-sidebar-header').classList.contains('is-paused'));
		assert.ok(find(CARD_STEP) === before, 'the step was drawn again');
	});

	it('opens a link, and jumps to the step from any other text', async () => {
		find(`${CARD_STEP} a`).click();
		find(CARD_STEP).click();
		await drawn();

		assert.deepEqual(opened, ['Inbox', 2]);
	});

	it('follows the run to the next step, also when it has the same text', async () => {
		assert.ok(run);
		for (const [currentIndex, line] of [[2, 3], [3, 4]] as const) {
			run = { ...run, currentIndex };
			view.onRunChanged();
			await drawn();
			assert.equal(find(CARD_STEP).textContent, 'Wrap up');
			find(CARD_STEP).click();
			await drawn();
			assert.equal(opened.at(-1), line);
		}
	});

	const clickAt = (el: HTMLElement, x: number, y: number) =>
		el.dispatchEvent(
			new window.MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y }),
		);

	it('checks off the current step, and ignores a second click on the next one', async () => {
		onCheck = () => {
			if (run) run = { ...run, currentIndex: 2 };
			view.onRunChanged();
		};
		clickAt(find(CARD_BOX), 40, 80);
		await drawn();
		clickAt(find(CARD_BOX), 40, 80);
		await drawn();

		assert.deepEqual(ticks, ['check 2']);
	});

	it('ignores the second click when the run ended and the list took the card’s place', async () => {
		onCheck = () => {
			run = null;
			view.onRunChanged();
		};
		clickAt(find(CARD_BOX), 40, 80);
		await drawn();
		clickAt(find('.checklist-timer-step input'), 41, 80);
		clickAt(find('.checklist-timer-step input'), 40, 140);

		assert.deepEqual(ticks, ['check 2', 'toggle 1'], 'only the click elsewhere counts');
	});

	it('clears the checkbox again when the tick changed nothing', async () => {
		const box = find(CARD_BOX) as HTMLInputElement;
		clickAt(box, 40, 80);
		await drawn();

		assert.equal(box.checked, false);
	});

	it('has no checkbox when the current step is not found', async () => {
		content = `Added above\n${content}`;
		await view.refresh();
		await drawn();

		assert.ok(view.contentEl.querySelector(CARD_BOX) === null);
	});

	it('shows under the title that a target time can’t be read', async () => {
		assert.ok(!view.contentEl.querySelector('.checklist-timer-target-problem'));
		content = content.replace('#timed', '#timed #target/15');
		await view.refresh();
		assert.match(find('.checklist-timer-target-problem').textContent ?? '', /Can't read #target\/15/);
	});

	it('counts down to the target time instead of showing the step’s time', async () => {
		assert.ok(run);
		assert.ok(find('.checklist-timer-run-time') && !view.contentEl.querySelector('.checklist-timer-run-target'));
		run = { ...run, target: { ms: 60_000, label: '1m' }, activeSince: 0, pausedAt: 15_000 };
		view.onRunChanged();

		assert.ok(!view.contentEl.querySelector('.checklist-timer-run-time'));
		assert.equal(find('.checklist-timer-run-target .checklist-timer-run-count').textContent, '1 of 4');
		assert.equal(find('.checklist-timer-run-countdown').textContent, '00:45 left');
		assert.equal(find('.checklist-timer-run-target .checklist-timer-run-fill').style.width, '75%');

		run = { ...run, pausedAt: 70_000 };
		view.onRunChanged();
		assert.equal(find('.checklist-timer-run-countdown').textContent, '00:10 over');
		assert.ok(find('.checklist-timer-run-target').classList.contains('is-over'));
	});

	it('shows a target time next to the title', async () => {
		assert.ok(!view.contentEl.querySelector('.checklist-timer-checklist-target'));
		content = content.replace('#timed', '#timed #target/15m');
		await view.refresh();
		assert.equal(find('.checklist-timer-checklist-target').textContent, '15m');
		assert.equal(find('.checklist-timer-checklist-target').getAttribute('aria-label'), 'Target time: 15m');
	});

	it('is hidden once the run ends', async () => {
		run = null;
		await view.refresh();

		assert.equal(find('.checklist-timer-sidebar-header').hidden, true);
		assert.ok(view.contentEl.querySelector(CARD_STEP) === null, 'the step is still drawn');
	});
});
