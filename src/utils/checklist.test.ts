import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	findChecklists,
	parseChecklistBlocks,
	resolveStartIndex,
	toggleStep,
	uncheckBlock,
} from './checklist';

function findTimedBlocks(content: string, timedTag: string) {
	return findChecklists(content, '#checklist', timedTag)
		.filter(({ timed }) => timed)
		.map(({ block }) => block);
}

describe('parseChecklistBlocks', () => {
	it('groups contiguous top-level checkbox lines into a block', () => {
		const content = '# Heading\n\n- [ ] One\n- [x] Two\n- [ ] Three\n';
		const blocks = parseChecklistBlocks(content);

		assert.equal(blocks.length, 1);
		assert.equal(blocks[0]?.items.length, 3);
		assert.deepEqual(
			blocks[0]?.items.map((item) => item.checked),
			[false, true, false],
		);
		assert.deepEqual(
			blocks[0]?.items.map((item) => item.text),
			['One', 'Two', 'Three'],
		);
	});

	it('splits separate lists into separate blocks', () => {
		const content = '- [ ] A\n- [ ] B\n\ntext\n\n- [ ] C\n';
		const blocks = parseChecklistBlocks(content);

		assert.equal(blocks.length, 2);
		assert.equal(blocks[0]?.items.length, 2);
		assert.equal(blocks[1]?.items.length, 1);
	});

	it('ignores indented (nested) checkbox lines — out of scope for v1', () => {
		const content = '- [ ] Parent\n  - [ ] Child\n- [ ] Sibling\n';
		const blocks = parseChecklistBlocks(content);

		// The indented line breaks the contiguous top-level run, so "Parent"
		// and "Sibling" end up as two separate one-item blocks.
		assert.equal(blocks.length, 2);
		assert.equal(blocks[0]?.items[0]?.text, 'Parent');
		assert.equal(blocks[1]?.items[0]?.text, 'Sibling');
	});

	it('returns nothing for content with no checklists', () => {
		assert.deepEqual(parseChecklistBlocks('just some text\nno lists here\n'), []);
	});
});

describe('findChecklists: timed checklists', () => {
	it('picks up a block whose preceding line contains the tag', () => {
		const content = '#timed\n- [ ] Start\n- [ ] Next\n';
		const timed = findTimedBlocks(content, '#timed');

		assert.equal(timed.length, 1);
		assert.equal(timed[0]?.items.length, 2);
	});

	it('ignores a block with no tag line above it', () => {
		const content = '- [ ] Start\n- [ ] Next\n';
		assert.deepEqual(findTimedBlocks(content, '#timed'), []);
	});

	it('requires the tag directly above with no blank line gap (v1)', () => {
		const content = '#timed\n\n- [ ] Start\n- [ ] Next\n';
		assert.deepEqual(findTimedBlocks(content, '#timed'), []);
	});

	it('only opts in the block whose tag line matches, leaving others untimed', () => {
		const content = '#timed\n- [ ] A\n- [ ] B\n\n- [ ] C\n- [ ] D\n';
		const timed = findTimedBlocks(content, '#timed');

		assert.equal(timed.length, 1);
		assert.equal(timed[0]?.items[0]?.text, 'A');
	});

	it('respects a custom tag string', () => {
		const content = '#my-process\n- [ ] Start\n- [ ] Next\n';
		assert.equal(findTimedBlocks(content, '#my-process').length, 1);
		assert.equal(findTimedBlocks(content, '#timed').length, 0);
	});

	it('matches the tag case-insensitively, like Obsidian\'s own tag system', () => {
		const content = '#Timed\n- [ ] Start\n- [ ] Next\n';
		assert.equal(findTimedBlocks(content, '#timed').length, 1);
		assert.equal(findTimedBlocks(content, '#TIMED').length, 1);
	});
});

describe('resolveStartIndex', () => {
	it('falls back to the first item when no item has the start tag', () => {
		const content = '#timed\n- [ ] A\n- [ ] B\n- [ ] C\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);
		assert.equal(resolveStartIndex(block, '#start'), 0);
	});

	it('finds an explicitly tagged start item anywhere in the block', () => {
		const content = '#timed\n- [ ] Prep\n- [ ] #start Kickoff\n- [ ] Middle\n- [ ] End\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);
		assert.equal(resolveStartIndex(block, '#start'), 1);
	});

	it('uses the first matching item if the start tag appears more than once', () => {
		const content = '#timed\n- [ ] A\n- [ ] #start B\n- [ ] #start C\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);
		assert.equal(resolveStartIndex(block, '#start'), 1);
	});

	it('matches the start tag case-insensitively', () => {
		const content = '#timed\n- [ ] Prep\n- [ ] #Start Kickoff\n- [ ] Middle\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);
		assert.equal(resolveStartIndex(block, '#start'), 1);
	});
});

describe('uncheckBlock', () => {
	it('unchecks every item in the block, uppercase X included, leaving surrounding text untouched', () => {
		const content = '# Heading\n\n#timed\n- [x] One\n- [X] Two\n- [ ] Three\n\nafter\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);

		assert.equal(
			uncheckBlock(content, block),
			'# Heading\n\n#timed\n- [ ] One\n- [ ] Two\n- [ ] Three\n\nafter\n',
		);
	});

	it('preserves each item’s text exactly', () => {
		const content = '#timed\n- [x] Buy milk #groceries\n';
		const block = findTimedBlocks(content, '#timed')[0];
		assert.ok(block);

		assert.equal(uncheckBlock(content, block), '#timed\n- [ ] Buy milk #groceries\n');
	});
});

describe('findChecklists', () => {
	it('finds a list under the checklist tag as an untimed checklist', () => {
		const content = '#checklist\n- [ ] A\n- [ ] B\n';
		const found = findChecklists(content, '#checklist', '#timed');

		assert.equal(found.length, 1);
		assert.equal(found[0]?.timed, false);
		assert.deepEqual(found[0]?.block.items.map((item) => item.text), ['A', 'B']);
	});

	it('treats a list under the timed tag alone as a timed checklist', () => {
		const found = findChecklists('#timed\n- [ ] A\n', '#checklist', '#timed');

		assert.equal(found.length, 1);
		assert.equal(found[0]?.timed, true);
	});

	it('treats a list under both tags as a timed checklist', () => {
		const found = findChecklists('#checklist #timed\n- [ ] A\n', '#checklist', '#timed');

		assert.equal(found[0]?.timed, true);
	});

	it('ignores untagged lists and matches tags case-insensitively', () => {
		const content = '- [ ] Untagged\n\n#Checklist\n- [ ] Tagged\n';
		const found = findChecklists(content, '#checklist', '#timed');

		assert.deepEqual(found.map((c) => c.block.items[0]?.text), ['Tagged']);
	});
});

describe('toggleStep', () => {
	it('checks an unchecked step and leaves the rest of the note alone', () => {
		const content = '#checklist\n- [ ] A\n- [ ] B\n';

		assert.equal(toggleStep(content, 2, 'B'), '#checklist\n- [ ] A\n- [x] B\n');
	});

	it('unchecks a checked step', () => {
		assert.equal(toggleStep('- [x] A\n', 0, 'A'), '- [ ] A\n');
	});

	it('refuses when the line no longer holds that step (the note changed)', () => {
		assert.equal(toggleStep('- [ ] Other\n', 0, 'A'), null);
		assert.equal(toggleStep('plain text\n', 0, 'A'), null);
		assert.equal(toggleStep('- [ ] A\n', 5, 'A'), null);
	});
});
