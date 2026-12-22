import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { shouldShowNotice } from './notices';

describe('shouldShowNotice', () => {
	it('always shows notices that are not routine (finish, warnings)', () => {
		for (const setting of ['sidebar-hidden', 'always', 'never'] as const) {
			assert.equal(shouldShowNotice(false, setting, true), true);
		}
	});

	it('shows routine notices only while the sidebar is not on screen, by default', () => {
		assert.equal(shouldShowNotice(true, 'sidebar-hidden', false), true);
		assert.equal(shouldShowNotice(true, 'sidebar-hidden', true), false);
	});

	it('follows Always and Never regardless of the sidebar', () => {
		assert.equal(shouldShowNotice(true, 'always', true), true);
		assert.equal(shouldShowNotice(true, 'never', false), false);
	});
});
