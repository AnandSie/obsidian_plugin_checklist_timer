// What a checklist is called: its note's name, followed by its list name if
// it has one (see GLOSSARY.md).

// What an Obsidian tag can hold: anything but spaces and punctuation other than
// "-", "_" and "/". A tag needs a character that isn't a digit, so "#1" is
// plain text.
const TAG_CHAR = '[^\\s!-,.:-@[-^`{-~]';
const TAG = new RegExp(`(?<![\\p{L}\\p{N}])#(?!\\d+(?!${TAG_CHAR}))${TAG_CHAR}+`, 'gu');

// The text written next to a checklist's tag, with tags and formatting taken
// out; empty when the line holds nothing else.
export function parseListName(tagLine: string): string {
	let name = tagLine
		.replace(/%%|<!--|-->/g, '')
		// Quote, heading and list markers, and a callout type, at the start.
		.replace(/^[\s>]*(#{1,6}\s+)?((?:[-*+]|\d+[.)])\s+)?(\[(?:.|![^\]]*)\][-+]?\s+)?/, '')
		// Block id, or closing marks of a heading, at the end.
		.replace(/\s(\^[\w-]+|#+)\s*$/, '')
		// Links before tags: a link to a heading holds a # of its own.
		.replace(/!?\[\[([^[\]|#]*)[^[\]|]*(?:\|([^[\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
		.replace(/!?\[([^[\]]*)\]\([^()]*\)/g, '$1')
		.replace(TAG, '');
	// Formatting can be nested, so repeat until nothing changes.
	for (let before = ''; before !== name; ) {
		before = name;
		name = name
			// What's left of brackets or formatting that held only the tag.
			.replace(/\(\s*\)|\[\s*\]|(\*\*|~~|==|__|`)\s*\1/g, '')
			.replace(/(\*\*|~~|==|`|\*)(?=\S)(.+?)(?<=\S)\1/g, '$2')
			.replace(/(?<![\p{L}\p{N}])(__?)(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}])/gu, '$2');
	}
	name = name
		.replace(/\s+/g, ' ')
		// Separators between the name and the tag ("#Timed: Morning").
		.replace(/^[\s\-–—:,;|]+|[\s\-–—:,;|]+$/g, '');
	// Only punctuation left is no name; a lone emoji is.
	return /[\p{L}\p{N}\p{So}]/u.test(name) ? name : '';
}

// List names for all checklists of one note, given the line above each.
// Unnamed ones are called by position ("List 2"), except when it's the only
// checklist: that one stays empty and goes by its note's name. Names are
// unique within the note, because the sidebar remembers collapsed checklists
// by them.
export function resolveListNames(tagLines: string[]): string[] {
	const used = new Set<string>();
	return tagLines.map((line, index) => {
		const base = parseListName(line) || (tagLines.length > 1 ? `List ${index + 1}` : '');
		let name = base;
		for (let n = 2; used.has(name); n++) name = `${base} ${n}`;
		used.add(name);
		return name;
	});
}

export function checklistName(noteName: string, listName: string): string {
	return listName ? `${noteName} - ${listName}` : noteName;
}
