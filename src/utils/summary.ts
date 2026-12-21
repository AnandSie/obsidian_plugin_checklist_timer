import { formatDuration, formatMinutes, yamlQuoted } from './format';
import { OUTPUT_NOTE_MARKER } from './duration-bars';

// One checked-off step and how long it took. Results are kept in check-off
// order; buildSummary relies on that for its tie-break.
export interface TimedResult {
	text: string;
	durationMs: number;
}

export interface Summary {
	// `## Slowest first` list + the `**Total:**` line, ready to place in the note.
	block: string;
	// Total duration in ms, so callers (the finish notice) don't re-sum the steps.
	totalMs: number;
	// The five summary frontmatter properties, as [key, value] pairs, values
	// already formatted for setFrontmatterLine.
	properties: [key: string, value: string][];
}

// Replaces the whole line for one frontmatter key. `.*$` rather than an exact
// "key: " match, so the line is still found if Obsidian has rewritten it: the
// run note open in a pane's Properties panel (see autoOpenOutputNote /
// EditorAccess) strips the trailing space from an empty `end: ` down to
// `end:`, and an exact match would silently no-op, leaving a completed run
// looking exactly like an abandoned one. The replacer is a function, not a
// string, so a `$` in the value (an item's name, say) can't be read as a
// replacement pattern.
export function setFrontmatterLine(content: string, key: string, value: string): string {
	return content.replace(new RegExp(`^${key}:.*$`, 'm'), () => `${key}: ${value}`);
}

// Computes the body summary and the summary frontmatter properties from the
// steps checked off so far. Used after every check-off (when
// updateSummaryEachStep is on) and at finish, so both paths share one
// definition of the numbers.
export function buildSummary(results: readonly TimedResult[]): Summary {
	const totalMs = results.reduce((sum, result) => sum + result.durationMs, 0);
	// Array.sort is stable, so on a tie for slowest the step checked off first
	// stays at the front, which is the one longest_item names. Keep it stable.
	const slowestFirst = [...results].sort((a, b) => b.durationMs - a.durationMs);
	const longestMs = slowestFirst[0]?.durationMs ?? 0;
	const longestItem = slowestFirst[0]?.text ?? '';
	const slowestFirstLines = slowestFirst
		.map((result) => `- ${formatDuration(result.durationMs)} - ${result.text}`)
		.join('\n');
	// The Total line is always just the duration. How a run ended lives in the
	// `status` property only, so the body never carries a second label for it.
	const block = `## Slowest first\n\n${slowestFirstLines}\n\n**Total:** ${formatDuration(totalMs)}`;
	return {
		block,
		totalMs,
		properties: [
			['total', formatDuration(totalMs)],
			['total_minutes', formatMinutes(totalMs)],
			['longest', formatDuration(longestMs)],
			['longest_minutes', formatMinutes(longestMs)],
			['longest_item', yamlQuoted(longestItem)],
		],
	};
}

// The exact shape placeSummary writes: the heading, a blank line, zero or more
// `- ` list lines, a blank line, then the Total line. Nothing looser. A looser
// span (say, from the heading to the next Total line, whatever sits between)
// can run on past a Total line the user deleted and swallow step lines written
// between two summaries. If the shape is broken, the summary isn't recognised
// and a new one is placed; nothing is deleted. CRLF is tolerated.
const SUMMARY_SHAPE = String.raw`## Slowest first\r?\n\r?\n(?:- .*\r?\n)*\r?\n\*\*Total:\*\*.*`;
const EXISTING_SUMMARY = new RegExp(`^${SUMMARY_SHAPE}`, 'm');
// A summary that is the last thing in the note (nothing but whitespace after
// it). Lookbehind anchors the heading to the start of a line.
const SUMMARY_AT_END = new RegExp(`(?<=^|\\n)${SUMMARY_SHAPE}\\s*$`);
// Trailing spaces/tabs and CRLF are tolerated, as they were before the summary
// existed: a heading edited in an editor often picks up one of them.
const IN_ORDER_HEADING = new RegExp(`^${OUTPUT_NOTE_MARKER}[ \\t]*\\r?$`, 'm');

// Places the summary block in a run note's body, in three steps:
//  1. replace an existing summary where it stands (even if the user moved it
//     or deleted the In order heading), so a summary is never duplicated;
//  2. otherwise put it just above the In order heading;
//  3. otherwise append it at the end, so the Total line and bottleneck list are
//     never silently dropped.
// Every replacement uses a function, so a `$` in a step's text (or anywhere in
// the block) is inserted literally rather than read as a replacement pattern.
export function placeSummary(content: string, block: string): string {
	if (EXISTING_SUMMARY.test(content)) {
		return content.replace(EXISTING_SUMMARY, () => block);
	}
	if (IN_ORDER_HEADING.test(content)) {
		// Keeps the heading exactly as matched, so the user's trailing spaces or CR survive.
		return content.replace(IN_ORDER_HEADING, (heading) => `${block}\n\n${heading}`);
	}
	return `${content}\n${block}\n`;
}

// Writes a summary into a note: sets the summary properties (plus any
// `extraProps`, such as end/status at finish), then places the block. The one
// place that does "properties + block", so the per-step and finish writes
// can't drift apart.
export function applySummary(
	content: string,
	summary: Summary,
	extraProps: readonly [key: string, value: string][] = [],
): string {
	const withProperties = [...extraProps, ...summary.properties].reduce(
		(text, [key, value]) => setFrontmatterLine(text, key, value),
		content,
	);
	return placeSummary(withProperties, summary.block);
}

// Adds one step's line to the note. If the note ends with a summary (the case
// where it was appended because `## In order` is gone), the line goes just
// above that summary, so the chronological list stays contiguous and the
// summary stays last. Otherwise it goes at the end, as before.
export function appendStepLine(content: string, line: string): string {
	const match = SUMMARY_AT_END.exec(content);
	if (!match) return content + line;
	const head = content.slice(0, match.index).replace(/(?:\r?\n)+$/, '');
	const rest = content.slice(match.index);
	return head === '' ? `${line}\n${rest}` : `${head}\n${line}\n${rest}`;
}
