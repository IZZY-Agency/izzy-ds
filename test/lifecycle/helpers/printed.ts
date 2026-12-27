// PR #21 fix round 2d: the pinned izzy-ds the apply engine prints in its ways out (cliCommand) for a test repo with no
// local install at this version. Codex re-check 4 T3-10 (ruling, option a): always the neutral npx form, through the
// code's own neutralNpx: `npx --prefix=/ izzy-ds@<kitVersion> --root <the real root>`, quoted for the shell the code
// prints for. The follow helper maps it back to the test's CLI.
import { realpathSync } from 'node:fs';
import { kitVersion, neutralNpx } from '../../../src/lifecycle/package.js';
import { printShell, psWord, shellWord } from '../../../src/lifecycle/shell.js';

/** An argument of a printed setup retry that a POSIX shell takes as it is (`en,fr`, `a=b`), as this host's reader gets it (issue #154). */
export const hostWord = (word: string): string => (printShell() === 'posix' ? word : psWord(word));

/** The printed fallback for the project at `root` (any spelling of it; the real path is named). */
export const cliAt = (root: string): string => neutralNpx(kitVersion(), realpathSync.native(root), printShell());
// Codex review A2-1: the form a way out run as another uid (`sudo …`, `… as uid <n>`) prints: never the checkout's own
// executable, and npm told to look for the local project at `/`, so a matching install in the checkout isn't run.
// Codex re-check R2-1: it starts in `/` (env -C /), so npm puts no node_modules/.bin of the reader's folder on PATH, and
// names the project root (`root`, as its real path), which `/` isn't.
export const pinned = (root: string): string => `env -C / npx --prefix=/ izzy-ds@${kitVersion()} --root ${shellWord(realpathSync.native(root))}`;
// pinned2: the form a stored text (a check finding's message, a unit's detail, a build error before the terminal rewrites
// it) names izzy-ds in for a test repo with no local install: cliCommand's npx fallback, no checkout path.
export const STORED_CLI = `npx izzy-ds@${kitVersion()}`;

/** The end of the refusal of a manifest that is no regular file (issue #223): what to do without the file to restore. */
export const WITHOUT_MANIFEST = "; if you can't restore it, remove it and run the same command, which names the copy from before a stopped apply";
