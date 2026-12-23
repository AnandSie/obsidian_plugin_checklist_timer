import { checklistName } from './checklist-name';

const pad = (n: number) => n.toString().padStart(2, '0');

// Shared by formatDuration and formatElapsed's 'hh:mm:ss' case so the
// hour/minute/second breakdown lives in exactly one place.
function decomposeSeconds(totalSeconds: number): {
	hours: number;
	minutes: number;
	seconds: number;
} {
	return {
		hours: Math.floor(totalSeconds / 3600),
		minutes: Math.floor((totalSeconds % 3600) / 60),
		seconds: totalSeconds % 60,
	};
}

export function formatDuration(ms: number): string {
	const totalSeconds = Math.max(0, Math.round(ms / 1000));
	const { hours, minutes, seconds } = decomposeSeconds(totalSeconds);
	return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
}

// Status bar time format the user can choose (see ChecklistTimerSettings.activeTaskTimerFormat).
export type TimeFormat = 'mm:ss' | 'hh:mm' | 'hh:mm:ss';

// Formats a live, still-running elapsed time for the status bar. Unlike
// formatDuration (used for finished, recorded durations), this floors rather
// than rounds so the displayed count doesn't jump ahead of the actual clock.
// The leading unit is never capped or rolled over — e.g. 75m32s in 'mm:ss'
// reads "75:32", not "01:15:32" and not a reset to "00:00" — so elapsed time
// past the format's usual range stays readable instead of misleading.
export function formatElapsed(ms: number, format: TimeFormat): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));

	switch (format) {
		case 'hh:mm': {
			const totalMinutes = Math.floor(totalSeconds / 60);
			const hours = Math.floor(totalMinutes / 60);
			const minutes = totalMinutes % 60;
			return `${pad(hours)}:${pad(minutes)}`;
		}
		case 'hh:mm:ss': {
			const { hours, minutes, seconds } = decomposeSeconds(totalSeconds);
			return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
		}
		case 'mm:ss':
		default: {
			const minutes = Math.floor(totalSeconds / 60);
			const seconds = totalSeconds % 60;
			return `${pad(minutes)}:${pad(seconds)}`;
		}
	}
}

// A step's time in the checklist sidebar: always down to the second, since
// steps are often shorter than a minute, with hours and then days added only
// once they're reached, so it stays short and correct at any length:
// "04:12", "1:05:32", "2d 3:04:05".
export function formatStepTime(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const days = Math.floor(totalSeconds / 86_400);
	const hours = Math.floor((totalSeconds % 86_400) / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	if (days > 0) return `${days}d ${hours}:${pad(minutes)}:${pad(seconds)}`;
	if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
	return `${pad(minutes)}:${pad(seconds)}`;
}

const TASK_NAME_MAX_LENGTH = 20;

// Keeps the status bar item compact — a long checklist item shouldn't crowd
// out the rest of Obsidian's status bar. Splits on Unicode code points (not
// UTF-16 code units) via Array.from, so a surrogate pair (e.g. an emoji
// outside the BMP) straddling the cut point is never torn in half.
export function truncateTaskName(
	name: string,
	maxLength: number = TASK_NAME_MAX_LENGTH,
): string {
	const codePoints = Array.from(name);
	if (codePoints.length <= maxLength) return name;
	return `${codePoints.slice(0, maxLength - 1).join('')}…`;
}

// Status bar text: the left icon says what is happening (⏱ running, ⏸ paused),
// the right icon says what a click does (⏸ to pause, ▶ to resume). See
// docs/design.md, "Interaction model".
export function formatStatusBar(name: string, elapsed: string, paused: boolean): string {
	const state = paused ? '⏸' : '⏱';
	const action = paused ? '▶' : '⏸';
	return `${state} ${truncateTaskName(name)}: ${elapsed} – ${action}`;
}

// Timestamp for the output note's frontmatter (`start`/`end`), formatted as
// YYYY-MM-DDTHH:mm:ss. New properties default to Obsidian's plain Text type,
// so this doesn't get its own date picker automatically — a user wanting
// that can switch the property's type themselves. UTC (not local time) to
// match renderFilename's existing {{date}} (also toISOString-based) and keep
// output independent of the machine's timezone.
export function formatTimestamp(ms: number): string {
	return new Date(ms).toISOString().slice(0, 19);
}

// {{title}} is the checklist's full name, {{list}} its list name alone (or the
// note's name when it has none).
export function renderFilename(template: string, noteName: string, listName: string): string {
	const list = filenameSafe(listName);
	const values: Record<string, string> = {
		date: new Date().toISOString().slice(0, 10),
		title: checklistName(noteName, list),
		list: list || noteName,
	};
	return template.replace(/\{\{(date|title|list)\}\}/g, (_match, key: string) => values[key] ?? '');
}

// Longest list name used in a filename. A list name can be a whole sentence
// that happens to hold the tag, and file systems refuse names over 255 bytes,
// which would lose the run note.
const MAX_FILENAME_LIST_NAME = 50;

// Replaces what file systems or Obsidian links don't allow in a filename. Only
// needed for list names: a note's name already is a filename.
function filenameSafe(listName: string): string {
	const safe = listName.replace(/[\\/:*?"<>|#^[\]]/g, '-');
	return Array.from(safe).slice(0, MAX_FILENAME_LIST_NAME).join('').trim();
}

// Minutes as a plain numeric YAML value (the `*_minutes` properties), so a
// Dataview query can do arithmetic on them without DataviewJS. Rounded to one
// decimal place; String() drops a trailing ".0", so whole minutes read "18".
export function formatMinutes(ms: number): string {
	// ms / 6000 is minutes * 10, so rounding then dividing by 10 gives tenths.
	return String(Math.round(ms / 6_000) / 10);
}

// Always double-quoted so a value containing YAML-significant characters
// (`:`, `#`, quotes, `[[links]]`, a leading `-`, ...) stays a plain string.
// JSON string escaping is also a valid YAML double-quoted scalar, which is why
// this is JSON.stringify rather than a hand-rolled escaper.
export function yamlQuoted(value: string): string {
	return JSON.stringify(value);
}
