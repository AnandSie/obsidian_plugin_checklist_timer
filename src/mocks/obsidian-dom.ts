import { register } from 'node:module';
import { Window } from 'happy-dom';
import { installDomHelpers } from './obsidian-stub';

// Import this first in a test that draws a view, then load the view itself with
// `await import(...)`: a plain import would run before the setup below. The
// `obsidian` package holds only types, so importing it for real fails.
//
// In a folder named mocks because Obsidian's review skips that name. It would
// otherwise ask for `window` and `createEl`, which these files are here to make.

const window = new Window();
Object.assign(globalThis, { window, document: window.document });
installDomHelpers(window.HTMLElement.prototype, globalThis);

const stub = new URL('./obsidian-stub.ts', import.meta.url).href;
const hooks = `export const resolve = (specifier, context, next) =>
	next(specifier === 'obsidian' ? ${JSON.stringify(stub)} : specifier, context);`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);
