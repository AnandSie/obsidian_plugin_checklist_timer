import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatDuration, formatElapsed, formatMinutes, formatStatusBar, formatStepTime, formatTimestamp, renderFilename, truncateTaskName, yamlQuoted } from './format';

describe('formatStatusBar', () => {
	it('shows the running icon and the pause action while running', () => {
		assert.equal(formatStatusBar('Review calendar', '03:12', false), '⏱ Review calendar: 03:12 – ⏸');
	});

	it('shows the paused icon and the resume action while paused', () => {
		assert.equal(formatStatusBar('Review calendar', '03:12', true), '⏸ Review calendar: 03:12 – ▶');
	});

	it('truncates a long step name but keeps the action icon', () => {
		assert.equal(formatStatusBar('A very long checklist step name', '00:05', false), '⏱ A very long checkli…: 00:05 – ⏸');
	});
});

describe('formatDuration', () => {
	it('formats zero as 00:00:00', () => {
		assert.equal(formatDuration(0), '00:00:00');
	});

	it('formats seconds and minutes with zero-padding', () => {
		assert.equal(formatDuration(5_000), '00:00:05');
		assert.equal(formatDuration(65_000), '00:01:05');
	});

	it('formats hours correctly', () => {
		assert.equal(formatDuration(3_661_000), '01:01:01');
	});

	it('rounds to the nearest second', () => {
		assert.equal(formatDuration(1_499), '00:00:01');
		assert.equal(formatDuration(1_501), '00:00:02');
	});

	it('clamps negative durations to zero instead of going negative', () => {
		assert.equal(formatDuration(-5_000), '00:00:00');
	});
});

describe('formatElapsed', () => {
	it('defaults to mm:ss with zero-padding', () => {
		assert.equal(formatElapsed(0, 'mm:ss'), '00:00');
		assert.equal(formatElapsed(5_000, 'mm:ss'), '00:05');
		assert.equal(formatElapsed(65_000, 'mm:ss'), '01:05');
	});

	it('floors instead of rounding, so it never jumps ahead of the real clock', () => {
		assert.equal(formatElapsed(1_999, 'mm:ss'), '00:01');
	});

	it('extends the leading unit past 2 digits on overflow instead of rolling over', () => {
		assert.equal(formatElapsed(75 * 60_000 + 32_000, 'mm:ss'), '75:32');
	});

	it('formats hh:mm and drops seconds', () => {
		assert.equal(formatElapsed(0, 'hh:mm'), '00:00');
		assert.equal(formatElapsed(90 * 60_000, 'hh:mm'), '01:30');
	});

	it('overflows hh:mm past 99 hours without rolling over', () => {
		assert.equal(formatElapsed(100 * 3_600_000, 'hh:mm'), '100:00');
	});

	it('formats hh:mm:ss', () => {
		assert.equal(formatElapsed(3_661_000, 'hh:mm:ss'), '01:01:01');
	});

	it('clamps negative elapsed time to zero', () => {
		assert.equal(formatElapsed(-5_000, 'mm:ss'), '00:00');
	});
});

describe('truncateTaskName', () => {
	it('leaves short names untouched', () => {
		assert.equal(truncateTaskName('Review calendar'), 'Review calendar');
	});

	it('truncates long names with an ellipsis at the configured max length', () => {
		const name = 'This is a very long checklist item name';
		const result = truncateTaskName(name, 20);
		assert.equal(result.length, 20);
		assert.ok(result.endsWith('…'));
		assert.equal(result, `${name.slice(0, 19)}…`);
	});

	it('treats a name exactly at the max length as untouched', () => {
		const name = 'x'.repeat(20);
		assert.equal(truncateTaskName(name, 20), name);
	});

	it('does not split a surrogate pair (e.g. an emoji) at the truncation boundary', () => {
		// 18 ASCII chars then a non-BMP emoji (a UTF-16 surrogate pair) landing
		// right at the cut point — a UTF-16-code-unit slice would chop the pair
		// in half and leave a lone, unpaired surrogate in the result.
		const name = `${'x'.repeat(18)}📅 rest of a very long checklist item name`;
		const result = truncateTaskName(name, 20);
		assert.ok(result.includes('📅'), 'the emoji must survive intact, not be split');
		assert.equal(Array.from(result).length, 20, 'length is measured in code points, not UTF-16 units');
	});
});

