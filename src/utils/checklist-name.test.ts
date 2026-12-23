import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checklistName, parseListName, resolveListNames } from './checklist-name';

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
	];
	for (const [line, expected] of cases) {
		it(`reads ${JSON.stringify(line)} as ${JSON.stringify(expected)}`, () => {
			assert.equal(parseListName(line), expected);
		});
	}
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
