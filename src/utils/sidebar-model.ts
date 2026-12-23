import type { ActiveRun } from '../session-manager';
import { findChecklists } from './checklist';
import { checklistName, resolveListNames } from './checklist-name';
import { formatStepTime } from './format';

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
	path: string;
	// See utils/checklist-name.ts. The list name alone tells apart the
	// checklists of one note.
	name: string;
	listName: string;
	timed: boolean;
	startLine: number;
	// This checklist is the one being timed; it comes first.
	hasRun: boolean;
	steps: SidebarStep[];
}

export interface SidebarOptions {
	checklistTag: string;
	timedTag: string;
	// When false, a checklist whose steps are all checked is left out (unless
	// it holds the run in progress), and so is a note left with none.
	showCompleted: boolean;
}

export function buildSidebar(
	notes: SidebarNote[],
	options: SidebarOptions,
	run: ActiveRun | null,
	now: number,
): SidebarChecklist[] {
	const checklists: (SidebarChecklist & { noteName: string })[] = [];
	for (const note of notes) {
		const found = findChecklists(note.content, options.checklistTag, options.timedTag);
		// Named before completed ones are left out, so "List 2" stays "List 2"
		// when the first list is done.
		const listNames = resolveListNames(found.map((checklist) => checklist.tagLine));
		found.forEach(({ block, timed }, position) => {
			const runHere = run?.filePath === note.path && run.blockStartLine === block.startLine ? run : null;
			const completed = block.items.every((item) => item.checked);
			if (completed && !options.showCompleted && !runHere) return;
			const listName = listNames[position] ?? '';
			checklists.push({
				path: note.path,
				noteName: note.title,
				name: checklistName(note.title, listName),
				listName,
				timed,
				startLine: block.startLine,
				hasRun: runHere !== null,
				steps: block.items.map((item, index) => ({
					line: item.line,
					text: item.text,
					checked: item.checked,
					...stepTime(runHere, index, now),
				})),
			});
		});
	}
	return checklists
		.sort((a, b) => {
			if (a.hasRun !== b.hasRun) return a.hasRun ? -1 : 1;
			// Path keeps two notes with the same name apart.
			return (
				a.noteName.localeCompare(b.noteName) || a.path.localeCompare(b.path) || a.startLine - b.startLine
			);
		})
		.map(({ noteName: _noteName, ...checklist }) => checklist);
}

function stepTime(
	run: ActiveRun | null,
	index: number,
	now: number,
): { time: string | null; live: boolean } {
	if (!run) return { time: null, live: false };
	if (run.currentIndex === index) {
		const until = run.pausedAt ?? now;
		return { time: formatStepTime(until - run.currentStartTime), live: true };
	}
	const recorded = run.recorded.find((r) => r.index === index);
	return recorded
		? { time: formatStepTime(recorded.durationMs), live: false }
		: { time: null, live: false };
}
