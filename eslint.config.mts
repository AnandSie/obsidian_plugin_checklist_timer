import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';

export default defineConfig(
	globalIgnores([
		'node_modules',
		'dist',
		'esbuild.config.mjs',
		'version-bump.mjs',
		'run-tests.mjs',
		'install-vault.mjs',
		'scripts',
		'obsidian-review',
		'versions.json',
		'main.js',
		'package.json',
		'package-lock.json',
		'tsconfig.json',
	]),
	{
		languageOptions: {
			globals: {
				...globals.browser,
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mts', 'manifest.json'],
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json'],
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		// Strings sentence case can't apply to: the time-format dropdown labels,
		// and the bar chart description, which names Obsidian's view modes.
		// Configured here because the preset forbids inline disables of this
		// rule. Overriding replaces the preset's options, so its
		// enforceCamelCaseLower is restated.
		rules: {
			'obsidianmd/ui/sentence-case': [
				'warn',
				{
					enforceCamelCaseLower: true,
					ignoreRegex: [
						'^(mm:ss|hh:mm|hh:mm:ss)$',
						'^Show a small rendered bar next to each timed item, .* Live Preview or Source mode\\.$',
					],
				},
			],
		},
	},
	{
		// node:test's describe()/it() are fire-and-forget registration calls by
		// design, and test doubles legitimately cast plain objects to TFile.
		files: ['**/*.test.ts'],
		rules: {
			'@typescript-eslint/no-floating-promises': 'off',
			'obsidianmd/no-tfile-tfolder-cast': 'off',
		},
	},
);
