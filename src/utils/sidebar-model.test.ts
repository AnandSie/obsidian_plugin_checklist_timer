import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildSidebar, runTarget } from './sidebar-model';
import type { ActiveRun } from '../session-manager';

const OPTS = { checklistTag: '#checklist', timedTag: '#timed', targetTag: '#target', showCompleted: true };

describe('buildSidebar', () => {
	it('sorts checklists by note name, and leaves out notes without one', () => {
		const checklists = buildSidebar(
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
			checklists.map((c) => c.name),
			['Alpha', 'Beta'],
		);
		assert.equal(checklists[0]?.timed, true);
		assert.equal(checklists[1]?.timed, false);
		assert.deepEqual(checklists[0]?.steps, [
			{ line: 1, text: 'A1', checked: true, time: null, live: false },
			{ line: 2, text: 'A2', checked: false, time: null, live: false },
		]);
	});

	it('says why a target time does nothing', () => {
		const content = '#timed #target/15 A\n- [ ] A\n\n#checklist #target/15m B\n- [ ] B\n\n#timed #target/15m C\n- [ ] C\n';
		const checklists = buildSidebar([{ path: 'a.md', title: 'Alpha', content }], OPTS, null, 0);
		assert.deepEqual(
			checklists.map((c) => c.targetProblem),
			["Can't read #target/15, write it like #target/15m", '#target/15m only works together with #timed', null],
		);
		assert.deepEqual(
			checklists.map((c) => c.target),
			[null, null, '15m'],
		);
	});

	it('puts the checklist of the run in progress first and marks it', () => {
		const run: ActiveRun = {
			filePath: 'z.md',
			blockStartLine: 1,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: null,
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const checklists = buildSidebar(
			[
				{ path: 'a.md', title: 'Alpha', content: '#checklist\n- [ ] A\n' },
				{ path: 'z.md', title: 'Zulu', content: '#timed\n- [x] Start\n- [ ] Z\n' },
			],
			OPTS,
			run,
			0,
		);

		assert.deepEqual(
			checklists.map((c) => [c.name, c.hasRun]),
			[
				['Zulu', true],
				['Alpha', false],
			],
		);
	});

	it('moves only the checklist being timed to the top, and keeps the rest in note order', () => {
		const run: ActiveRun = {
			filePath: 'b.md',
			blockStartLine: 4,
			recorded: [],
			currentIndex: 1,
			currentStartTime: 0,
			pausedAt: null,
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const checklists = buildSidebar(
			[
				{
					path: 'b.md',
					title: 'B',
					content: '#timed Zed\n- [ ] 1\n\n#timed Mid\n- [x] 2\n- [ ] 3\n\n#timed Abc\n- [ ] 4\n',
				},
				{ path: 'a.md', title: 'A', content: '#timed\n- [ ] 5\n' },
			],
			OPTS,
			run,
			0,
		);

		assert.deepEqual(
			checklists.map((c) => [c.name, c.hasRun]),
			[
				['B - Mid', true],
				['A', false],
				['B - Zed', false],
				['B - Abc', false],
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
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const steps = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 75_000)[0]?.steps;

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
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const steps = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 60_000)[0]?.steps;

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
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const other = buildSidebar([{ path: 'w.md', title: 'W', content }], OPTS, run, 5_000)[1];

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
			startIndex: 0,
			target: null,
			activeSince: 0,
		};
		const steps = buildSidebar(
			[{ path: 'w.md', title: 'W', content: '#timed\n- [x] Start\n- [ ] Two\n' }],
			OPTS,
			run,
			3_725_000,
		)[0]?.steps;

		assert.equal(steps?.[1]?.time, '1:02:05');
	});

	describe('hiding completed checklists', () => {
		const HIDE = { ...OPTS, showCompleted: false };

		it('leaves out a checklist whose steps are all checked, and keeps the names of the others', () => {
			const checklists = buildSidebar(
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
				checklists.map((c) => [c.name, c.steps.map((s) => s.text)]),
				[['B - List 2', ['Half', 'Open']]],
			);
		});

		it('shows completed checklists when the setting is on', () => {
			const checklists = buildSidebar(
				[{ path: 'a.md', title: 'A', content: '#checklist\n- [x] Done\n' }],
				OPTS,
				null,
				0,
			);

			assert.equal(checklists.length, 1);
		});

		it('never hides the checklist holding the run in progress', () => {
			const run: ActiveRun = {
				filePath: 'w.md',
				blockStartLine: 1,
				recorded: [{ index: 1, durationMs: 1_000 }],
				currentIndex: null,
				currentStartTime: 0,
				pausedAt: null,
				startIndex: 0,
				target: null,
				activeSince: 0,
			};
			const checklists = buildSidebar(
				[{ path: 'w.md', title: 'W', content: '#timed\n- [x] Start\n- [x] Last\n' }],
				HIDE,
				run,
				0,
			);

			assert.equal(checklists.length, 1);
		});
	});
});

describe('runTarget', () => {
	const MIN = 60_000;
	// Two steps before the start step, then four timed ones.
	const run: ActiveRun = {
		filePath: 'a.md',
		blockStartLine: 1,
		recorded: [],
		currentIndex: 3,
		currentStartTime: 0,
		pausedAt: null,
		startIndex: 2,
		target: { ms: 20 * MIN, label: '20m' },
		activeSince: 5 * MIN,
	};
	const steps = (timedDone: number) => Array.from({ length: 7 }, (_, i) => ({ checked: i <= 2 + timedDone }));
	const at = (activeMs: number, timedDone = 0, overrides: Partial<ActiveRun> = {}) =>
		runTarget({ ...run, ...overrides }, steps(timedDone), 5 * MIN + activeMs);

	it('is null without a target', () => assert.equal(at(MIN, 0, { target: null }), null));

	it('counts down', () => {
		assert.deepEqual(at(0), { countdown: '20:00 left', left: 1, pace: 'on-pace' });
		assert.deepEqual(at(15 * MIN, 3), { countdown: '05:00 left', left: 0.25, pace: 'on-pace' });
	});

	it('is behind once the current step should have been finished', () => {
		// Four timed steps in 20 minutes: 5 minutes each.
		assert.equal(at(5 * MIN)?.pace, 'on-pace');
		assert.equal(at(5 * MIN + 1_000)?.pace, 'behind');
		assert.equal(at(5 * MIN + 1_000, 1)?.pace, 'on-pace');
	});

	it('is over only past the target', () => {
		assert.deepEqual(at(20 * MIN, 3), { countdown: '00:00 left', left: 0, pace: 'on-pace' });
		assert.deepEqual(at(22 * MIN + 10_000, 3), { countdown: '02:10 over', left: 0, pace: 'over' });
	});

	it('stands still while paused', () => {
		assert.equal(at(18 * MIN, 1, { pausedAt: 9 * MIN })?.countdown, '16:00 left');
	});

	it('still counts down when the checklist is not found', () => {
		assert.deepEqual(runTarget(run, [], 15 * MIN), { countdown: '10:00 left', left: 0.5, pace: 'on-pace' });
	});
});
