import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { appendStepLine, applySummary, buildSummary, placeSummary, TimedResult } from './summary';

const results = (...entries: [string, number][]): TimedResult[] =>
	entries.map(([text, durationMs]) => ({ text, durationMs }));

describe('buildSummary', () => {
	it('lists the steps slowest-first, then a Total line with no suffix', () => {
		const { block } = buildSummary(
			results(['One', 2_000], ['Two', 5_000], ['Three', 3_000]),
		);
		assert.equal(
			block,
			'## Slowest first\n\n' +
				'- 00:00:05 - Two\n- 00:00:03 - Three\n- 00:00:02 - One\n\n' +
				'**Total:** 00:00:10',
		);
	});

	it('keeps check-off order on a tie for slowest, so the first checked names longest_item', () => {
		const { block, properties } = buildSummary(
			results(['First', 4_000], ['Second', 4_000], ['Third', 1_000]),
		);
		assert.ok(block.startsWith('## Slowest first\n\n- 00:00:04 - First\n- 00:00:04 - Second\n'));
		assert.deepEqual(
			properties.find(([key]) => key === 'longest_item'),
			['longest_item', '"First"'],
		);
	});

	it('returns the five summary properties, with longest_item as a quoted YAML string', () => {
		const { properties } = buildSummary(results(['Draft $& priorities', 90_000], ['Two', 30_000]));
		assert.deepEqual(properties, [
			['total', '00:02:00'],
			['total_minutes', '2'],
			['longest', '00:01:30'],
			['longest_minutes', '1.5'],
			['longest_item', '"Draft $& priorities"'],
		]);
	});
});

describe('placeSummary', () => {
	const block = '## Slowest first\n\n- 00:00:02 - New\n\n**Total:** 00:00:02';
	const body = (summary: string) =>
		`---\nstart: x\n---\n\n# Note timing\n\n${summary}## In order\n\n- 00:00:02 - New\n`;

	it('rule b: puts the summary and a blank line just above the In order heading', () => {
		const content = '# Note timing\n\n## In order\n\n- 00:00:02 - New\n';
		assert.equal(
			placeSummary(content, block),
			`# Note timing\n\n${block}\n\n## In order\n\n- 00:00:02 - New\n`,
		);
	});

	it('rule a: replaces an existing summary in place, leaving the In order list untouched', () => {
		const old = '## Slowest first\n\n- 00:00:01 - Old\n\n**Total:** 00:00:01';
		const content = body(`${old}\n\n`);
		assert.equal(placeSummary(content, block), body(`${block}\n\n`));
	});

	it('rule a: a second placement replaces the first instead of adding another summary', () => {
		const content = '# Note timing\n\n## In order\n\n- 00:00:02 - New\n';
		const once = placeSummary(content, block);
		const twice = placeSummary(once.replace('- 00:00:02 - New', '- 00:00:02 - New\n- 00:00:03 - Newer'), block);
		assert.equal(twice.split('## Slowest first').length - 1, 1);
		assert.equal(twice.split('**Total:**').length - 1, 1);
	});

	it('rule a: replaces a summary that was appended after the In order heading was deleted', () => {
		const appended = '# Note timing\n\n- 00:00:01 - Step\n\n' + '## Slowest first\n\n- 00:00:01 - Step\n\n**Total:** 00:00:01\n';
		const next = placeSummary(appended, block);
		assert.equal(next.split('## Slowest first').length - 1, 1);
		assert.ok(next.endsWith('**Total:** 00:00:02\n'));
	});

	it('rule c: appends the summary at the end when neither a summary nor the In order heading exists', () => {
		const content = '# Note timing\n\n- 00:00:02 - New\n';
		assert.equal(placeSummary(content, block), `${content}\n${block}\n`);
	});

	it('does not treat a step whose text contains the heading as the heading', () => {
		const content = '# Note timing\n\n- 00:00:02 - ## In order\n';
		assert.equal(placeSummary(content, block), `${content}\n${block}\n`);
	});

	it('does not treat a step whose text contains a Total line as an existing summary', () => {
		const content = '## In order\n\n- 00:00:02 - **Total:** 99\n';
		assert.equal(placeSummary(content, block), `${block}\n\n${content}`);
	});

	it('keeps a $ in step text literal, not a replacement pattern', () => {
		const old = '## Slowest first\n\n- 00:00:01 - Costs $&\n\n**Total:** 00:00:01';
		const content = `# Note timing\n\n${old}\n\n## In order\n\n- 00:00:01 - Costs $&\n`;
		const replacement = '## Slowest first\n\n- 00:00:01 - Costs $$ $` $\' $1\n\n**Total:** 00:00:01';
		const next = placeSummary(content, replacement);
		assert.ok(next.includes(`${replacement}\n\n## In order\n\n- 00:00:01 - Costs $&\n`));
	});
});

describe('buildSummary totalMs', () => {
	it('returns the total duration in ms, for the finish notice to use', () => {
		assert.equal(buildSummary(results(['A', 2_000], ['B', 3_000])).totalMs, 5_000);
	});
});

