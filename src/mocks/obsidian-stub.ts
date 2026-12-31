// Stands in for the parts of Obsidian the checklist sidebar uses, so it can be
// tested without the app: obsidian-dom.ts makes `import ... from 'obsidian'`
// resolve here. Only what the sidebar touches is implemented.

type Options = { cls?: string; text?: string; type?: string; attr?: Record<string, string> };

function make(tag: string, options: Options = {}): HTMLElement {
	const el = document.createElement(tag);
	if (options.cls) el.className = options.cls;
	if (options.text !== undefined) el.textContent = options.text;
	if (options.type) el.setAttribute('type', options.type);
	for (const [name, value] of Object.entries(options.attr ?? {})) el.setAttribute(name, value);
	return el;
}

// The helpers Obsidian adds to every element, and its global createDiv.
export function installDomHelpers(prototype: object, globals: object): void {
	Object.assign(globals, { createDiv: (options?: Options) => make('div', options) });
	Object.assign(prototype, {
		createEl(this: HTMLElement, tag: string, options?: Options) {
			return this.appendChild(make(tag, options));
		},
		createDiv(this: HTMLElement, options?: Options) {
			return this.appendChild(make('div', options));
		},
		createSpan(this: HTMLElement, options?: Options) {
			return this.appendChild(make('span', options));
		},
		empty(this: HTMLElement) {
			this.replaceChildren();
		},
		setText(this: HTMLElement, text: string) {
			this.textContent = text;
		},
		addClass(this: HTMLElement, cls: string) {
			this.classList.add(cls);
		},
		removeClass(this: HTMLElement, cls: string) {
			this.classList.remove(cls);
		},
		hasClass(this: HTMLElement, cls: string) {
			return this.classList.contains(cls);
		},
		toggleClass(this: HTMLElement, cls: string, on: boolean) {
			this.classList.toggle(cls, on);
		},
		show(this: HTMLElement) {
			this.hidden = false;
		},
		hide(this: HTMLElement) {
			this.hidden = true;
		},
	});
}

export class Component {
	private children: Component[] = [];

	addChild<T extends Component>(child: T): T {
		this.children.push(child);
		return child;
	}

	removeChild<T extends Component>(child: T): T {
		this.children = this.children.filter((other) => other !== child);
		child.unload();
		return child;
	}

	unload(): void {
		for (const child of this.children.splice(0)) child.unload();
	}

	registerEvent(): void {}

	registerDomEvent(
		el: HTMLElement,
		type: string,
		callback: (evt: Event) => void,
		options?: AddEventListenerOptions,
	): void {
		el.addEventListener(type, callback, options);
	}
}

export class ItemView extends Component {
	app: unknown;
	containerEl = make('div');
	contentEl = this.containerEl.appendChild(make('div'));

	constructor(leaf: { app: unknown }) {
		super();
		this.app = leaf.app;
	}
}

// What a Dataview inline query (`= name`) shows, by name. A test changes it to
// stand for a query whose result changed.
export const queryResults = new Map<string, string>();

// Renders the two things the tests need: links and Dataview inline queries. As
// with Dataview's own `= ...` queries, a result is filled in once and never
// updated in an element that is already drawn.
export const MarkdownRenderer = {
	async render(_app: unknown, text: string, el: HTMLElement): Promise<void> {
		// Obsidian fills the element in later, not during the call.
		await Promise.resolve();
		const paragraph = el.appendChild(make('p'));
		for (const part of text.split(/(\[\[.+?\]\]|`= .+?`)/)) {
			const link = /^\[\[(.+)\]\]$/.exec(part)?.[1];
			const query = /^`= (.+)`$/.exec(part)?.[1];
			if (link) {
				paragraph.append(make('a', { cls: 'internal-link', text: link, attr: { 'data-href': link } }));
			} else if (query) {
				paragraph.append(make('span', { text: queryResults.get(query) ?? '-' }));
			} else {
				paragraph.append(part);
			}
		}
	},
};

export class TFile {
	path = '';
	basename = '';
}

export class MarkdownView {}

export class Notice {}

export const Keymap = { isModEvent: () => false };

export const debounce = (callback: () => void) => callback;

export function setIcon(el: HTMLElement, icon: string): void {
	el.dataset.icon = icon;
}
