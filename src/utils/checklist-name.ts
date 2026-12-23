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
	return (
		tagLine
			// Quote, heading and list markers at the start of the line.
			.replace(/^[\s>]*(#{1,6}\s+)?([-*+]\s+)?(\[.\]\s+)?/, '')
			// Links before tags: a link to a heading holds a # of its own.
			.replace(/!?\[\[([^\]|#]*)[^\]|]*(?:\|([^\]]*))?\]\]/g, (_m, target: string, alias?: string) => alias ?? target)
			.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
			.replace(TAG, '')
			.replace(/%%/g, '')
			.replace(/(\*\*|~~|==|`|\*)(.+?)\1/g, '$2')
			.replace(/(?<![\p{L}\p{N}])(__?)(.+?)\1(?![\p{L}\p{N}])/gu, '$2')
			.replace(/\s+/g, ' ')
			.trim()
	);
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
