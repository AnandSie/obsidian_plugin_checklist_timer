import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResult, parseTarget, targetMet, targetProblem } from './target-time';

const MIN = 60_000;

describe('parseTarget', () => {
	const readable: [string, number, string][] = [
		['#Timed #target/15m Daily startup', 15 * MIN, '15m'],
		['#Target/15M #timed', 15 * MIN, '15m'],
		['#Timed Plan #target/1h', 60 * MIN, '1h'],
		['#Timed #target/1h30m', 90 * MIN, '1h30m'],
		['#Timed #target/90m', 90 * MIN, '90m'],
		['#Timed/week #target/15m', 15 * MIN, '15m'],
	];
	for (const [line, ms, label] of readable) {
		it(`reads ${line}`, () => assert.deepEqual(parseTarget(line, '#target').time, { ms, label }));
	}

	for (const tag of ['#target', '#target/', '#target/15', '#target/soon', '#target/0m', '#target/1h30', '#target/15min', '#target/30m1h']) {
		it(`doesn't guess at ${tag}`, () => {
			const { written, time } = parseTarget(`#Timed ${tag} Daily`, '#target');
			assert.equal(time, null);
			assert.equal(written, tag);
		});
	}

	it('finds no target in other tags or plain text', () => {
		for (const line of ['#Timed', '#Timed #targets/15m', '#Timed target/15m', '#Timed #my/target/15m']) {
			assert.deepEqual(parseTarget(line, '#target'), { written: '', time: null }, line);
		}
	});

	it('follows the tag from the settings', () => {
		assert.equal(parseTarget('#Timed #goal/5m', '#Goal').time?.label, '5m');
		assert.equal(parseTarget('#Timed #target/5m', '#Goal').written, '');
	});

	it('takes the tag from the settings with or without its # and a slash at the end', () => {
		for (const tag of ['goal', '#goal/', 'Goal/']) {
			assert.equal(parseTarget('#Timed #goal/5m', tag).time?.label, '5m', tag);
			assert.equal(
				targetProblem('#Timed #goal/5', true, { targetTag: tag, timedTag: '#Timed' }),
				`Can't read #goal/5, write it like ${tag === 'Goal/' ? '#Goal' : '#goal'}/15m`,
			);
		}
	});
});

describe('targetProblem', () => {
	const tags = { targetTag: '#target', timedTag: '#Timed' };

	it('says nothing without a target, or with one that works', () => {
		assert.equal(targetProblem('#Timed Daily', true, tags), null);
		assert.equal(targetProblem('#Timed #target/15m', true, tags), null);
	});

	it('explains a time it cannot read, and a target on an untimed checklist', () => {
		assert.equal(targetProblem('#Timed #target/15', true, tags), "Can't read #target/15, write it like #target/15m");
		assert.equal(targetProblem('#checklist #target/15m', false, tags), '#target/15m only works together with #Timed');
	});
});

describe('targetMet and describeResult', () => {
	const target = { ms: 15 * MIN, label: '15m' };
	const cases: [string, number, boolean, boolean | null, string][] = [
		['completed in less', 13 * MIN, true, true, 'target met'],
		['completed in exactly the target', 15 * MIN, true, true, 'target met'],
		['completed in what the note shows as the target', 15 * MIN + 400, true, true, 'target met'],
		['completed a second later', 15 * MIN + 1_000, true, false, '00:01 over target'],
		['completed well over', 17 * MIN + 10_000, true, false, '02:10 over target'],
		['stopped before the target', 6 * MIN, false, null, ''],
		['stopped past the target', 20 * MIN, false, false, 'target missed'],
	];
	for (const [name, ms, completed, met, text] of cases) {
		it(name, () => {
			assert.equal(targetMet(ms, target, completed), met);
			assert.equal(describeResult(ms, target, completed), text);
		});
	}

	it('has no result without a target', () => {
		assert.equal(targetMet(MIN, null, true), null);
		assert.equal(describeResult(MIN, null, true), '');
	});
});
