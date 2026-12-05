// The plugin's per-edit hook (hooks.json): node <this file> <the project's izzy-ds command> hook …
// The plugin is on in every project. Where the project has no izzy-ds (no file at the path hooks.json passes) this
// prints nothing and exits 0. Where the file is there it takes over: its exit code, stdout and stderr are its own,
// those of a broken install included. Nothing else is looked for: no folder above, no module lookup, no variable.
import { statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const command = process.argv[2];
if (statSync(command, { throwIfNoEntry: false })) {
  process.argv.splice(1, 1); // argv as `node <command> hook …` has it
  await import(pathToFileURL(command).href);
}
