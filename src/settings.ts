import { App, PluginSettingTab, Setting, SettingDefinitionItem } from 'obsidian';
import ChecklistTimerPlugin from './main';
import { ChecklistTimerSettings, DEFAULT_SETTINGS, StepNotices } from './settings-schema';
import { TimeFormat } from './utils/format';

export type { ChecklistTimerSettings };
export { DEFAULT_SETTINGS };

export class ChecklistTimerSettingTab extends PluginSettingTab {
	plugin: ChecklistTimerPlugin;

	constructor(app: App, plugin: ChecklistTimerPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	// Declarative settings API (Obsidian 1.13.0+): makes these settings show
	// up in Obsidian's settings search. minAppVersion is below 1.13.0, so
	// display() below stays as the fallback renderer for older Obsidian —
	// this plugin supports both ("Path B" dual support) rather than raising
	// the floor just for this.
	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				name: 'Checklist tag',
				desc: 'A list shows in the checklist sidebar when the line right above it contains this tag. A list with the timed checklist tag shows there too.',
				control: {
					type: 'text',
					key: 'checklistTag',
					placeholder: DEFAULT_SETTINGS.checklistTag,
				},
			},
			{
				name: 'Show completed checklists',
				desc: 'Keep a checklist in the checklist sidebar once every step is checked. When off, it disappears from the sidebar until a step is unchecked.',
				control: {
					type: 'toggle',
					key: 'showCompletedChecklists',
				},
			},
			{
				name: 'Step notices',
				desc: "Notices for a run starting, each step's time, a target time passing, pause and resume. The checklist sidebar shows the same, so by default they only appear while it isn't on screen. The finish notice and warnings always appear.",
				control: {
					type: 'dropdown',
					key: 'stepNotices',
					options: {
						'sidebar-hidden': 'When the sidebar is hidden',
						always: 'Always',
						never: 'Never',
					},
				},
			},
			{
				name: 'Timed checklist tag',
				desc: 'A checklist is timed when the line right above it contains this tag.',
				control: {
					type: 'text',
					key: 'timedTag',
					placeholder: DEFAULT_SETTINGS.timedTag,
				},
			},
			{
				name: 'Start item tag',
				desc: "Within a timed checklist, the item whose text contains this tag starts the timer. If no item has it, the checklist's first item starts it instead.",
				control: {
					type: 'text',
					key: 'startTag',
					placeholder: DEFAULT_SETTINGS.startTag,
				},
			},
			{
				name: 'Target time tag',
				desc: 'On the line right above a timed checklist, this tag with a time after it sets how long a run should take at most, like #target/15m or #target/1h30m.',
				control: {
					type: 'text',
					key: 'targetTag',
					placeholder: DEFAULT_SETTINGS.targetTag,
				},
			},
			{
				name: 'Auto-switch between checklists',
				desc: 'If you start a new timed checklist while another is still running, automatically stop the first (saving what it had timed so far) and start the new one. Turn this off to block the new checklist instead, leaving the first one running.',
				control: {
					type: 'toggle',
					key: 'autoSwitchSessions',
				},
			},
			{
				name: 'Output folder',
				desc: 'Vault-relative folder for timing notes. Leave empty for vault root.',
				control: {
					type: 'text',
					key: 'outputFolder',
					placeholder: '',
				},
			},
			{
				name: 'Filename template',
				desc: 'Supports {{date}}, {{title}} (the checklist\'s full name) and {{list}} (only its list name, or the note\'s name if it has none).',
				control: {
					type: 'text',
					key: 'filenameTemplate',
					placeholder: '{{date}} {{title}} timing',
				},
			},
			{
				name: 'Reset checklist when finished',
				desc: 'Automatically uncheck every item once a checklist is finished, so it’s ready to use again — handy for recurring processes like a weekly review. A checklist is finished when every item is checked, or when a timed run reaches its last item. Stopping a run early doesn’t reset it.',
				control: {
					type: 'toggle',
					key: 'resetOnCompletion',
				},
			},
			{
				name: 'Show active task timer',
				desc: 'Show the currently timed item and its elapsed time in the status bar.',
				control: {
					type: 'toggle',
					key: 'showActiveTaskTimer',
				},
			},
			{
				name: 'Active task timer format',
				desc: 'Time format for the status bar elapsed time.',
				control: {
					type: 'dropdown',
					key: 'activeTaskTimerFormat',
					options: {
						'mm:ss': 'mm:ss',
						'hh:mm': 'hh:mm',
						'hh:mm:ss': 'hh:mm:ss',
					},
				},
			},
			{
				name: 'Overwrite existing file',
				desc: 'If a file already exists at the output path — any file, not just one this plugin previously wrote — replace its contents entirely. When off (the default), the new note gets a number after its name instead, so no run is lost.',
				control: {
					type: 'toggle',
					key: 'overwriteExistingFile',
				},
			},
			{
				name: 'Reading view bar chart',
				desc: 'Show a small rendered bar next to each timed item, sized relative to the slowest item, when the output note is viewed in Reading view. Reading view only — it does not appear in Live Preview or Source mode.',
				control: {
					type: 'toggle',
					key: 'showReadingViewBarChart',
				},
			},
			{
				name: 'Auto-open output note',
				desc: 'When a timed checklist finishes (completed or stopped early), automatically open the output note instead of only linking to it from the finish notice.',
				control: {
					type: 'toggle',
					key: 'autoOpenOutputNote',
				},
			},
			{
				name: 'Update summary after each step',
				desc: "Keep the run note's totals, longest step and slowest-first list up to date after every step, so a run that never finishes still has them. Turn off to fill them in only when the run ends.",
				control: {
					type: 'toggle',
					key: 'updateSummaryEachStep',
				},
			},
		];
	}

	// The default PluginSettingTab#setControlValue writes the raw control
	// value straight to this.plugin.settings and doesn't know to trim input,
	// fall back to a default on empty, or notify SessionManager of the
	// change — all of which the imperative onChange handlers below do. Route
	// declarative-path writes through the same logic and through
	// plugin.saveSettings() so both paths behave identically.
	setControlValue(key: string, value: unknown): void | Promise<void> {
		switch (key) {
			case 'checklistTag':
				this.plugin.settings.checklistTag = (value as string).trim() || DEFAULT_SETTINGS.checklistTag;
				break;
			case 'showCompletedChecklists':
				this.plugin.settings.showCompletedChecklists = value as boolean;
				break;
			case 'stepNotices':
				this.plugin.settings.stepNotices = value as StepNotices;
				break;
			case 'timedTag':
				this.plugin.settings.timedTag = (value as string).trim() || DEFAULT_SETTINGS.timedTag;
				break;
			case 'startTag':
				this.plugin.settings.startTag = (value as string).trim() || DEFAULT_SETTINGS.startTag;
				break;
			case 'targetTag':
				this.plugin.settings.targetTag = (value as string).trim() || DEFAULT_SETTINGS.targetTag;
				break;
			case 'autoSwitchSessions':
				this.plugin.settings.autoSwitchSessions = value as boolean;
				break;
			case 'outputFolder':
				this.plugin.settings.outputFolder = (value as string).trim();
				break;
			case 'filenameTemplate':
				this.plugin.settings.filenameTemplate =
					(value as string).trim() || DEFAULT_SETTINGS.filenameTemplate;
				break;
			case 'resetOnCompletion':
				this.plugin.settings.resetOnCompletion = value as boolean;
				break;
			case 'showActiveTaskTimer':
				this.plugin.settings.showActiveTaskTimer = value as boolean;
				break;
			case 'activeTaskTimerFormat':
				this.plugin.settings.activeTaskTimerFormat = value as TimeFormat;
				break;
			case 'overwriteExistingFile':
				this.plugin.settings.overwriteExistingFile = value as boolean;
				break;
			case 'showReadingViewBarChart':
				this.plugin.settings.showReadingViewBarChart = value as boolean;
				break;
			case 'autoOpenOutputNote':
				this.plugin.settings.autoOpenOutputNote = value as boolean;
				break;
			case 'updateSummaryEachStep':
				this.plugin.settings.updateSummaryEachStep = value as boolean;
				break;
		}
		return this.plugin.saveSettings();
	}

	// @deprecated Fallback renderer for Obsidian versions older than 1.13.0.
	// Bypassed automatically once the host app supports
	// getSettingDefinitions() above; see the comment on that method.
	display(): void {
		const { containerEl } = this;

		containerEl.empty();

		new Setting(containerEl)
			.setName('Checklist tag')
			.setDesc(
				'A list shows in the checklist sidebar when the line right above it contains this tag. A list with the timed checklist tag shows there too.',
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.checklistTag)
					.setValue(this.plugin.settings.checklistTag)
					.onChange(async (value) => {
						this.plugin.settings.checklistTag = value.trim() || DEFAULT_SETTINGS.checklistTag;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Show completed checklists')
			.setDesc(
				'Keep a checklist in the checklist sidebar once every step is checked. When off, it disappears from the sidebar until a step is unchecked.',
			)
			.addToggle((toggle) =>
				toggle.setValue(this.plugin.settings.showCompletedChecklists).onChange(async (value) => {
					this.plugin.settings.showCompletedChecklists = value;
					await this.plugin.saveSettings();
				}),
			);

		new Setting(containerEl)
			.setName('Step notices')
			.setDesc(
				"Notices for a run starting, each step's time, a target time passing, pause and resume. The checklist sidebar shows the same, so by default they only appear while it isn't on screen. The finish notice and warnings always appear.",
			)
			.addDropdown((dropdown) =>
				dropdown
					.addOption('sidebar-hidden', 'When the sidebar is hidden')
					.addOption('always', 'Always')
					.addOption('never', 'Never')
					.setValue(this.plugin.settings.stepNotices)
					.onChange(async (value) => {
						this.plugin.settings.stepNotices = value as StepNotices;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Timed checklist tag')
			.setDesc('A checklist is timed when the line right above it contains this tag.')
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.timedTag)
					.setValue(this.plugin.settings.timedTag)
					.onChange(async (value) => {
						this.plugin.settings.timedTag = value.trim() || DEFAULT_SETTINGS.timedTag;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Start item tag')
			.setDesc(
				"Within a timed checklist, the item whose text contains this tag starts the timer. If no item has it, the checklist's first item starts it instead.",
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.startTag)
					.setValue(this.plugin.settings.startTag)
					.onChange(async (value) => {
						this.plugin.settings.startTag = value.trim() || DEFAULT_SETTINGS.startTag;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Target time tag')
			.setDesc(
				'On the line right above a timed checklist, this tag with a time after it sets how long a run should take at most, like #target/15m or #target/1h30m.',
			)
			.addText((text) =>
				text
					.setPlaceholder(DEFAULT_SETTINGS.targetTag)
					.setValue(this.plugin.settings.targetTag)
					.onChange(async (value) => {
						this.plugin.settings.targetTag = value.trim() || DEFAULT_SETTINGS.targetTag;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Auto-switch between checklists')
			.setDesc(
				'If you start a new timed checklist while another is still running, automatically stop the first (saving what it had timed so far) and start the new one. Turn this off to block the new checklist instead, leaving the first one running.',
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoSwitchSessions)
					.onChange(async (value) => {
						this.plugin.settings.autoSwitchSessions = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Output folder')
			.setDesc('Vault-relative folder for timing notes. Leave empty for vault root.')
			.addText((text) =>
				text
					.setPlaceholder('')
					.setValue(this.plugin.settings.outputFolder)
					.onChange(async (value) => {
						this.plugin.settings.outputFolder = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Filename template')
			.setDesc('Supports {{date}}, {{title}} (the checklist\'s full name) and {{list}} (only its list name, or the note\'s name if it has none).')
			.addText((text) =>
				text
					.setPlaceholder('{{date}} {{title}} timing')
					.setValue(this.plugin.settings.filenameTemplate)
					.onChange(async (value) => {
						this.plugin.settings.filenameTemplate =
							value.trim() || '{{date}} {{title}} timing';
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Reset checklist when finished')
			.setDesc(
				'Automatically uncheck every item once a checklist is finished, so it’s ready to use again — handy for recurring processes like a weekly review. A checklist is finished when every item is checked, or when a timed run reaches its last item. Stopping a run early doesn’t reset it.',
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.resetOnCompletion)
					.onChange(async (value) => {
						this.plugin.settings.resetOnCompletion = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Show active task timer')
			.setDesc('Show the currently timed item and its elapsed time in the status bar.')
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showActiveTaskTimer)
					.onChange(async (value) => {
						this.plugin.settings.showActiveTaskTimer = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Active task timer format')
			.setDesc('Time format for the status bar elapsed time.')
			.addDropdown((dropdown) =>
				dropdown
					.addOption('mm:ss', 'mm:ss')
					.addOption('hh:mm', 'hh:mm')
					.addOption('hh:mm:ss', 'hh:mm:ss')
					.setValue(this.plugin.settings.activeTaskTimerFormat)
					.onChange(async (value) => {
						this.plugin.settings.activeTaskTimerFormat = value as TimeFormat;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Overwrite existing file')
			.setDesc(
				'If a file already exists at the output path — any file, not just one this plugin previously wrote — replace its contents entirely. When off (the default), the new note gets a number after its name instead, so no run is lost.',
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.overwriteExistingFile)
					.onChange(async (value) => {
						this.plugin.settings.overwriteExistingFile = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Reading view bar chart')
			.setDesc(
				'Show a small rendered bar next to each timed item, sized relative to the slowest item, when the output note is viewed in Reading view. Reading view only — it does not appear in Live Preview or Source mode.',
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showReadingViewBarChart)
					.onChange(async (value) => {
						this.plugin.settings.showReadingViewBarChart = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Auto-open output note')
			.setDesc(
				'When a timed checklist finishes (completed or stopped early), automatically open the output note instead of only linking to it from the finish notice.',
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.autoOpenOutputNote)
					.onChange(async (value) => {
						this.plugin.settings.autoOpenOutputNote = value;
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Update summary after each step')
			.setDesc(
				"Keep the run note's totals, longest step and slowest-first list up to date after every step, so a run that never finishes still has them. Turn off to fill them in only when the run ends.",
			)
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.updateSummaryEachStep)
					.onChange(async (value) => {
						this.plugin.settings.updateSummaryEachStep = value;
						await this.plugin.saveSettings();
					}),
			);
	}
}
