import './test-support/obsidian-dom';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { WorkspaceLeaf } from 'obsidian';
import type { ChecklistSidebarHost, ChecklistSidebarView as View } from './checklist-sidebar';
import type { ActiveRun } from './session-manager';
import { DEFAULT_SETTINGS } from './settings-schema';
import { queryResults } from './test-support/obsidian-stub';

const { ChecklistSidebarView } = await import('./checklist-sidebar');
const { TFile } = await import('obsidian');

const CARD_STEP = '.checklist-timer-run-step';
const LIST_STEP = '.checklist-timer-step.is-current .checklist-timer-step-text';

describe('ChecklistSidebarView — run card', () => {
	let view: View;
	let run: ActiveRun | null;
	let content: string;
	// Where a click went: a link's target, or the line jumped to.
	let opened: (string | number)[];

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
		};
		opened = [];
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
			sessionManager: { getActiveRun: () => run },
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

	it('is hidden once the run ends', async () => {
		run = null;
		await view.refresh();

		assert.equal(find('.checklist-timer-sidebar-header').hidden, true);
		assert.ok(view.contentEl.querySelector(CARD_STEP) === null, 'the step is still drawn');
	});
});
