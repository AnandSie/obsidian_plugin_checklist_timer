import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const css = read('../styles.css').replace(/\/\*[\s\S]*?\*\//g, ''); // without comments

describe('styles.css', () => {
	// An undefined variable voids the whole declaration without any warning.
	it('uses only variables that Obsidian or styles.css itself defines', () => {
		const defined = new Set([
			...read('./mocks/obsidian-css-variables.txt').split('\n'),
			...[...css.matchAll(/[{;\s](--[\w-]+)\s*:/g)].map((match) => match[1]),
		]);
		const used = new Set([...css.matchAll(/var\(\s*(--[\w-]+)/gi)].map((match) => match[1]));

		assert.ok(used.size > 0, 'styles.css uses variables');
		assert.deepEqual(
			[...used].filter((name) => !defined.has(name)),
			[],
			'undefined variables; `npm run css-variables` adds those of a newer Obsidian, but older versions lack them',
		);
	});
});

// The card is pinned while the checklists scroll under it, so nothing may show
// through it or above it.
describe('styles.css — run card', () => {
	// The declarations of the rule with exactly this selector.
	function declarations(selector: string): string {
		const start = css.indexOf(`\n${selector} {`);
		assert.notEqual(start, -1, `styles.css has a rule for ${selector}`);
		return css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
	}

	it('has a solid background, apart from its tint', () => {
		assert.match(
			declarations('.checklist-timer-sidebar-header'),
			/background-color: var\(--background-primary\);/,
		);
	});

	it('clips the checklists above it: the space there is a border, not padding', () => {
		const view = declarations('.workspace-leaf-content .view-content.checklist-timer-sidebar');
		assert.match(view, /\tpadding: 0 /);
		assert.match(view, /\tborder-top: \S+ solid transparent;/);
	});
});
