// The running izzy-ds package's version, and the pinned command prefix every printed next step uses (Global
// Constraints, "Printed commands"): the project's own install when it is at the running version, else an exact npx.
import { constants, readFileSync } from 'node:fs';
import { access, lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { packageRoot } from '../core/package-root.js';
import { GitError } from '../check/git.js';
import { projectRoot } from '../cli/project-root.js';
import { ConfigError } from '../core/config.js';
import { readTextHeadSafe, readTextSafe } from '../core/safe-fs.js';
import { escapeControls as escapeLine } from './plan/diff.js';
import { printShell, printedExe, printedWord, shellWord, type PrintShell } from './shell.js';

// An exact version, SemVer 2.0.0 exactly (semver.org, its own suggested regular expression): no leading zero in a core
// number or in a numeric prerelease identifier, so `01.2.3` and `1.2.3-01` are refused. What `npx izzy-ds@<v>` pins, so a
// range or tag never reaches a printed command; the one validator of every kit or tool version izzy-ds checks (Codex
// review, cross item c/7: kitVersion, the devDependency pin, the impeccable record, the packageManager field).
export const EXACT_VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
// The longest version a record holds, so a planted value stays short.
export const MAX_SEMVER = 64;
/** True for a strict SemVer 2.0.0 version (EXACT_VERSION) of at most MAX_SEMVER characters. */
export const isStrictSemver = (v: string): boolean => v.length <= MAX_SEMVER && EXACT_VERSION.test(v);

/** The `version` in `<pkgRoot>/package.json`; `pkgRoot` defaults to Plan 0's `packageRoot()`. */
export function kitVersion(pkgRoot: string = packageRoot()): string {
  const file = path.join(pkgRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8')) as { name?: unknown; version?: unknown } | null;
  if (pkg?.name !== 'izzy-ds') throw new Error(`${file} is not the izzy-ds package (name ${JSON.stringify(pkg?.name)})`);
  if (typeof pkg.version !== 'string' || !EXACT_VERSION.test(pkg.version)) {
    throw new Error(`${file}: version ${JSON.stringify(pkg.version)} is not an exact semver version`);
  }
  return pkg.version;
}

/**
 * The project-installed binary under `packageDir`, as one shell word a shell at the repo root runs (shellWord: a path
 * outside `[A-Za-z0-9@+._/-]` is quoted, though every lifecycle command gates packageDir through detect's safePackageDir
 * before it prints one).
 */
export function localCli(packageDir: string): string {
  return shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `${packageDir}/node_modules/.bin/izzy-ds`);
}

// What a wrapper launcher may be: a short script (npm's cmd-shim and pnpm's shell wrappers are a few hundred bytes).
const MAX_WRAPPER = 64 * 1024;
const realOr = (p: string) => realpath(p).catch(() => path.resolve(p));

/**
 * True when the launcher localCli (or printedCli's absolute form) runs is there and runs the installed izzy-ds package's
 * `bin` script (PR #21 review, Codex A3-11, re-check R3-9): that script is a file, and the launcher,
 * `<packageDir>/node_modules/.bin/izzy-ds` (`izzy-ds.cmd` on Windows, as npm, pnpm and Yarn write it there), is
 * - on POSIX, executable by this user (a copied install can keep both files and lose the execute bit), and either a link
 *   to that very script (npm, Yarn) or a wrapper script that names it (pnpm); a link to another file is a stale launcher;
 * - on Windows, a wrapper that names the script (npm's and pnpm's cmd-shim).
 * A wrapper names the script as `izzy-ds/<bin>`, with either slash, within its first MAX_WRAPPER bytes.
 */
export async function launcherRuns(root: string, packageDir: string, platform: NodeJS.Platform = process.platform): Promise<boolean> {
  const dirParts = packageDir === '.' ? [] : packageDir.split('/');
  const modules = path.join(root, ...dirParts, 'node_modules');
  const isFile = (p: string) => stat(p).then((st) => st.isFile(), () => false);
  const rel = [...dirParts, 'node_modules', 'izzy-ds', 'package.json'].join('/');
  let bin: unknown;
  try {
    bin = (JSON.parse(await readTextSafe(root, rel)) as { bin?: unknown } | null)?.bin;
  } catch {
    return false;
  }
  const script = typeof bin === 'string' ? bin : bin !== null && typeof bin === 'object' && Object.hasOwn(bin, 'izzy-ds') ? (bin as Record<string, unknown>)['izzy-ds'] : undefined;
  if (typeof script !== 'string' || script === '' || path.isAbsolute(script) || /^[A-Za-z]:/.test(script)) return false;
  const parts = script.split(/[\\/]/).filter((p) => p !== '' && p !== '.');
  if (parts.length === 0 || parts.includes('..')) return false;
  const target = path.join(modules, 'izzy-ds', ...parts);
  if (!(await isFile(target))) return false;
  const name = platform === 'win32' ? 'izzy-ds.cmd' : 'izzy-ds';
  const launcher = path.join(modules, '.bin', name);
  if (!(await isFile(launcher))) return false;
  if (platform !== 'win32') {
    if (!(await access(launcher, constants.X_OK).then(() => true, () => false))) return false;
    if ((await lstat(launcher)).isSymbolicLink()) return (await realOr(launcher)) === (await realOr(target));
  }
  let head: string;
  try {
    head = await readTextHeadSafe(root, [...dirParts, 'node_modules', '.bin', name].join('/'), MAX_WRAPPER);
  } catch {
    return false; // a launcher that can't be read as a plain file in the checkout: nothing izzy-ds can vouch for
  }
  return wrapperReaches(head, path.join(modules, '.bin'), target);
}

// The shell words of `code` (a wrapper's text, its backslashes already turned to `/`), each kept as written, quotes
// included; `;`, `&`, `|`, `(`, `)`, `<`, `>` and white space end a word. Null when a quote, a backtick or a `$(` never
// closes: such a text isn't read in full.
export function shellWords(code: string): string[] | null {
  const words: string[] = [];
  let i = 0;
  // the end of the quoted, backticked or `$(`-opened part starting at `at`, or -1
  const close = (at: number): number => {
    const c = code[at]!;
    if (c === "'") {
      const end = code.indexOf("'", at + 1);
      return end === -1 ? -1 : end + 1;
    }
    if (c === '`') {
      const end = code.indexOf('`', at + 1);
      return end === -1 ? -1 : end + 1;
    }
    if (c === '"') {
      let k = at + 1;
      while (k < code.length && code[k] !== '"') {
        if (code[k] === '$' && code[k + 1] === '(') {
          k = close(k);
          if (k === -1) return -1;
        } else if (code[k] === '`') {
          k = close(k);
          if (k === -1) return -1;
        } else k++;
      }
      return k >= code.length ? -1 : k + 1;
    }
    // `$(`: to its matching `)`, quotes and nested `$(` inside kept whole
    let k = at + 2;
    let depth = 1;
    while (k < code.length) {
      const d = code[k]!;
      if (d === "'" || d === '"' || d === '`') {
        k = close(k);
        if (k === -1) return -1;
      } else if (d === '$' && code[k + 1] === '(') {
        k = close(k);
        if (k === -1) return -1;
      } else {
        if (d === '(') depth++;
        if (d === ')' && --depth === 0) return k + 1;
        k++;
      }
    }
    return -1;
  };
  while (i < code.length) {
    if (/[\s;&|()<>]/.test(code[i]!)) {
      i++;
      continue;
    }
    const start = i;
    while (i < code.length && !/[\s;&|()<>]/.test(code[i]!)) {
      const c = code[i]!;
      if (c === "'" || c === '"' || c === '`' || (c === '$' && code[i + 1] === '(')) {
        i = close(i);
        if (i === -1) return null;
      } else i++;
    }
    words.push(code.slice(start, i));
  }
  return words;
}

// Codex re-check 3 S3-7. Invariant: a wrapper launcher counts only when every path in it that ends in the package's bin
// (`…izzy-ds/<bin>`, either slash) resolves, from the `.bin` folder its `$basedir` / `%~dp0` / `%dp0%` stands for, to the
// real path of the installed bin script itself; at least one must. A stale wrapper into an old virtual-store copy
// (`$basedir/../.pnpm/izzy-ds@<old>/node_modules/izzy-ds/<bin>`) ends the same way but reaches another file: refused.
async function wrapperReaches(head: string, binDir: string, target: string): Promise<boolean> {
  const want = await realOr(target);
  const suffix = `izzy-ds/${path.relative(path.join(binDir, '..', 'izzy-ds'), target).split(path.sep).join('/')}`;
  // T3-11. Invariant: only the script's own lines count: a comment line (`#`, `REM`, `::`) is metadata and never names the
  // bin; and a base-dir variable stands for the `.bin` folder only when the script assigns it (`basedir=…`, `SET dp0=…`),
  // `%~dp0` being the batch shell's own. A path through an unassigned variable reaches nothing.
  const lines = head.replaceAll('\\', '/').split(/\r?\n/).filter((l) => !/^\s*(?:#|rem(?:\s|$)|::)/i.test(l));
  const code = lines.join('\n');
  // Issue #27 (U3-4): and only when no assignment on its way from the wrapper's own location names a folder outright. Every
  // assignment of it, wherever it stands (pnpm 12 assigns in `case` branches), and of each variable it reads in turn, must
  // read `$0`, the batch shell's `%~dp0`, or another variable (npm's `basedir=$(dirname "$(echo "$0" | …)")`, its Cygwin
  // `basedir=\`cygpath -w "$basedir"\``, pnpm's `link="$0"` … `basedir=$link`, `SET dp0=%~dp0`). A stale wrapper assigning
  // an old install's folder (`basedir=/old/node_modules/.bin`) is refused. Limit: variables that only read each other, with
  // no `$0` anywhere, are not refused here; the path check below still requires the bin they lead to.
  // Review 1 L06. Invariant: every assignment is found, whatever shares its line: the code is split into shell words
  // (quotes, `$(…)` and backticks kept whole), and each word that starts `<name>=` (a batch `SET` word too, quoted or
  // not) is one assignment, its value the rest of the word. A wrapper that doesn't split (an unclosed quote or `$(`)
  // is no launcher the kit reads in full, so it isn't one (the coordinator's ruling: anything else falls back).
  const words = shellWords(code);
  if (words === null) return false;
  const assignedValues = (name: string): string[] => {
    const at = new RegExp(`^"?${name}=`, 'i');
    return words.filter((w) => at.test(w)).map((w) => w.replace(at, ''));
  };
  const assigned = (name: string, seen: ReadonlySet<string> = new Set()): boolean => {
    const values = assignedValues(name);
    return (
      values.length > 0 &&
      values.every((v) => {
        if (/\$\{?0\b|%~dp0/i.test(v)) return true;
        const reads = [...v.matchAll(/\$\{?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g)].map((m) => (m[1] ?? m[2])!);
        return reads.length > 0 && reads.every((other) => other === name || seen.has(other) || assigned(other, new Set([...seen, name])));
      })
    );
  };
  // quotes dropped first: pnpm 12 writes `"$basedir_abs"/'../.pnpm/…/index.js'`, one word in two quoted parts
  const tokens = code.replace(/["'`]/g, '').split(/\s+/);
  const named = tokens.filter((t) => t.endsWith(suffix));
  if (named.length === 0) return false;
  const bin = binDir.split(path.sep).join('/');
  for (const t of named) {
    // the folder the wrapper stands in: `$basedir` (and pnpm's `$basedir_abs`, `$basedir_win`), cmd-shim's `%~dp0` and
    // `%dp0%`
    const m = /^(?:\$\{?(basedir(?:_abs|_win)?)\}?|%~dp0|%(dp0)%)(?=\/)/.exec(t);
    if (m !== null && m[1] !== undefined && !assigned(m[1])) return false;
    if (m !== null && m[2] !== undefined && !assigned(m[2])) return false;
    const based = m === null ? t : bin + t.slice(m[0].length);
    if (m === null && !path.isAbsolute(t)) return false; // a path relative to nothing the wrapper names
    if ((await realOr(path.resolve(based))) !== want) return false;
  }
  return true;
}

/**
 * The izzy-ds prefix for a printed command line: `localCli(packageDir)` when
 * `<root>/<packageDir>/node_modules/izzy-ds/package.json` exists, its version is `kitVersion(pkgRoot)` and its launcher
 * runs (launcherRuns; Codex review A3-11: a partial install leaves a manifest whose `.bin/izzy-ds` fails), otherwise
 * `npx izzy-ds@<kitVersion(pkgRoot)>`. Never an unversioned `npx izzy-ds`.
 */
export async function cliCommand(root: string, packageDir: string, pkgRoot?: string): Promise<string> {
  const version = kitVersion(pkgRoot);
  const installed = packageDir === '.' ? 'node_modules/izzy-ds/package.json' : `${packageDir}/node_modules/izzy-ds/package.json`;
  try {
    const pkg = JSON.parse(await readTextSafe(root, installed)) as { version?: unknown } | null;
    if (pkg?.version === version && (await launcherRuns(root, packageDir))) return localCli(packageDir);
  } catch {
    // Absent, unreadable, not JSON, or a packageDir that isn't a contained path: the local install can't be
    // confirmed at this version, so the pinned npx form is the one that runs the right code.
  }
  return `npx izzy-ds@${version}`;
}

// The project a bare izzy-ds command typed in `cwd` (no --root) works on, as a real path: the walk up to the nearest
// .izzy-ds/config.json (project-root.ts, as sync, apply and the other commands find it), and, as apply's applyRoot does when
// that walk finds no config, `cwd` itself when it holds a .izzy-ds folder (init's first plan). Null when the walk stops
// without one: such a command selects no project, so it can't act on the wrong one. Undefined when the walk fails some
// other way (git can't be run, say): which project a bare command reaches is unknown, so the printed one names its root.
async function implicitRoot(cwd: string): Promise<string | null | undefined> {
  try {
    return await realOr(await projectRoot(cwd, undefined));
  } catch (e) {
    if (!(e instanceof ConfigError) && !(e instanceof GitError)) return undefined;
    const here = await realOr(cwd);
    if (e instanceof ConfigError && (await lstat(path.join(here, '.izzy-ds')).then((st) => st.isDirectory(), () => false))) return here;
    return null;
  }
}

/**
 * True when a command printed to a shell in `cwd` must name `root` with --root (Codex review A1-9, A2-11, re-check R4-2):
 * the shell is in another folder, or a bare command typed there would work on another project (an unconfigured folder
 * below a configured one: apply's walk up finds the ancestor and could apply its pending plan). `cwd` undefined: the
 * reader is at the root (tests' IO).
 */
export async function namesRoot(root: string, cwd: string | undefined): Promise<boolean> {
  if (cwd === undefined) return false;
  const [real, here] = await Promise.all([realOr(root), realOr(cwd)]);
  if (here !== real) return true;
  const found = await implicitRoot(here);
  return found === undefined || (found !== null && found !== real);
}

/** ` --root <the real root>` for a command printed to a shell in `cwd` when namesRoot says it needs one, else ''. */
export async function rootFlag(root: string, cwd: string | undefined, shell: PrintShell = printShell()): Promise<string> {
  return (await namesRoot(root, cwd)) ? ` --root ${printedWord(await realOr(root), shell)}` : '';
}

/** `git` for a command printed to a shell in `cwd`, with `-C <the real root>` when namesRoot says the shell is elsewhere. */
export async function gitAt(root: string, cwd: string | undefined, shell: PrintShell = printShell()): Promise<string> {
  return (await namesRoot(root, cwd)) ? `git -C ${printedWord(await realOr(root), shell)}` : 'git';
}

// The project's own launcher under `base` (a root path, absolute or `.`) for `shell`: `.bin/izzy-ds` for a POSIX shell,
// `.bin\izzy-ds.cmd` for PowerShell (the launcher launcherRuns checks on Windows), as the first word of a command line.
function launcherAt(base: string, packageDir: string, shell: PrintShell): string {
  const dir = packageDir === '.' ? [] : packageDir.split('/');
  if (shell === 'posix') return printedExe(path.posix.join(base.split(path.sep).join('/'), ...dir, 'node_modules', '.bin', 'izzy-ds'), shell);
  const p = path.win32.join(base, ...dir, 'node_modules', '.bin', 'izzy-ds.cmd');
  return printedExe(base === '.' ? `.\\${p}` : p, shell);
}

/**
 * The izzy-ds prefix for a next step the developer runs from wherever they are (Codex review A1-9): cliCommand's form,
 * with the project's own install as an absolute path (`./node_modules/.bin` resolves only at the root, not from the
 * subfolder a command was run in), and, with `selectRoot`, `--root <the project root>` after it, so the step works on the
 * project it was planned for. Without that install, the neutral npx form (neutralNpx), which names the root itself. Quoted for `shell` (re-check
 * R1-10: PowerShell on Windows, with the `.cmd` launcher).
 */
export async function runnableCli(root: string, packageDir: string, pkgRoot?: string, opts: { selectRoot?: boolean; shell?: PrintShell } = {}): Promise<string> {
  const shell = opts.shell ?? printShell();
  const found = await cliCommand(root, packageDir, pkgRoot);
  const abs = path.resolve(root);
  if (found !== localCli(packageDir)) {
    // typed from anywhere: always the neutral pinned form (S1-7, S3-6, S4-10; ruling on T3-10)
    return neutralNpx(kitVersion(pkgRoot), await realOr(root), shell);
  }
  const bin = launcherAt(abs, packageDir, shell);
  return opts.selectRoot === true ? `${bin} --root ${printedWord(abs, shell)}` : bin;
}

// Codex re-check 3 S1-7, S3-6, S4-10, re-check 4 T3-10 (ruling, option a). Invariant: a printed npx fallback runs the
// pinned version from npm's cache or the registry, wherever it is typed. npm exec runs the local project's izzy-ds when
// its version matches (ledger codex/b/red/A2-1-npx-probe.txt), launcher broken or not, and it finds the local project
// from the folder the command is typed in, up, or one nested below where no check made at print time can see it. So the
// fallback is always printed as `npx --prefix=/ izzy-ds@<v> --root <the real root>`: npm then looks for the local
// project at `/`, and the shell's folder stays the command's, so the root is named. printedCli and runnableCli, the two
// forms a reader runs, both print it.
// Limit (T4-7, refuted as a defect): npm puts the typed folder's node_modules/.bin on PATH for every npx run, so a broken
// `node` there is reached by any printed form short of changing folder, and breaks every npm script in that checkout too.
/** The neutral pinned form, naming `realRoot`, quoted for `shell`. */
export const neutralNpx = (version: string, realRoot: string, shell: PrintShell): string => `npx --prefix=/ izzy-ds@${version} --root ${printedWord(realRoot, shell)}`;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * A next step a planner wrote with one of `plain` (the prefixes plan.next is written with: localCli's, as wire writes
 * the steps after its own install, and cliCommand's, e.g. `Then run <plain> init …`) as the reader runs it: each `plain`
 * that stands as a command word (at the start or after a space, followed by a space) becomes `printed`, in one pass, so
 * a `printed` that holds another `plain` is never rewritten again, and inserted as it is (re-check R4-15: no `$&`
 * expansion). Any other line is returned as it is. A `plain` inside an argument or a quoted value is that value's own text
 * and stays (argumentSpans, issue #154).
 */
export function asPrinted(step: string, plain: string | readonly string[], printed: string): string {
  const plains = (typeof plain === 'string' ? [plain] : [...plain]).filter((p) => p !== '' && p !== printed);
  if (plains.length === 0) return step;
  const alternatives = [...new Set(plains)].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  // issue #27 (U3-3): a command that already names its root (` --root ` right after it) is one the engine rendered: that
  // fragment is left as it is, and every other command in the same text is still rewritten
  const kept = argumentSpans(step);
  return step.replace(new RegExp(`(?<=^| )(?:${alternatives})(?= )(?! --root )`, 'g'), (m: string, at: number) => (inSpans(kept, at) ? m : printed));
}

// Review 1 L07. Invariant: a root a rendered command names (the word after ` --root `) is never rewritten, even when
// its text holds a stored prefix (`npx izzy-ds@<version>` inside a quoted folder name): rewriting there would split the
// root into several arguments. The spans of those words, read as printedWord writes them: single-quoted parts (a POSIX
// `'\''` or a PowerShell doubled quote between them), double-quoted parts (a backtick or a backslash escapes the next
// character; `$(…)` kept whole) and plain characters, up to unquoted white space. Limit (issue #40 is the structural
// fix): a text naming a root another way than ` --root <word>` isn't recognised.
function renderedRoots(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (let at = text.indexOf(' --root '); at !== -1; at = text.indexOf(' --root ', at + 1)) {
    // only right after an izzy-ds command word (`izzy-ds@<version>`, a launcher `…izzy-ds` or `…izzy-ds.cmd`, quoted or
    // not): a ` --root ` inside some other quoted value (issue #27 U3-3) starts no root
    if (!/izzy-ds(?:@\S+|\.cmd)?['"]?$/.test(text.slice(Math.max(0, at - 4096), at))) continue;
    const start = at + ' --root '.length;
    const end = printedWordEnd(text, start);
    spans.push([start, end === -1 ? text.length : end]);
  }
  return spans;
}
// Issue #154. Invariant: the launcher's rewrite never touches an argument. The spans of a text no launcher stands in: the
// word after a flag (` --owners <word>`, ` --root <word>`), as printedWord writes it, and any other word that starts with a
// quote (a value a message shows through JSON.stringify), read from the left, so a flag or a quote inside one starts
// nothing. A quote that never closes is prose, and starts none. Limit: as renderedRoots', issue #40 is the structural fix.
function argumentSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  const start = /(?<= --[a-z][a-z0-9-]* )(?=\S)|(?<=^|[\s(])(?=['"])/g;
  for (let m = start.exec(text); m !== null; m = start.exec(text)) {
    const end = printedWordEnd(text, m.index);
    if (end !== -1) spans.push([m.index, end]);
    start.lastIndex = Math.max(end, m.index + 1); // an empty match never moves on by itself
  }
  return spans;
}
const inSpans = (spans: readonly [number, number][], at: number) => spans.some(([a, b]) => at >= a && at < b);
// Where the word that starts at `at` ends, or -1 when a quote in it never closes.
function printedWordEnd(t: string, at: number): number {
  let k = at;
  const paren = (from: number): number => {
    let depth = 0;
    let j = from;
    while (j < t.length) {
      if (t[j] === "'") {
        const e = t.indexOf("'", j + 1);
        j = e === -1 ? t.length : e + 1;
        continue;
      }
      if (t[j] === '(') depth++;
      if (t[j] === ')' && --depth === 0) return j + 1;
      j++;
    }
    return t.length;
  };
  while (k < t.length && !/\s/.test(t[k]!)) {
    const c = t[k]!;
    if (c === "'") {
      const e = t.indexOf("'", k + 1);
      if (e === -1) return -1;
      k = e + 1;
    } else if (c === '"') {
      k++;
      while (k < t.length && t[k] !== '"') {
        if (t[k] === '`' || t[k] === '\\') k += 2;
        else if (t[k] === '$' && t[k + 1] === '(') k = paren(k + 1);
        else k++;
      }
      if (k >= t.length) return -1;
      k++;
    } else if (c === '\\') k += 2;
    else k++;
  }
  return Math.min(k, t.length);
}

/**
 * A repo file a message tells the reader in `cwd` to read (Codex re-check 3 S4-3). Invariant: a reader whose shell is in
 * another folder than the root gets the file's absolute path, so a relative `.izzy-ds/plan.diff` never resolves to the
 * reader's own checkout's file; at the root (or `cwd` undefined) it stays repo-relative.
 */
export async function readerPath(root: string, cwd: string | undefined, rel: string): Promise<string> {
  return (await shellElsewhere(root, cwd)) ? path.join(await realOr(root), ...rel.split('/')) : rel;
}

/** True when `cwd`, the folder of the shell that reads a command's output, is not the project root (as real paths). */
export async function shellElsewhere(root: string, cwd: string | undefined): Promise<boolean> {
  if (cwd === undefined) return false;
  const [a, b] = await Promise.all([realOr(root), realOr(cwd)]);
  return a !== b;
}

/**
 * The izzy-ds prefix of a command printed to a shell in `cwd` (Codex review A1-9, A2-11, A4-4, re-check R1-9, R1-10,
 * R4-2): the one form for init, sync and apply's next steps and ways out, and consent's retry. The pinned izzy-ds
 * (cliCommand), then ` --root <the real root>` when namesRoot says so; the local install by its absolute path whenever
 * --root is added (or `absolute`, for apply's ways out, run under sudo), else as cliCommand writes it, all quoted for
 * `shell` (PowerShell on Windows: the `.cmd` launcher, after `&` when quoted). One word list, so it also fits after
 * `sudo` or `env …` in a way out, which a `cd <root> &&` prefix wouldn't.
 */
export async function printedCli(
  root: string,
  packageDir: string,
  pkgRoot: string | undefined,
  cwd: string | undefined,
  opts: { absolute?: boolean; shell?: PrintShell } = {},
): Promise<string> {
  const shell = opts.shell ?? printShell();
  const flag = await rootFlag(root, cwd, shell);
  const found = await cliCommand(root, packageDir, pkgRoot);
  if (found !== localCli(packageDir)) {
    // always the neutral pinned form: an izzy-ds install npm exec could pick may be anywhere around the folder it is typed in
    return neutralNpx(kitVersion(pkgRoot), await realOr(root), shell);
  }
  if (flag === '' && opts.absolute !== true) return shell === 'posix' ? found : launcherAt('.', packageDir, shell);
  return `${launcherAt(await realOr(root), packageDir, shell)}${flag}`;
}

/**
 * Codex pass 5 U1-4. Invariant: the saved approval diff (renderPlanDiff) prints each command a planner wrote into a note,
 * a conflict reason or a next step in the neutral pinned form naming the real root, `npx --prefix=/ izzy-ds@<version>
 * --root <root>` for this platform's shell, so a reader following it from another folder or checkout acts on this one. It
 * reads nothing an apply or the reader's folder changes (no launcher check, no cwd): `version` is the plan's own and the
 * diff renders the same for the same checkout before and after the plan's install, so assertDiffOfPlan's re-render stays
 * reproducible; the plan (and its digest) keeps the planners' form. A command already naming a root is left as it is.
 */
export async function diffTexts(texts: readonly string[], root: string, packageDir: string, version: string): Promise<string[]> {
  if (texts.length === 0) return [];
  const printed = neutralNpx(version, await realOr(root), printShell());
  const plains = [localCli(packageDir), `npx izzy-ds@${version}`];
  return texts.map((t) => asPrinted(t, plains, printed)); // a command already naming a root is left as it is (asPrinted)
}

/**
 * plan.next's lines (written with localCli's or cliCommand's prefix) for a shell in `cwd`, each izzy-ds step in
 * printedCli's form, as it is now (after an apply, the install the plan made).
 */
export async function printedSteps(lines: readonly string[], root: string, packageDir: string, pkgRoot: string | undefined, cwd: string | undefined): Promise<string[]> {
  const printed = await printedCli(root, packageDir, pkgRoot, cwd);
  const plains = [localCli(packageDir), await cliCommand(root, packageDir, pkgRoot)];
  return lines.map((l) => asPrinted(l, plains, printed));
}

/**
 * The one seam between a stored text and the terminal (pinned2: Plans 0-2's messages). A text that is stored or compared
 * (a check finding's message or a unit's detail in `check --json`, the last report and the rendered cache, a build
 * error) names izzy-ds in cliCommand's form, which holds no checkout path; what check, build and web print goes through
 * the function this returns, which rewrites each stored command into printedCli's form for a shell in `cwd`.
 *
 * It rewrites only a stored command (PR #37 review G08): one of the two prefixes cliCommand can store for this project
 * and package folder (localCli's, `npx izzy-ds@<version>`), as a whole word, after `run `, followed by a space, which is
 * how every stored message names one. A quoted page label or a file name holding the same words elsewhere stays as it is;
 * a quoted text that itself says `run <that prefix> ` would still be rewritten.
 *
 * Callers escape the text for the terminal first; the printed command is inserted escaped as apply and init print it
 * (the CLI's line(): a tab in the root stays a tab inside its quotes, PR #37 review G05), so pasting it names the same
 * folder. apply's next steps keep printedSteps.
 */
export async function printedTexts(root: string, packageDir: string, pkgRoot: string | undefined, cwd: string | undefined): Promise<(text: string) => string> {
  const printed = escapeLine(await printedCli(root, packageDir, pkgRoot, cwd));
  const stored = [...new Set([localCli(packageDir), `npx izzy-ds@${kitVersion(pkgRoot)}`])].filter((p) => p !== printed);
  if (stored.length === 0) return (text) => text;
  const at = new RegExp(`(?<=(?:^|[^\\w-])run )(?:${stored.sort((x, y) => y.length - x.length).map(escapeRegExp).join('|')})(?= )`, 'g');
  return (text) => {
    const kept = renderedRoots(text); // review 1 L07
    return text.replace(at, (m: string, offset: number) => (inSpans(kept, offset) ? m : printed));
  };
}
