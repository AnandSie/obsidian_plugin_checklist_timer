import { FoundChecklist, findChecklists } from './checklist';

// What a checklist is called: its note's name, followed by its list name if
// it has one (see GLOSSARY.md).

// What an Obsidian tag can hold: anything but spaces and punctuation other than
// "-", "_" and "/". A tag needs a character that isn't a digit, so "#1" is
// plain text.
const TAG_CHAR = '[^\\s!-,.:-@[-^`{-~]';
const TAG = `(?<![\\p{L}\\p{N}])#(?!\\d+(?!${TAG_CHAR}))${TAG_CHAR}+`;
const TAGS = new RegExp(TAG, 'gu');
// Tags with brackets around nothing but them: "(#timed)".
const BRACKETED_TAGS = new RegExp(`[(\\[][\\s,;]*(?:${TAG}[\\s,;]*)+[)\\]]`, 'gu');

export function tagsIn(line: string): string[] {
	return line.match(TAGS) ?? [];
}

// The text written next to a checklist's tag, with tags and formatting taken
// out; empty when the line holds nothing else.
export function parseListName(tagLine: string): string {
	let name = tagLine
		.replace(/%%|<!--|-->/g, ' ')
		// Quote, then heading or list marker, then callout type, at the start.
		.replace(/^[\s>]*(?:(?:#{1,6}|[-*+]|\d+[.)])\s+)?(?:\[(?:.|![^\]]*)\][-+]?\s+)?/, '')
		// Block id, or closing marks of a heading, at the end.
		.replace(/\s(?:\^[\w-]+|#+)\s*$/, '')
		// Links before tags: a link to a heading holds a # of its own.
		.replace(/!?\[\[([^[\]|#]*)[^[\]|]*(?:\|([^[\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
		.replace(/!?\[([^[\]]*)\]\([^()]*\)/g, '$1');
	// Before the tags go: "**Morning #timed**" without its tag would leave a
	// space inside the marks, which then no longer reads as formatting.
	// Formatting can be nested, so repeat until nothing changes.
	for (let before = ''; before !== name; ) {
		before = name;
		name = name
			.replace(/(\*\*|~~|==|`|\*)(?=\S)(.+?)(?<=\S)\1/g, '$2')
			.replace(/(?<![\p{L}\p{N}_])(__?)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_])/gu, '$2');
	}
	name = name
		.replace(BRACKETED_TAGS, ' ')
		.replace(TAGS, '')
		.replace(/\s+/g, ' ')
		// Separators between the name and the tag ("#Timed: Morning"). A dash
		// only counts with a space next to it, so "Grade A-" stays whole.
		.replace(/^(?:[\s:,;|]|[-–—](?=\s|$))+|(?:[\s:,;|]|(?<=\s|^)[-–—])+$/g, '');
	// Only punctuation left is no name; a lone emoji is.
	return /[\p{L}\p{N}\p{S}]/u.test(name) ? name : '';
}

// List names for all checklists of one note, given the line above each.
// Unnamed ones are called by position ("List 2"), except when it's the only
// checklist: that one stays empty and goes by its note's name. Names are
// unique within the note, because the sidebar remembers collapsed checklists
// by them.
export function resolveListNames(tagLines: string[]): string[] {
	return unique(tagLines.map((line, index) => parseListName(line) || (tagLines.length > 1 ? `List ${index + 1}` : '')));
}

// Numbers repeats: "Morning", "Morning 2". `key` says when two names count as
// the same.
function unique(names: string[], key = (name: string) => name): string[] {
	const used = new Set<string>();
	return names.map((base) => {
		let name = base;
		for (let n = 2; used.has(key(name)); n++) name = `${base} ${n}`;
		used.add(key(name));
		return name;
	});
}

// Longest list name used in a filename. A list name can be a whole sentence
// that happens to hold the tag, and file systems refuse names over 255 bytes,
// which would lose the run note.
const MAX_FILE_LIST_NAME = 50;

// List names as used in filenames: without what file systems or Obsidian links
// don't allow, or a leading dot (Obsidian hides those files). Only needed for
// list names: a note's name already is a filename. Made unique again
// afterwards, because two names can become the same here and two checklists
// would then write to one run note. Case is ignored, as macOS and Windows do.
export function fileListNames(listNames: string[]): string[] {
	const safe = listNames.map((name) => {
		const allowed = name.replace(/[\\/:*?"<>|#^[\]]/g, '-').replace(/^[.\s]+/, '');
		return Array.from(allowed).slice(0, MAX_FILE_LIST_NAME).join('').trim();
	});
	return unique(safe, (name) => name.toLowerCase());
}

export function checklistName(noteName: string, listName: string): string {
	return listName ? `${noteName} - ${listName}` : noteName;
}

export interface NamedChecklist extends FoundChecklist {
	// Unique within the note; empty for an unnamed checklist alone in its note.
	listName: string;
	// The list name as used in the run note's filename; see fileListNames.
	fileListName: string;
}

// Every checklist in a note with its list name. The sidebar and the run both
// name checklists through this, so "List 2" is the same one in both.
export function findNamedChecklists(content: string, checklistTag: string, timedTag: string): NamedChecklist[] {
	const found = findChecklists(content, checklistTag, timedTag);
	const names = resolveListNames(found.map((checklist) => checklist.tagLine));
	const fileNames = fileListNames(names);
	return found.map((checklist, index) => ({
		...checklist,
		listName: names[index] ?? '',
		fileListName: fileNames[index] ?? '',
	}));
}
