import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STEP_CHANGE_PAUSE_MS, TickGuard } from './tick-guard';

test('the second click of a double-click never reaches the next step', () => {
	const guard = new TickGuard();
	guard.showsStep('note.md:1', 0);
	assert.equal(guard.beginTick(10_000), true);
	// Still writing the first tick.
	assert.equal(guard.beginTick(10_050), false);
	guard.showsStep('note.md:2', 10_100);
	guard.endTick();
	// Written, and the card just moved on.
	assert.equal(guard.beginTick(10_150), false);
	assert.equal(guard.beginTick(10_100 + STEP_CHANGE_PAUSE_MS), true);
});

test('redrawing the same step does not start the pause again', () => {
	const guard = new TickGuard();
	guard.showsStep('note.md:1', 0);
	guard.showsStep('note.md:1', 9_900);
	assert.equal(guard.beginTick(10_000), true);
});

test('a refused tick can be tried again', () => {
	const guard = new TickGuard();
	guard.showsStep('note.md:1', 0);
	assert.equal(guard.beginTick(10_000), true);
	guard.endTick();
	assert.equal(guard.beginTick(10_100), true);
});