describe('placeSummary edge cases', () => {
	const block = '## Slowest first\n\n- 00:00:02 - New\n\n**Total:** 00:00:02';

	it('rule b: matches the In order heading with trailing spaces or tabs', () => {
		assert.equal(
			placeSummary('# Note\n\n## In order \t\n\n- 00:00:02 - New\n', block),
			`# Note\n\n${block}\n\n## In order \t\n\n- 00:00:02 - New\n`,
		);
	});

	it('rule b: matches the In order heading in a CRLF note', () => {
		assert.equal(
			placeSummary('# Note\r\n\r\n## In order\r\n\r\n- 00:00:02 - New\r\n', block),
			`# Note\r\n\r\n${block}\n\n## In order\r\n\r\n- 00:00:02 - New\r\n`,
		);
	});

	it('rule a: replaces a summary in a CRLF note', () => {
		const content = '# Note\r\n\r\n## Slowest first\r\n\r\n- 00:00:01 - Old\r\n\r\n**Total:** 00:00:01\r\n\r\n## In order\r\n';
		assert.equal(placeSummary(content, block), `# Note\r\n\r\n${block}\r\n\r\n## In order\r\n`);
	});

	it('rule a: does not swallow step lines between a Total-less summary and a later summary', () => {
		// The first summary lost its Total line. The span must not run on from its
		// heading through the step line below it to the second summary's Total.
		const content =
			'# Note\n\n## Slowest first\n\n- 00:00:01 - Old\n\n- 00:00:02 - Later\n\n' +
			'## Slowest first\n\n- 00:00:01 - Old\n- 00:00:02 - Later\n\n**Total:** 00:00:03\n';
		const next = placeSummary(content, block);
		assert.ok(next.includes('## Slowest first\n\n- 00:00:01 - Old\n\n- 00:00:02 - Later\n\n'), next);
		assert.ok(next.endsWith(`${block}\n`), next);
		assert.equal(next.split('- 00:00:02 - Later').length - 1, 1, 'the Later line is kept exactly once');
	});
});

describe('appendStepLine', () => {
	it('appends the line at the end when there is no summary at the end', () => {
		assert.equal(appendStepLine('# Note\n\n## In order\n\n- 00:00:01 - One\n', '- 00:00:02 - Two\n'),
			'# Note\n\n## In order\n\n- 00:00:01 - One\n- 00:00:02 - Two\n');
	});

	it('inserts the line above a summary that sits at the end, keeping the list contiguous and the summary last', () => {
		const content = '# Note\n\n- 00:00:01 - One\n\n## Slowest first\n\n- 00:00:01 - One\n\n**Total:** 00:00:01\n';
		assert.equal(
			appendStepLine(content, '- 00:00:02 - Two\n'),
			'# Note\n\n- 00:00:01 - One\n- 00:00:02 - Two\n\n## Slowest first\n\n- 00:00:01 - One\n\n**Total:** 00:00:01\n',
		);
	});

	it('in a CRLF note, puts the line straight under the last step, with no stray blank line', () => {
		const content = '# Note\r\n\r\n- 00:00:01 - One\r\n\r\n## Slowest first\r\n\r\n- 00:00:01 - One\r\n\r\n**Total:** 00:00:01\r\n';
		const result = appendStepLine(content, '- 00:00:02 - Two\n');
		assert.ok(result.includes('- 00:00:01 - One\n- 00:00:02 - Two\n'), JSON.stringify(result));
	});

	it('does not treat a Total line followed by In order as a trailing summary', () => {
		const content = '## Slowest first\n\n- 00:00:01 - One\n\n**Total:** 00:00:01\n\n## In order\n\n- 00:00:01 - One\n';
		assert.equal(appendStepLine(content, '- 00:00:02 - Two\n'), content + '- 00:00:02 - Two\n');
	});
});

describe('applySummary', () => {
	it('sets the summary properties, then places the block; extra properties are set too', () => {
		const content = '---\nend: \nstatus: running\ntotal: \ntotal_minutes: \nlongest: \nlongest_minutes: \nlongest_item: \n---\n\n# Note\n\n## In order\n\n- 00:00:02 - New\n';
		const summary = buildSummary(results(['New', 2_000]));
		const next = applySummary(content, summary, [['status', 'completed']]);
		assert.ok(next.includes('\nstatus: completed\n'));
		assert.ok(next.includes('\ntotal: 00:00:02\n'));
		assert.ok(next.includes('## Slowest first\n\n- 00:00:02 - New\n\n**Total:** 00:00:02\n\n## In order'));
	});

	it('keeps a $ in a step name literal in the frontmatter values', () => {
		const content = '---\ntotal: \nlongest: \nlongest_item: \n---\n\n## In order\n';
		const next = applySummary(content, buildSummary(results(['Costs $& $1', 1_000])));
		assert.ok(next.includes('\nlongest_item: "Costs $& $1"\n'), next);
	});
});
