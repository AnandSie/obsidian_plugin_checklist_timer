import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REPEAT_CLICK_MS, TickGuard } from './tick-guard';

const spot = { x: 40, y: 80 };

test('no click is a repeat before the first tick', () => {
	assert.equal(new TickGuard().isRepeat(spot, 0), false);
});

test('a second click at the same spot is a repeat while the tick is handled and just after', () => {
	const guard = new TickGuard();
	assert.equal(guard.beginTick(spot), true);
	assert.equal(guard.isRepeat({ x: 42, y: 79 }, 10_050), true);
	guard.endTick(10_100);
	assert.equal(guard.isRepeat(spot, 10_200), true);
	assert.equal(guard.isRepeat(spot, 10_100 + REPEAT_CLICK_MS), false);
});

test('a click elsewhere counts right away, such as pause or a step in the list', () => {
	const guard = new TickGuard();
	guard.beginTick(spot);
	assert.equal(guard.isRepeat({ x: 300, y: 80 }, 10_000), false);
	assert.equal(guard.isRepeat({ x: 40, y: 140 }, 10_000), false);
});

test('one tick at a time, also from the keyboard, which has no spot', () => {
	const guard = new TickGuard();
	assert.equal(guard.beginTick(null), true);
	assert.equal(guard.beginTick(null), false);
	assert.equal(guard.isRepeat(spot, 0), false);
	guard.endTick(100);
	assert.equal(guard.beginTick(null), true);
});
