import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isCollapsed, removePath, renamePath, setCollapsed } from './collapsed-checklists';

describe('collapsed checklists', () => {
	it('starts open, collapses one checklist of a note, and opens it again', () => {
		assert.equal(isCollapsed({}, 'a.md', ''), false);

		const collapsed = setCollapsed({}, 'a.md', 'Morning', true);
		assert.equal(isCollapsed(collapsed, 'a.md', 'Morning'), true);
		assert.equal(isCollapsed(collapsed, 'a.md', 'Evening'), false);
		assert.equal(isCollapsed(collapsed, 'b.md', 'Morning'), false);

		assert.deepEqual(setCollapsed(collapsed, 'a.md', 'Morning', false), {});
	});

	it('does not store the same checklist twice', () => {
		const once = setCollapsed({}, 'a.md', '', true);
		assert.deepEqual(setCollapsed(once, 'a.md', '', true), { 'a.md': [''] });
	});

	it('follows a renamed note and a renamed folder', () => {
		const collapsed = { 'plans/week.md': [''], 'plans-old/week.md': ['X'] };
		assert.deepEqual(renamePath(collapsed, 'plans/week.md', 'week.md'), { 'week.md': [''], 'plans-old/week.md': ['X'] });
		assert.deepEqual(renamePath(collapsed, 'plans', 'new'), { 'new/week.md': [''], 'plans-old/week.md': ['X'] });
	});

	it('forgets a deleted note and a deleted folder', () => {
		const collapsed = { 'plans/week.md': [''], 'day.md': ['X'] };
		assert.deepEqual(removePath(collapsed, 'day.md'), { 'plans/week.md': [''] });
		assert.deepEqual(removePath(collapsed, 'plans'), { 'day.md': ['X'] });
	});

	it('returns the same object when nothing changed', () => {
		const collapsed = { 'a.md': [''] };
		assert.equal(renamePath(collapsed, 'b.md', 'c.md'), collapsed);
		assert.equal(removePath(collapsed, 'b.md'), collapsed);
	});
});
