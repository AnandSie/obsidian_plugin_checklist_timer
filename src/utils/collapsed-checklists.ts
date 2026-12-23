// Which checklists are collapsed in the sidebar: note path -> list names.
// Kept by name rather than line, so editing the note above a checklist
// doesn't open it again.
export type CollapsedChecklists = Record<string, string[]>;

export function isCollapsed(collapsed: CollapsedChecklists, path: string, listName: string): boolean {
	return collapsed[path]?.includes(listName) ?? false;
}

export function setCollapsed(
	collapsed: CollapsedChecklists,
	path: string,
	listName: string,
	value: boolean,
): CollapsedChecklists {
	const others = (collapsed[path] ?? []).filter((name) => name !== listName);
	const names = value ? [...others, listName] : others;
	const next = { ...collapsed, [path]: names };
	if (names.length === 0) delete next[path];
	return next;
}

// Follows a renamed or moved note, or every note in a renamed folder. Returns
// the same object when nothing changed, so the caller can skip saving.
export function renamePath(collapsed: CollapsedChecklists, oldPath: string, newPath: string): CollapsedChecklists {
	const affected = Object.keys(collapsed).some((path) => isAtOrUnder(path, oldPath));
	if (!affected) return collapsed;
	return Object.fromEntries(
		Object.entries(collapsed).map(([path, names]) => [
			isAtOrUnder(path, oldPath) ? newPath + path.slice(oldPath.length) : path,
			names,
		]),
	);
}

// Forgets a deleted note, or every note in a deleted folder. Returns the same
// object when nothing changed.
export function removePath(collapsed: CollapsedChecklists, deleted: string): CollapsedChecklists {
	const kept = Object.entries(collapsed).filter(([path]) => !isAtOrUnder(path, deleted));
	return kept.length === Object.keys(collapsed).length ? collapsed : Object.fromEntries(kept);
}

function isAtOrUnder(path: string, parent: string): boolean {
	return path === parent || path.startsWith(`${parent}/`);
}
