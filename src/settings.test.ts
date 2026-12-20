import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { DEFAULT_SETTINGS } from './settings-schema';

// settings.ts imports the Obsidian runtime, which can't load under node:test,
// so this reads its source instead. The settings tab renders twice on purpose:
// getSettingDefinitions() for Obsidian 1.13.0+, display() as the fallback for
// older versions (see docs/release.md). A setting registered in only one of
// them is invisible on the other set of Obsidian versions.
const source = readFileSync(new URL('./settings.ts', import.meta.url), 'utf8');
const displayStart = source.indexOf('display(): void {');
const declarative = source.slice(source.indexOf('getSettingDefinitions('), displayStart);
const imperative = source.slice(displayStart);

describe('settings tab registers every setting in both renderers', () => {
	it('finds both renderers in settings.ts', () => {
		assert.ok(displayStart > 0 && declarative.length > 0, 'settings.ts layout changed; update this test');
	});

	for (const key of Object.keys(DEFAULT_SETTINGS)) {
		it(`${key} is in getSettingDefinitions()`, () => {
			assert.ok(declarative.includes(`key: '${key}'`), `add a { key: '${key}' } entry to getSettingDefinitions()`);
		});

		it(`${key} is in display()`, () => {
			assert.ok(
				imperative.includes(`this.plugin.settings.${key}`),
				`add a Setting for ${key} to display()`,
			);
		});
	}
});