describe('formatTimestamp', () => {
	it('formats the Unix epoch in UTC', () => {
		assert.equal(formatTimestamp(0), '1970-01-01T00:00:00');
	});

	it('formats a timestamp with seconds, independent of the machine timezone', () => {
		assert.equal(formatTimestamp(1_234_567_890_000), '2009-02-13T23:31:30');
	});
});

describe('renderFilename', () => {
	it('substitutes {{date}} and {{title}}', () => {
		const today = new Date().toISOString().slice(0, 10);
		assert.equal(
			renderFilename('{{date}} {{title}} timing', 'Week Plan', ''),
			`${today} Week Plan timing`,
		);
	});

	it('substitutes repeated placeholders', () => {
		assert.equal(renderFilename('{{title}}/{{title}}', 'X', ''), 'X/X');
	});

	it('puts the full name in {{title}} and only the list name in {{list}}', () => {
		assert.equal(renderFilename('{{title}}', 'Week Plan', 'Morning'), 'Week Plan - Morning');
		assert.equal(renderFilename('{{list}}', 'Week Plan', 'Morning'), 'Morning');
	});

	it('uses the note name for {{list}} when there is no list name', () => {
		assert.equal(renderFilename('{{list}}', 'Week Plan', ''), 'Week Plan');
	});

	it('replaces characters a filename cannot hold', () => {
		assert.equal(renderFilename('{{list}}', 'N', 'Plan/review: 9:00? [draft]'), 'Plan-review- 9-00- -draft-');
	});

	it('keeps $ patterns in a name literal', () => {
		assert.equal(renderFilename('{{title}}', 'N', "Save $& and $'"), "N - Save $& and $'");
	});

	it('shortens a list name that is a whole sentence', () => {
		const filename = renderFilename('{{date}} {{title}} timing', 'Week Plan', '🌅'.repeat(300));
		assert.ok(Buffer.byteLength(`${filename}.md`) <= 255);
	});

	it('leaves a template with no placeholders untouched', () => {
		assert.equal(renderFilename('fixed-name', 'X', ''), 'fixed-name');
	});
});

describe('formatMinutes', () => {
	it('writes zero as a bare 0', () => {
		assert.equal(formatMinutes(0), '0');
	});

	it('drops the trailing .0 on whole minutes', () => {
		assert.equal(formatMinutes(18 * 60_000), '18');
	});

	it('keeps one decimal place', () => {
		assert.equal(formatMinutes(42.5 * 60_000), '42.5');
	});

	it('rounds to the nearest tenth of a minute', () => {
		assert.equal(formatMinutes(2.34 * 60_000), '2.3');
		assert.equal(formatMinutes(2.36 * 60_000), '2.4');
	});

	it('shows a sub-tenth duration as 0 or 0.1', () => {
		assert.equal(formatMinutes(1_000), '0');
		assert.equal(formatMinutes(6_000), '0.1');
	});
});

describe('yamlQuoted', () => {
	it('wraps a plain value in double quotes', () => {
		assert.equal(yamlQuoted('Review calendar'), '"Review calendar"');
	});

	it('quotes values with YAML-significant characters', () => {
		assert.equal(yamlQuoted('[[Planning/Week plan]]'), '"[[Planning/Week plan]]"');
		assert.equal(yamlQuoted('a: b #c'), '"a: b #c"');
		assert.equal(yamlQuoted('- leading dash'), '"- leading dash"');
	});

	it('escapes embedded double quotes and backslashes', () => {
		assert.equal(yamlQuoted('say "hi" \\ ok'), '"say \\"hi\\" \\\\ ok"');
	});

	it('leaves $ sequences untouched', () => {
		assert.equal(yamlQuoted('cost $& $1'), '"cost $& $1"');
	});
});

describe('formatStepTime', () => {
	it('shows minutes and seconds under an hour', () => {
		assert.equal(formatStepTime(0), '00:00');
		assert.equal(formatStepTime(4_999), '00:04');
		assert.equal(formatStepTime(59 * 60_000 + 59_000), '59:59');
	});

	it('adds hours from an hour on', () => {
		assert.equal(formatStepTime(3_600_000), '1:00:00');
		assert.equal(formatStepTime(23 * 3_600_000 + 5 * 60_000 + 32_000), '23:05:32');
	});

	it('adds days from a day on', () => {
		assert.equal(formatStepTime(86_400_000), '1d 0:00:00');
		assert.equal(formatStepTime(2 * 86_400_000 + 3 * 3_600_000 + 4 * 60_000 + 5_000), '2d 3:04:05');
	});

	it('never goes below zero', () => {
		assert.equal(formatStepTime(-5_000), '00:00');
	});
});
