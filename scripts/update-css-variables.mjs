// Refreshes src/mocks/obsidian-css-variables.txt, the names of the CSS
// variables Obsidian defines: `npm run css-variables`. Run it when
// src/styles.test.ts rejects a variable that a newer Obsidian does have.
//
// Reads app.css from the newest Obsidian installed on this Mac, or from the
// obsidian.asar given as an argument.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';

const LIST = new URL('../src/mocks/obsidian-css-variables.txt', import.meta.url);

// An asar file is a length-prefixed JSON index, then the files back to back.
function readFromAsar(path, name) {
	const asar = readFileSync(path);
	const index = JSON.parse(asar.toString('utf8', 16, 16 + asar.readUInt32LE(12)));
	const { offset, size } = index.files[name];
	const start = 8 + asar.readUInt32LE(4) + Number(offset);
	return asar.toString('utf8', start, start + size);
}

// Obsidian updates itself by downloading obsidian-<version>.asar next to its
// settings; the app bundle holds the version of the last installer. Either can
// be the newest.
function newestInstalled() {
	const updates = join(homedir(), 'Library', 'Application Support', 'obsidian');
	const downloaded = existsSync(updates) ? readdirSync(updates).filter((name) => name.endsWith('.asar')) : [];
	const version = (path) => JSON.parse(readFromAsar(path, 'package.json')).version;
	return ['/Applications/Obsidian.app/Contents/Resources/obsidian.asar', ...downloaded.map((name) => join(updates, name))]
		.filter((path) => existsSync(path))
		.map((path) => ({ path, version: version(path) }))
		.sort((a, b) => a.version.localeCompare(b.version, 'en', { numeric: true }))
		.at(-1).path;
}

const source = process.argv[2] ?? newestInstalled();
const names = new Set([...readFromAsar(source, 'app.css').matchAll(/[{;\s](--[\w-]+)\s*:/g)].map((match) => match[1]));
writeFileSync(LIST, [...names].sort().join('\n') + '\n');
console.log(`Wrote ${names.size} variable names from ${source}.`);
