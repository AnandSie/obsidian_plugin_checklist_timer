import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { judgeReview } from './judge-review.mjs';

const RELEASE = 'a'.repeat(40);
const link = (file, line, commit = RELEASE) => `https://github.com/o/r/blob/${commit}/${file}#L${line}`;
const deprecated = (...links) => ({ text: 'x is deprecated', count: links.length, links });
const accepted = [
	{ text: 'x is deprecated', files: ['src/main.ts'], reason: '' },
	{ text: 'No malware scan', files: [], reason: '' },
];

function review({ status = 'Passed', other = [deprecated(link('src/main.ts', 76))], total, extra = [] } = {}) {
	const count = [...other, ...extra.flatMap((s) => s.items)].reduce((sum, item) => sum + item.count, 0);
	return {
		status,
		summary: `${total ?? count} issues found by automated scans of the latest release.`,
		sections: [
			{ name: 'Passed', items: [{ text: 'No obfuscation detected.', count: 1, links: [] }] },
			{ name: 'Disclosures', items: [{ text: 'No malware scan', count: 1, links: [] }] },
			{ name: 'Other', items: other },
			...extra,
		],
	};
}
const judge = (options) => judgeReview(review(options), RELEASE, accepted);

describe('judgeReview', () => {
	it('is ok when every finding is accepted, whatever its line', () => {
		assert.equal(judge().outcome, 'ok');
		assert.equal(judge({ other: [deprecated(link('src/main.ts', 900))] }).outcome, 'ok');
	});

	it('alerts about an accepted finding in another file, naming only that file', () => {
		const other = [deprecated(link('src/main.ts', 76), link('src/settings.ts', 5))];
		const result = judge({ other });
		assert.equal(result.outcome, 'alert');
		assert.deepEqual(result.newFindings, [
			{ section: 'Other', text: 'x is deprecated', links: [link('src/settings.ts', 5)] },
		]);
	});

	it('alerts about a new finding without links, in a section it has never seen', () => {
		const extra = [{ name: 'Brand new', items: [{ text: 'Runs shell commands', count: 1, links: [] }] }];
		assert.deepEqual(judge({ extra }).newFindings, [{ section: 'Brand new', text: 'Runs shell commands', links: [] }]);
	});

	it('alerts about a new disclosure', () => {
		const changed = review();
		changed.sections[1].items.push({ text: 'Makes network requests', count: 1, links: [] });
		assert.equal(judgeReview(changed, RELEASE, accepted).outcome, 'alert');
	});

	it('alerts when the result is not "Passed", even without new findings', () => {
		const result = judge({ status: 'Caution' });
		assert.equal(result.outcome, 'alert');
		assert.match(result.reason, /Caution/);
	});

	it("couldn't check a review of another commit", () => {
		assert.equal(judge({ other: [deprecated(link('src/main.ts', 76, 'b'.repeat(40)))] }).outcome, 'unchecked');
	});

	it("couldn't check when no finding links to code", () => {
		assert.equal(judge({ other: [] }).outcome, 'unchecked');
	});

	it("couldn't check when findings are missing from what was read", () => {
		assert.equal(judge({ total: 5 }).outcome, 'unchecked');
	});

	it("couldn't check when the page has no result or issue count", () => {
		assert.equal(judge({ status: '' }).outcome, 'unchecked');
		assert.equal(judgeReview({ ...review(), summary: '' }, RELEASE, accepted).outcome, 'unchecked');
	});
});
