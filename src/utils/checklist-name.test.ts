import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checklistName, fileListNames, parseListName, resolveListNames } from './checklist-name';

describe('parseListName', () => {
	const cases: [string, string][] = [
		['#Timed', ''],
		['#Timed Morning routine', 'Morning routine'],
		['Morning routine #Timed', 'Morning routine'],
		['#checklist #Timed Morning', 'Morning'],
		['#timed/week Planning', 'Planning'],
		['## Planning #checklist', 'Planning'],
		['> #checklist Quoted', 'Quoted'],
		['#Timed **Morning** _routine_', 'Morning routine'],
		['#Timed snake_case_name', 'snake_case_name'],
		['#Timed [[Week Plan#Review|the review]] and [docs](https://example.com/#top)', 'the review and docs'],
		['#Timed [[Week Plan#Review]]', 'Week Plan'],
		['%% #Timed Hidden %%', 'Hidden'],
		['%%#Timed%%', ''],
		['#Timed Sprint #1', 'Sprint #1'],
		['#Timed Ochtend één - thuis', 'Ochtend één - thuis'],
		['#Timed: Morning', 'Morning'],
		['#Timed - Morning', 'Morning'],
		['Morning - #Timed', 'Morning'],
		['Morning (#Timed)', 'Morning'],
		['**#Timed**', ''],
		['==#Timed==', ''],
		['<!-- #Timed -->', ''],
		['#Timed, #weekly', ''],
		['#Timed ***Morning***', 'Morning'],
		['#Timed **==Morning==**', 'Morning'],
		['#Timed 2 * 3 * 4', '2 * 3 * 4'],
		['#Timed Morning ^abc12', 'Morning'],
		['## #Timed Plan ##', 'Plan'],
		['1. #Timed Morning', 'Morning'],
		['> [!todo] #Timed Plan', 'Plan'],
		['#Timed 🌅', '🌅'],
		['#Timed **Morning** **routine**', 'Morning routine'],
		['**Morning** #Timed **routine**', 'Morning routine'],
		['==Week== #Timed ==Plan==', 'Week Plan'],
		['*#Timed* Morning', 'Morning'],
		['**#Timed #weekly** Morning', 'Morning'],
		['%%#Timed%%Morning', 'Morning'],
		['## 1. Planning #checklist', '1. Planning'],
		['#Timed Grade A-', 'Grade A-'],
		['#Timed -5 degrees', '-5 degrees'],
		['#Timed Foo()', 'Foo()'],
		['#Timed snake__case__x', 'snake__case__x'],
		['#Timed →', '→'],
		['**Morning #Timed**', 'Morning'],
		['**#Timed Morning**', 'Morning'],
		['_Morning #Timed_', 'Morning'],
		['==#Timed Morning==', 'Morning'],
		['(#Timed, #weekly) Morning', 'Morning'],
		['[#Timed] Morning', 'Morning'],
	];
	for (const [line, expected] of cases) {
		it(`reads ${JSON.stringify(line)} as ${JSON.stringify(expected)}`, () => {
			assert.equal(parseListName(line), expected);
		});
	}
});

it('parseListName stays fast on a line full of brackets', () => {
	const start = Date.now();
	parseListName(`#Timed ${'[['.repeat(5_000)}`);
	assert.ok(Date.now() - start < 500);
});

describe('resolveListNames', () => {
	it('leaves a single unnamed checklist without a list name', () => {
		assert.deepEqual(resolveListNames(['#Timed']), ['']);
	});

	it('calls unnamed checklists by their position when the note has several', () => {
		assert.deepEqual(resolveListNames(['#Timed Morning', '#Timed', '#checklist']), ['Morning', 'List 2', 'List 3']);
	});

	it('keeps names unique within the note', () => {
		assert.deepEqual(resolveListNames(['#Timed Morning', '#Timed Morning', '#Timed List 3', '#Timed']), [
			'Morning',
			'Morning 2',
			'List 3',
			'List 4',
		]);
	});
});

describe('checklistName', () => {
	it('is the note name, plus the list name if there is one', () => {
		assert.equal(checklistName('Week Plan', ''), 'Week Plan');
		assert.equal(checklistName('Week Plan', 'Morning routine'), 'Week Plan - Morning routine');
	});
});

describe('fileListNames', () => {
	it('replaces characters a filename cannot hold, and a leading dot', () => {
		assert.deepEqual(fileListNames(['Plan/review: 9:00? [draft]', '.NET upgrade', '. .hidden']), [
			'Plan-review- 9-00- -draft-',
			'NET upgrade',
			'hidden',
		]);
	});

	it('shortens a list name that is a whole sentence', () => {
		const [name] = fileListNames(['🌅'.repeat(300)]);
		assert.equal(Array.from(name ?? '').length, 50);
	});

	it('keeps names apart that become the same', () => {
		const start = 'Go through these steps every morning before opening the mail';
		const [home, work] = fileListNames([`${start} at home`, `${start} at work`]);
		assert.notEqual(home, work);
		assert.deepEqual(fileListNames(['A/B', 'A:B', 'a-b']), ['A-B', 'A-B 2', 'a-b 3']);
	});

	it('leaves an unnamed checklist unnamed', () => {
		assert.deepEqual(fileListNames(['']), ['']);
	});
});
