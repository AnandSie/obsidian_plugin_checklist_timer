export interface ChecklistItem {
	line: number;
	text: string;
	checked: boolean;
}

export interface ChecklistBlock {
	startLine: number;
	endLine: number;
	items: ChecklistItem[];
}

// Only top-level (non-indented) items are recognized in v1 — see docs/design.md.
const CHECKLIST_LINE = /^-\s\[([ xX])\]\s*(.*)$/;

export function parseChecklistBlocks(content: string): ChecklistBlock[] {
	const lines = content.split('\n');
	const blocks: ChecklistBlock[] = [];
	let current: ChecklistItem[] = [];
	let startLine = -1;

	const flush = (endLine: number) => {
		if (current.length > 0) {
			blocks.push({ startLine, endLine, items: current });
		}
		current = [];
		startLine = -1;
	};

	lines.forEach((line, index) => {
		const match = CHECKLIST_LINE.exec(line);
		const checkedGroup = match?.[1];
		const textGroup = match?.[2];
		if (match && checkedGroup !== undefined && textGroup !== undefined) {
			if (current.length === 0) startLine = index;
			current.push({
				line: index,
				text: textGroup.trim(),
				checked: checkedGroup.toLowerCase() === 'x',
			});
		} else {
			flush(index - 1);
		}
	});
	flush(lines.length - 1);

	return blocks;
}

// A block is "timed" when the line immediately above it carries the
// configured tag — the same convention the Checklist plugin uses. Matched
// case-insensitively, since Obsidian's own tag system treats e.g. #Timed
// and #timed as the same tag.
export function findTimedBlocks(
	content: string,
	tag: string,
): ChecklistBlock[] {
	const lines = content.split('\n');
	const needle = tag.toLowerCase();
	return parseChecklistBlocks(content).filter((block) => {
		const precedingLine = lines[block.startLine - 1];
		return precedingLine !== undefined && precedingLine.toLowerCase().includes(needle);
	});
}

// The start item is whichever item's text carries the start tag; if none
// does, the block's first item is the start item (so tagging is optional).
// Matched case-insensitively — see findTimedBlocks above.
export function resolveStartIndex(
	block: ChecklistBlock,
	startTag: string,
): number {
	const needle = startTag.toLowerCase();
	const tagged = block.items.findIndex((item) => item.text.toLowerCase().includes(needle));
	return tagged === -1 ? 0 : tagged;
}

// Unchecks every item in the block, leaving the rest of the note untouched —
// used to reset a recurring checklist (e.g. a weekly review template) back to
// blank once its timed session finishes. See resetOnCompletion setting.
export function uncheckBlock(content: string, block: ChecklistBlock): string {
	const lines = content.split('\n');
	for (const item of block.items) {
		const line = lines[item.line];
		if (line === undefined) continue;
		lines[item.line] = line.replace(/^(-\s\[)[xX](\])/, '$1 $2');
	}
	return lines.join('\n');
}

export interface FoundChecklist {
	block: ChecklistBlock;
	timed: boolean;
	// The line directly above the list, which holds its tag and maybe its name.
	tagLine: string;
}

// Every checklist in a note: a block whose line directly above carries the
// checklist tag or the timed tag. Every timed checklist is also a checklist,
// so the timed tag alone is enough (see GLOSSARY.md). Matched like
// findTimedBlocks: case-insensitive substring of that line.
export function findChecklists(
	content: string,
	checklistTag: string,
	timedTag: string,
): FoundChecklist[] {
	const lines = content.split('\n');
	const checklistNeedle = checklistTag.toLowerCase();
	const timedNeedle = timedTag.toLowerCase();
	const found: FoundChecklist[] = [];
	for (const block of parseChecklistBlocks(content)) {
		const tagLine = lines[block.startLine - 1];
		if (tagLine === undefined) continue;
		const above = tagLine.toLowerCase();
		const timed = above.includes(timedNeedle);
		if (timed || above.includes(checklistNeedle)) found.push({ block, timed, tagLine });
	}
	return found;
}

// Flips one step's checkbox, for a tick that doesn't come from the editor
// (the checklist sidebar). Returns the new line, or null when the line no
// longer holds that step (the note changed since the caller last read it),
// so a stale click never ticks the wrong step.
export function toggleStepLine(line: string, expectedText: string): string | null {
	const match = CHECKLIST_LINE.exec(line);
	if (!match || match[2]?.trim() !== expectedText) return null;
	return match[1] === ' '
		? line.replace(/^(-\s\[) (\])/, '$1x$2')
		: line.replace(/^(-\s\[)[xX](\])/, '$1 $2');
}

// toggleStepLine applied to a whole note; null when it refuses.
export function toggleStep(content: string, line: number, expectedText: string): string | null {
	const lines = content.split('\n');
	const current = lines[line];
	if (current === undefined) return null;
	const toggled = toggleStepLine(current, expectedText);
	if (toggled === null) return null;
	lines[line] = toggled;
	return lines.join('\n');
}
