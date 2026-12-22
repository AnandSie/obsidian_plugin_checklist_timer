import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSidebar } from './sidebar-model';
import type { ActiveRun } from '../session-manager';

const OPTS = { checklistTag: '#checklist', timedTag: '#timed', showCompleted: true };

describe('buildSidebar', () => {
	it('groups checklists by note, sorted by title, and leaves out notes without one', () => {
		const groups = buildSidebar(
			[
				{ path: 'b.md', title: 'Beta', content: '#checklist\n- [ ] B1\n' },
				{ path: 'none.md', title: 'Aaa', content: '- [ ] untagged\n' },
				{ path: 'a.md', title: 'Alpha', content: '#timed\n- [x] A1\n- [ ] A2\n' },
			],
			OPTS,
			null,
			0,
		);

		assert.deepEqual(
			groups.map((g) => g.title),
			['Alpha', 'Beta'],
		);
		assert.equal(groups[0]?.checklists[0]?.timed, true);
		assert.equal(groups[1]?.checklists[0]?.timed, false);
		assert.deepEqual(groups[0]?.checklists[0]?.steps, [
			{ line: 1, text: 'A1', checked: true, time: null, live: false },
			{ line: 2, text: 'A2', checked: false, time: null, live: false },
		]);
	});

	it('puts the note of the run in progress first and marks it', () => {
		const run: ActiveRun = {
			filePath: 'z.md',
			blockStartLine: 1,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: null,
		};
		const groups = buildSidebar(
			[
				{ path: 'a.md', title: 'Alpha', content: '#checklist\n- [ ] A\n' },
				{ path: 'z.md', title: 'Zulu', content: '#timed\n- [x] Start\n- [ ] Z\n' },
			],
			OPTS,
			run,
			0,
		);

		assert.deepEqual(
			groups.map((g) => [g.title, g.hasRun]),
			[
				['Zulu', true],
				['Alpha', false],
			],
		);
	});

	it('shows recorded times, a live time for the current step, and nothing for later steps', () => {
		const content = '#timed\n- [x] Start\n- [x] Two\n- [ ] Three\n- [ ] Four\n';
		const run: ActiveRun = {
			filePath: 'w.md',
			blockStartLine: 1,
			recorded: [{ index: 1, durationMs: 65_000 }],
			currentIndex: 2,
			currentStartTime: 65_000,
			pausedAt: null,
		};
		const steps = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 75_000)[0]?.checklists[0]
			?.steps;

		assert.deepEqual(
			steps?.map((s) => [s.text, s.time, s.live]),
			[
				['Start', null, false],
				['Two', '01:05', false],
				['Three', '00:10', true],
				['Four', null, false],
			],
		);
	});

	it('freezes the live time while paused', () => {
		const content = '#timed\n- [x] Start\n- [ ] Two\n';
		const run: ActiveRun = {
			filePath: 'w.md',
			blockStartLine: 1,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: 3_000,
		};
		const steps = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 60_000)[0]?.checklists[0]
			?.steps;

		assert.equal(steps?.[1]?.time, '00:03');
	});

	it('shows no times on another checklist in the same note', () => {
		const content = '#timed\n- [x] Start\n- [ ] Two\n\n#timed\n- [ ] Other\n';
		const run: ActiveRun = {
			filePath: 'w.md',
			blockStartLine: 1,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: null,
		};
		const other = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 5_000)[0]?.checklists[1];

		assert.deepEqual(
			other?.steps.map((s) => s.time),
			[null],
		);
	});

	it('shows hours once a step passes an hour', () => {
		const run: ActiveRun = {
			filePath: 'w.md',
			blockStartLine: 1,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: null,
		};
		const steps = buildSidebar(
			[{ path: 'w.md', title: 'W', content: '#timed\n- [x] Start\n- [ ] Two\n' }],
			OPTS,
			run,
			3_725_000,
		)[0]?.checklists[0]?.steps;

		assert.equal(steps?.[1]?.time, '1:02:05');
	});

	describe('hiding completed checklists', () => {
		const HIDE = { ...OPTS, showCompleted: false };

		it('leaves out a checklist whose steps are all checked, and a note left with none', () => {
			const groups = buildSidebar(
				[
					{ path: 'a.md', title: 'A', content: '#checklist\n- [x] Done\n- [x] Done too\n' },
					{
						path: 'b.md',
						title: 'B',
						content: '#checklist\n- [x] Done\n\n#checklist\n- [x] Half\n- [ ] Open\n',
					},
				],
				HIDE,
				null,
				0,
			);

			assert.deepEqual(
				groups.map((g) => [g.title, g.checklists.map((c) => c.steps.map((s) => s.text))]),
				[['B', [['Half', 'Open']]]],
			);
		});

		it('shows completed checklists when the setting is on', () => {
			const groups = buildSidebar(
				[{ path: 'a.md', title: 'A', content: '#checklist\n- [x] Done\n' }],
				OPTS,
				null,
				0,
			);

			assert.equal(groups.length, 1);
		});

		it('never hides the checklist holding the run in progress', () => {
			const run: ActiveRun = {
				filePath: 'w.md',
				blockStartLine: 1,
				recorded: [{ index: 1, durationMs: 1_000 }],
				currentIndex: null,
				currentStartTime: 0,
				pausedAt: null,
			};
			const groups = buildSidebar(
				[{ path: 'w.md', title: 'W', content: '#timed\n- [x] Start\n- [x] Last\n' }],
				HIDE,
				run,
				0,
			);

			assert.equal(groups.length, 1);
		});
	});
});
