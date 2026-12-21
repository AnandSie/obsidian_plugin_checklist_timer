import type { ActiveRun } from '../session-manager';
import { findChecklists } from './checklist';
import { formatElapsed, TimeFormat } from './format';

// What the checklist sidebar shows, worked out without Obsidian so it can be
// unit tested; ChecklistSidebarView only draws it. See
// docs/adr/0001-own-checklist-sidebar.md.

export interface SidebarNote {
	path: string;
	title: string;
	content: string;
}

export interface SidebarStep {
	// Line in the note, for ticking the step and jumping to it.
	line: number;
	text: string;
	checked: boolean;
	// Recorded time for a step checked off in the run in progress, the running
	// time for the current step, otherwise null.
	time: string | null;
	// True for the current step, whose time keeps going.
	live: boolean;
}

export interface SidebarChecklist {
	timed: boolean;
	startLine: number;
	steps: SidebarStep[];
}

export interface SidebarGroup {
	path: string;
	title: string;
	// This note holds the run in progress; its group comes first.
	hasRun: boolean;
	checklists: SidebarChecklist[];
}

export interface SidebarOptions {
	checklistTag: string;
	timedTag: string;
	format: TimeFormat;
}

export function buildSidebar(
	notes: SidebarNote[],
	options: SidebarOptions,
	run: ActiveRun | null,
	now: number,
): SidebarGroup[] {
	const groups: SidebarGroup[] = [];
	for (const note of notes) {
		const found = findChecklists(note.content, options.checklistTag, options.timedTag);
		if (found.length === 0) continue;
		const hasRun = run?.filePath === note.path;
		groups.push({
			path: note.path,
			title: note.title,
			hasRun,
			checklists: found.map(({ block, timed }) => {
				const runHere = hasRun && run?.blockStartLine === block.startLine ? run : null;
				return {
					timed,
					startLine: block.startLine,
					steps: block.items.map((item, index) => {
						const step = stepTime(runHere, index, options.format, now);
						return { line: item.line, text: item.text, checked: item.checked, ...step };
					}),
				};
			}),
		});
	}
	return groups.sort((a, b) => {
		if (a.hasRun !== b.hasRun) return a.hasRun ? -1 : 1;
		return a.title.localeCompare(b.title);
	});
}

function stepTime(
	run: ActiveRun | null,
	index: number,
	format: TimeFormat,
	now: number,
): { time: string | null; live: boolean } {
	if (!run) return { time: null, live: false };
	if (run.currentIndex === index) {
		const until = run.pausedAt ?? now;
		return { time: formatElapsed(until - run.currentStartTime, format), live: true };
	}
	const recorded = run.recorded.find((r) => r.index === index);
	return recorded
		? { time: formatElapsed(recorded.durationMs, format), live: false }
		: { time: null, live: false };
}
