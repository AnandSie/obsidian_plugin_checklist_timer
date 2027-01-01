import type { ActiveRun } from '../session-manager';
import { checklistName, findNamedChecklists } from './checklist-name';
import { formatStepTime } from './format';
import { parseTarget, secondsOver, targetProblem } from './target-time';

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
	// Its target time as written ("15m"), or null without one that works.
	target: string | null;
	// Why its target time does nothing, if it has one that doesn't.
	targetProblem: string | null;
	// This checklist is the one being timed; it comes first.
	hasRun: boolean;
	steps: SidebarStep[];
}

export interface SidebarOptions {
	checklistTag: string;
	timedTag: string;
	targetTag: string;
	// When false, a checklist whose steps are all checked is left out (unless
	// it holds the run in progress).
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
		// Named before completed ones are left out, so "List 2" stays "List 2"
		// when the first list is done.
		const found = findNamedChecklists(note.content, options.checklistTag, options.timedTag);
		for (const { block, timed, listName, tagLine } of found) {
			const runHere = run?.filePath === note.path && run.blockStartLine === block.startLine ? run : null;
			const completed = block.items.every((item) => item.checked);
			if (completed && !options.showCompleted && !runHere) continue;
			checklists.push({
				path: note.path,
				noteName: note.title,
				name: checklistName(note.title, listName),
				listName,
				timed,
				startLine: block.startLine,
				target: (timed && parseTarget(tagLine, options.targetTag).time?.label) || null,
				targetProblem: targetProblem(tagLine, timed, options),
				hasRun: runHere !== null,
				steps: block.items.map((item, index) => ({
					line: item.line,
					text: item.text,
					checked: item.checked,
					...stepTime(runHere, index, now),
				})),
			});
		}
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

// How the run is doing against its target time, for the run card.
export interface RunTarget {
	// "10:48 left", or "02:10 over".
	countdown: string;
	// Part of the target that is left, from 1 down to 0.
	left: number;
	pace: 'on-pace' | 'behind' | 'over';
}

export function runTarget(run: ActiveRun, steps: readonly { checked: boolean }[], now: number): RunTarget | null {
	if (!run.target) return null;
	const activeMs = (run.pausedAt ?? now) - run.activeSince;
	const over = secondsOver(activeMs, run.target);
	if (over > 0) return { countdown: `${formatStepTime(over * 1000)} over`, left: 0, pace: 'over' };
	// Behind: the current step should have been finished by now, if every timed
	// step took equally long. Counting that step in keeps a run from being
	// behind just for being halfway through it.
	const timed = steps.slice(run.startIndex + 1);
	const due = (timed.filter((step) => step.checked).length + 1) / timed.length;
	const used = Math.min(1, Math.max(0, activeMs / run.target.ms));
	return {
		countdown: `${formatStepTime(-over * 1000)} left`,
		left: 1 - used,
		pace: timed.length > 0 && used > due ? 'behind' : 'on-pace',
	};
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
