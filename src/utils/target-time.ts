import { tagsIn } from './checklist-name';
import { formatStepTime } from './format';

// The target time of a checklist (see GLOSSARY.md), written as a tag on the
// line above it: "#target/15m", "#target/1h30m".

export interface TargetTime {
	ms: number;
	// The time as written in the tag, in lower case: "15m".
	label: string;
}

export interface WrittenTarget {
	// The tag as written, or empty when the line has none.
	written: string;
	// Null when there is no target, or it can't be read.
	time: TargetTime | null;
}

// Each part needs its unit: a bare "15" isn't guessed to mean minutes.
const TIME = /^(?:(\d+)h)?(?:(\d+)m)?$/;

// The tag from the settings as it has to stand in a note, also when it was
// typed there without its # or with the slash.
function asTag(setting: string): string {
	return `#${setting.replace(/^#+|\/+$/g, '')}`;
}

export function parseTarget(tagLine: string, targetTag: string): WrittenTarget {
	const tag = asTag(targetTag).toLowerCase();
	const written = tagsIn(tagLine).find((found) => {
		const lower = found.toLowerCase();
		return lower === tag || lower.startsWith(`${tag}/`);
	});
	if (written === undefined) return { written: '', time: null };
	const label = written.slice(tag.length + 1).toLowerCase();
	const [, hours = '0', minutes = '0'] = TIME.exec(label) ?? [];
	const ms = (Number(hours) * 60 + Number(minutes)) * 60_000;
	return { written, time: ms > 0 ? { ms, label } : null };
}

// Why a target that was written down does nothing, or null when all is well.
export function targetProblem(tagLine: string, timed: boolean, tags: { targetTag: string; timedTag: string }): string | null {
	const { written, time } = parseTarget(tagLine, tags.targetTag);
	if (!written) return null;
	if (!time) return `Can't read ${written}, write it like ${asTag(tags.targetTag)}/15m`;
	return timed ? null : `${written} only works together with ${tags.timedTag}`;
}

// Compared in whole seconds, rounded as in the run note, so a note never shows
// the same total and target next to a miss.
// Negative while there is time left.
export function secondsOver(activeMs: number, target: TargetTime): number {
	return Math.round(activeMs / 1000) - target.ms / 1000;
}

export function isPastTarget(activeMs: number, target: TargetTime): boolean {
	return secondsOver(activeMs, target) > 0;
}

// The run note's `target_met`. Past the target is a miss however the run ends,
// so that is known right away; a run only makes its target by completing. Until
// then, or when it is stopped before the target, there is no result.
export function targetMet(activeMs: number, target: TargetTime | null, completed: boolean): boolean | null {
	if (!target) return null;
	if (isPastTarget(activeMs, target)) return false;
	return completed ? true : null;
}

// How the finish notice words the result; empty when there is none. The time
// over is left out for a stopped run: it includes the step that was never
// finished, so it wouldn't add up with the total next to it.
export function describeResult(activeMs: number, target: TargetTime | null, completed: boolean): string {
	const met = targetMet(activeMs, target, completed);
	if (!target || met === null) return '';
	if (met) return 'target met';
	return completed ? `${formatStepTime(secondsOver(activeMs, target) * 1000)} over target` : 'target missed';
}
