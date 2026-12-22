// Installs this checkout's build into the dev vault: `npm run vault`.
//
// Copies main.js, manifest.json and styles.css into the vault's plugin
// folder, so any checkout (a worktree included) can be tested in Obsidian
// without writing into another checkout. The plugin folder must be a real
// folder for that: when it is still a symlink to a checkout, it is turned
// into one first, keeping the plugin's settings (data.json).
//
// Target: $OBSIDIAN_PLUGIN_DIR, else ~/ObsidianDev/.obsidian/plugins/checklist-timer.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readlinkSync, unlinkSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join, resolve } from 'path';

const FILES = ['main.js', 'manifest.json', 'styles.css'];
const target =
	process.env.OBSIDIAN_PLUGIN_DIR ?? join(homedir(), 'ObsidianDev', '.obsidian', 'plugins', 'checklist-timer');

if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
	const linked = resolve(join(target, '..'), readlinkSync(target));
	unlinkSync(target); // removes only the link; the checkout it points to is untouched
	mkdirSync(target);
	const settings = join(linked, 'data.json');
	if (existsSync(settings)) copyFileSync(settings, join(target, 'data.json'));
	console.log(`Replaced the symlink to ${linked} with a real folder, keeping data.json.`);
}

mkdirSync(target, { recursive: true });
for (const file of FILES) {
	if (!existsSync(file)) {
		console.error(`${file} is missing: run npm run build first.`);
		process.exit(1);
	}
	copyFileSync(file, join(target, file));
}
// The Hot-Reload plugin only reloads plugin folders that hold .git or .hotreload.
writeFileSync(join(target, '.hotreload'), '');

console.log(`Installed ${FILES.join(', ')} from ${process.cwd()} into ${target}.`);
