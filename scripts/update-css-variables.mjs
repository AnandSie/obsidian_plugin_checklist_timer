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

// Obsidian updates itself by downloading obsidian-<version>.asar; the one in the
// app bundle is as old as the last installer.
function newestInstalled() {
	const updates = join(homedir(), 'Library', 'Application Support', 'obsidian');
	const newest = (existsSync(updates) ? readdirSync(updates) : [])
		.filter((name) => /^obsidian-[\d.]+\.asar$/.test(name))
		.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
		.at(-1);
	return newest ? join(updates, newest) : '/Applications/Obsidian.app/Contents/Resources/obsidian.asar';
}

// An asar file is a length-prefixed JSON index, then the files back to back.
function readAppCss(path) {
	const asar = readFileSync(path);
	const index = JSON.parse(asar.toString('utf8', 16, 16 + asar.readUInt32LE(12)));
	const { offset, size } = index.files['app.css'];
	const start = 8 + asar.readUInt32LE(4) + Number(offset);
	return asar.toString('utf8', start, start + size);
}

const source = process.argv[2] ?? newestInstalled();
const names = new Set([...readAppCss(source).matchAll(/[{;\s](--[\w-]+)\s*:/g)].map((match) => match[1]));
writeFileSync(LIST, [...names].sort().join('\n') + '\n');
console.log(`Wrote ${names.size} variable names from ${source}.`);
