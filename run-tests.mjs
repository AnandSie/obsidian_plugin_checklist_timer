import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { spawnSync } from 'child_process';

// Node's `--test` glob support for CLI file arguments isn't consistent across
// the Node versions in CI (20.x doesn't support it the way 22.x/24.x do), so
// discover test files ourselves and pass them as explicit arguments instead.
function findTestFiles(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			files.push(...findTestFiles(path));
		} else if (/\.test\.(ts|mjs)$/.test(entry.name)) {
			files.push(path);
		}
	}
	return files;
}

// A worktree's node_modules can be older than its lockfile. A test file whose
// package is missing then fails to load, which reads like a failing test.
function outdatedPackages() {
	const installedLock = join('node_modules', '.package-lock.json');
	if (!existsSync(installedLock)) return ['node_modules'];
	const packagesIn = (path) => JSON.parse(readFileSync(path, 'utf8')).packages;
	const locked = packagesIn('package-lock.json');
	const installed = packagesIn(installedLock);
	return Object.keys(locked).filter((path) => {
		if (path === '') return false; // this project itself
		// Packages for another platform are in the lockfile but not installed.
		if (!installed[path]) return !locked[path].optional;
		return installed[path].version !== locked[path].version;
	});
}

const outdated = outdatedPackages();
if (outdated.length > 0) {
	const more = outdated.length > 5 ? ` and ${outdated.length - 5} more` : '';
	console.error(`Missing or outdated: ${outdated.slice(0, 5).join(', ')}${more}. Run \`npm ci\` first.`);
	process.exit(1);
}

const testFiles = ['src', 'obsidian-review'].flatMap(findTestFiles);
const result = spawnSync('node', ['--import', 'tsx', '--test', ...testFiles], {
	stdio: 'inherit',
});
process.exit(result.status ?? 1);
