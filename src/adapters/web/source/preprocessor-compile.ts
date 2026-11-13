// The compiled check (Plan 4 Task 4, the Hybrid ruling): SCSS and Less entries compiled with the project's own
// compiler. Raw values can reach the CSS through constructs the source-level rules can't follow (`@each` lists,
// `@return` values, `@use … with (…)`, defaults passed down a nested `@include`, Less `each()`); the compiled CSS shows
// them, and its source map leads back to the line that wrote them. Only the CLI path (runStylelint) uses this; the
// editor config never compiles.
//
// The compiler runs in a child process (compile-child.ts, built to dist/web/compile-child.js; PR #13 row 10), one per
// language a run compiles, with every confinement rule below (the same importer, the same Less guard): a stylesheet
// whose compile never ends (`@while true {}`) hangs only the child, which is killed with its process group at the
// deadline (`timeoutSeconds`, default 60), and the entry fails. This process plans the entries and maps the CSS back.
//
// APIs (installed types and docs): sass 1.106.1 `compileStringAsync(source, { syntax, url, importer, importers,
// sourceMap, sourceMapIncludeSources, logger })` → `{ css, sourceMap, loadedUrls }`, an importer `{ nonCanonicalScheme,
// canonicalize(url, { fromImport, containingUrl }), load(url) → { contents, syntax, sourceMapUrl } }` (relative loads go
// to the entry's `importer`, then `importers` in order; with no `loadPaths` nothing else is read; `containingUrl`
// comes for a relative URL or a scheme in `nonCanonicalScheme`); errors `Exception { sassMessage, span: { url,
// start, text }, sassStack }` (0-based lines); less 4.9.1 `render(input, { filename, paths, sourceMap:
// { outputSourceFiles } })` → `{ css, map, imports }` (map a JSON string), errors `{ message, filename, line }`
// (1-based).
import { Parser } from 'htmlparser2';
import { fork, type ChildProcess } from 'node:child_process';
import fs, { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ResolverFactory } from 'oxc-resolver';
import { Input, type Document, type Root } from 'postcss';
import { packageRoot } from '../../../core/package-root.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, PackageReadRefused } from '../packages.js';
import { reportRefusal } from '../tool-guard.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import {
  compilerVersionIssue, importFromProject, requiredCompilers, resolveFromProject, ToolMissingError, toolPackage, ToolRefusedError, type CompilerName,
} from '../tools.js';
import { isLessNonAtRule } from './css-ident.js';
import { loadSyntax } from './feeds.js';
import { lineOf, lineStarts } from './lines.js';
import { hasParamsBody, type PreprocessorNode } from './preprocessor.js';
import { blankFrontmatter } from './suppressions.js';

/** Where a compiled finding goes: a run file and line; `from` names what it came from when that isn't in the run. */
export interface Place {
  file: string;
  line: number;
  column?: number; // the mapped column, when the finding sits in a run file
  from?: string;
  source?: string; // the repo file (repo-relative) the compiled position comes from, wherever the finding is reported
}

export interface CompiledEntry {
  entry: string; // repo-relative: the stylesheet, or the markup file holding the block
  label: string; // how messages name it: the entry, or `<file> <style lang="scss"> at line <n>`
  css: string;
  /** Where a compiled position (1-based line and column) goes; null for one in a generated file (exempt). */
  place(line: number, column: number): Place | null;
  /** Whether the compiled CSS holds anything from these lines of a run file. */
  covers(file: string, from: number, to: number): boolean;
}
export interface CompileOutcome {
  compiled: CompiledEntry[];
  failed: { file: string; error: string }[];
}
export interface CompileOptions {
  loadPaths: readonly string[]; // repo-relative
  prepend: readonly string[]; // repo-relative files injected before every entry and block
  generated: readonly string[]; // config globs, repo-relative
  timeoutSeconds?: number; // web option preprocessor.timeoutSeconds (1–600): one compile's deadline; default 60
}

/** One compile's deadline when the options give none (web option preprocessor.timeoutSeconds). */
export const COMPILE_TIMEOUT_SECONDS = 60;

/** The repo and package directories a compile is confined to (a WebProject's). */
type Dirs = Pick<WebProject, 'root' | 'dir'>;

interface SassModule {
  compileStringAsync(source: string, options: Record<string, unknown>): Promise<{ css: string; sourceMap?: object; loadedUrls?: URL[] }>;
  Logger?: { silent: object };
}
interface LessModule {
  render(input: string, options: Record<string, unknown>): Promise<{ css: string; map?: string; imports?: string[] }>;
  FileManager: new () => LessFileManager;
  LessError: new (e: { message: string }) => object;
}
interface LessFileManager {
  isPathAbsolute(filename: string): boolean;
  extractUrlParts(url: string): { rawPath: string; filename: string };
  tryAppendExtension(file: string, ext: string): string;
  supports(filename: string): boolean;
  supportsSync(filename: string): boolean;
  loadFile(filename: string, dir: string, options: object, environment: object, callback?: unknown): Promise<{ filename: string }> | { filename?: string };
  loadFileSync(filename: string, dir: string, options: object, environment: object): { filename?: string; error?: unknown };
}

// Confinement. The compilers read what the project's stylesheets name, so a crafted import could pull a file from
// anywhere into the compiled CSS, and from there into a finding's snippet or the CI log. Every file they load is found
// by izzy-ds first and checked with `readAllowed` (its path and its real path in the repo) before anything opens it;
// one that isn't a regular file (a FIFO would block the read) is refused too. Less @plugin, which runs JavaScript,
// and remote imports are refused.
const PLUGIN_BLOCKED = "Less @plugin runs JavaScript from the repo; izzy-ds doesn't run it";
const REMOTE_BLOCKED = 'remote imports are not fetched';
const refused = (root: string, file: string) => `import outside the repo refused: ${shown(root, file)}`;
const REMOTE = /^(?:https?:)?\/\//i;

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Whether a compiler may read `file`: its path is in the repo, and so is its real path. node_modules has no exemption:
 * a package entry linked out of the repo would be planted content (`git add -f node_modules/x` → `/etc`), while pnpm's
 * links resolve inside `node_modules/.pnpm` and npm workspaces' inside the repo.
 */
export function readAllowed(root: string, file: string): boolean {
  if (!within(root, file)) return false;
  let real: string;
  let realRoot: string;
  try {
    realRoot = realpathSync.native(root);
    real = realpathSync.native(file);
  } catch {
    return true; // not there: nothing is read
  }
  return within(realRoot, real);
}
export type Allowed = (file: string) => boolean;

// The refusal for a file readAllowed refuses: a package of the repo's own node_modules (`<root>/node_modules`,
// `<root>/<packageDir>/node_modules`, itself in the repo) that links out is named; anything else shows its path.
function refusalOf(root: string, packageDir: string | null, file: string): string {
  for (const dir of [root, ...(packageDir === null ? [] : [path.join(root, packageDir)])]) {
    const modules = path.join(dir, 'node_modules');
    if (file === modules || !within(modules, file) || !readAllowed(root, modules)) continue;
    const pkg = packageOf(path.relative(modules, file).split(path.sep).join('/'));
    if (pkg !== null) return `${pkg} in node_modules links outside the repo`;
  }
  return refused(root, file);
}

/** How a compile is confined: whether a file may be read, and the refusal that names one that may not. */
interface Confine {
  allowed: Allowed;
  refusal: (file: string) => string;
}
function confineOf(p: Dirs): Confine {
  const packageDir = within(p.root, p.dir) ? path.relative(p.root, p.dir) : null;
  return { allowed: (file) => readAllowed(p.root, file), refusal: (file) => refusalOf(p.root, packageDir, file) };
}
const notRegular = (root: string, file: string) => `not a regular file, not read: ${shown(root, file)}`;

interface LessLoadOptions {
  paths?: string[];
  prefixes?: string[];
  ext?: string;
  rawBuffer?: boolean;
}

type FileKind = 'missing' | 'directory' | 'other';
const kindOf = (file: string): FileKind => {
  try {
    return statSync(file).isDirectory() ? 'directory' : 'other';
  } catch {
    return 'missing';
  }
};

/**
 * Less's own lookup for `filename` (less 4.9.1, lib/less-node/file-manager.js), computed before anything is read: each
 * of the current directory, `paths` and the implicit `'.'` in turn, with each prefix, `.less` appended when the name
 * has no extension, and for `'.'` (an import that isn't explicit, `./` or `/`) its `require.resolve` from Less's own
 * directory first. `'.'` read as a path is relative to the working directory, so it is tried only when that is the
 * repo root. The first candidate that exists and isn't a directory is the file, as Less would read it; else the
 * candidates Less would report.
 */
function lessLookup(
  base: LessFileManager,
  filename: string,
  currentDirectory: string,
  options: LessLoadOptions,
  requireResolve: (spec: string) => string | null,
  cwdIsRoot: boolean,
): { file: string } | { tried: string[] } {
  const absolute = base.isPathAbsolute(filename);
  const explicit = filename.startsWith('.') || filename.startsWith('/');
  const paths = absolute ? [''] : [currentDirectory, ...(options.paths ?? [])];
  if (!absolute && !paths.includes('.')) paths.push('.');
  const parts = base.extractUrlParts(filename);
  const tried: string[] = [];
  for (const dir of paths) {
    for (const prefix of options.prefixes ?? ['']) {
      const viaModules = !explicit && dir === '.';
      let full = parts.rawPath + prefix + parts.filename;
      if (dir !== '') full = dir.startsWith('#') ? dir.slice(1) + full : path.join(dir, full);
      let fromModules = false;
      const resolved = (spec: string) => {
        const hit = requireResolve(spec);
        if (hit === null) tried.push(`npm://${spec}`);
        else fromModules = true;
        return hit;
      };
      const withExtension = () => {
        const extended = options.ext ? base.tryAppendExtension(full, options.ext) : full;
        full = (extended !== full && viaModules ? resolved(extended) : null) ?? extended;
      };
      if (viaModules) {
        const hit = resolved(full);
        if (hit !== null) full = hit;
        else withExtension();
      } else withExtension();
      if (dir === '.' && !fromModules && !cwdIsRoot) continue; // a working-directory path that isn't the repo's
      const abs = path.resolve(full);
      if (kindOf(abs) === 'other') return { file: abs };
      tried.push(fromModules ? `npm://${full}` : full);
    }
  }
  return { tried };
}

// A Less plugin (`render` option) that installs the confinement: a plugin loader that refuses every @plugin, a file
// manager that refuses remote imports, and one that finds files as Less does, checks the one it found (in the repo,
// a regular file) and only then reads it: imports, `(inline)` included, and data-uri(). data-uri() swallows a load
// error (it falls back to `url()`), so every refusal is also kept in `refusals`, and fails the entry.
function lessGuard(less: LessModule, root: string, confine: Confine, requireResolve: (spec: string) => string | null, cwdIsRoot: boolean, refusals: string[]) {
  const base = new less.FileManager();
  const fail = (message: string) => ({ type: 'File', message });
  const refuse = (message: string) => {
    refusals.push(message);
    return { error: fail(message) };
  };
  const load = (filename: string, dir: string, options: LessLoadOptions): { contents: string | Buffer; filename: string } | { error: object } => {
    try {
      const found = lessLookup(base, filename, dir, options, requireResolve, cwdIsRoot);
      if (!('file' in found)) return { error: fail(`'${filename}' wasn't found. Tried - ${found.tried.join(',')}`) };
      if (!confine.allowed(found.file)) return refuse(confine.refusal(found.file));
      if (!isFile(found.file)) return refuse(notRegular(root, found.file)); // a FIFO would block the read forever
      // read here, not by Less's manager: its URL parsing would split an absolute path at `#` or `?`
      return { contents: options.rawBuffer === true ? fs.readFileSync(found.file) : fs.readFileSync(found.file, 'utf8'), filename: found.file };
    } catch (err) {
      return { error: fail(firstLine(err)) };
    }
  };
  const confined: LessFileManager = Object.assign(Object.create(base) as LessFileManager, {
    supports: (filename: string) => !REMOTE.test(filename),
    supportsSync: (filename: string) => !REMOTE.test(filename),
    loadFile(filename: string, dir: string, options: LessLoadOptions) {
      const loaded = load(filename, dir, options);
      return 'error' in loaded ? Promise.reject(loaded.error) : Promise.resolve(loaded);
    },
    loadFileSync: (filename: string, dir: string, options: LessLoadOptions) => load(filename, dir, options),
  });
  const remote = Object.assign(Object.create(base) as LessFileManager, {
    supports: (filename: string) => REMOTE.test(filename),
    supportsSync: (filename: string) => REMOTE.test(filename),
    loadFile: () => Promise.reject(fail(REMOTE_BLOCKED)),
    loadFileSync: () => ({ error: fail(REMOTE_BLOCKED) }),
  });
  return {
    install(_less: unknown, pluginManager: { Loader: unknown; addFileManager(m: unknown): void }) {
      pluginManager.Loader = {
        loadPlugin: () => Promise.reject({ type: 'Plugin', message: PLUGIN_BLOCKED }),
        loadPluginSync: () => ({ error: { type: 'Plugin', message: PLUGIN_BLOCKED } }),
        evalPlugin: () => new less.LessError({ message: PLUGIN_BLOCKED }),
      };
      pluginManager.addFileManager(confined);
      pluginManager.addFileManager(remote); // tried first: managers are asked newest-first
    },
  };
}

const extOf = (file: string) => path.posix.extname(file).toLowerCase();

/** A `<style>` block of a markup file: its lang as postcss-html reads it, its text, and where it sits. */
export interface MarkupStyleBlock {
  lang: string;
  content: string;
  contentStart: number; // offset of the content's first character
  tagLine: number; // 1-based line of `<style`
  external: boolean; // `src` / `href` and no content: nothing inline to check
}

/**
 * The `<style>` blocks of a markup file, found as postcss-html 2.0.0 finds them (htmlparser2; lib/html/extract-styles.js):
 * the lang is the subtype of `type`, else `lang`, else css. Astro frontmatter is code, not markup.
 */
export function markupStyleBlocks(text: string, astro = false): MarkupStyleBlock[] {
  const sub = (v: string | undefined, re: RegExp) => (v === undefined ? undefined : re.exec(v)?.[1]?.toLowerCase());
  const starts = lineStarts(text);
  const blocks: MarkupStyleBlock[] = [];
  let open: { lang: string; contentStart: number; tagLine: number; linked: boolean } | null = null;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name !== 'style') return;
      const lang = sub(attrs.type, /^\w+\/(?:x-)?(\w+)$/i) ?? sub(attrs.lang, /^(\w+)(?:\?.+)?$/) ?? 'css';
      open = { lang, contentStart: parser.endIndex + 1, tagLine: lineOf(starts, parser.startIndex), linked: attrs.src !== undefined || attrs.href !== undefined };
    },
    onclosetag(name) {
      if (name !== 'style' || open === null) return;
      const content = text.slice(open.contentStart, parser.startIndex);
      blocks.push({ lang: open.lang, content, contentStart: open.contentStart, tagLine: open.tagLine, external: open.linked && content.trim() === '' });
      open = null;
    },
  });
  parser.write(astro ? blankFrontmatter(text) : text);
  parser.end();
  return blocks;
}

// A stylesheet of the run: an .scss or .less file, or a markup file's scss or less <style> block.
interface Sheet {
  file: string; // repo-relative
  abs: string;
  lang: 'scss' | 'less';
  text: string; // the stylesheet text (a block's content)
  offset: number; // a block's lines are its markup file's, `offset` lines down; 0 for a file
  block?: MarkupStyleBlock;
  imports: { line: number; target: string }[]; // lines in the file
  bodies: { from: number; to: number }[]; // Less at-rules whose params hold a {…} body (each()), lines in the file
}

// The quoted targets of an import at-rule: SCSS `@use` / `@forward` / `@import`, Less `@import (options) '…'`.
export function importTargets(node: PreprocessorNode, lang: 'scss' | 'less'): string[] {
  if (node.type !== 'atrule' || isLessNonAtRule(node)) return [];
  const names = lang === 'scss' ? ['use', 'forward', 'import'] : ['import'];
  if (!names.includes(node.name ?? '')) return [];
  const params = (node.params ?? '').replace(/^\s*\([^)]*\)/, '');
  return [...params.matchAll(/(['"])([^'"]+)\1/g)].map((m) => m[2]!).filter((t) => !/^(?:https?:)?\/\//i.test(t) && !t.startsWith('sass:'));
}

async function readSheet(p: WebProject, file: string, lang: 'scss' | 'less', text: string, offset: number, block?: MarkupStyleBlock): Promise<Sheet> {
  const sheet: Sheet = { file, abs: path.join(p.root, file), lang, text, offset, imports: [], bodies: [], ...(block ? { block } : {}) };
  let root: Root | Document;
  try {
    root = (await loadSyntax(p, lang)).parse(text, { from: sheet.abs });
  } catch {
    return sheet; // the source pass reports a stylesheet it can't parse
  }
  root.walk((child) => {
    const node = child as unknown as PreprocessorNode & { source?: { start?: { line: number }; end?: { line: number } } };
    const line = (node.source?.start?.line ?? 1) + offset;
    for (const target of importTargets(node, lang)) sheet.imports.push({ line, target });
    if (lang === 'less' && hasParamsBody(node)) sheet.bodies.push({ from: line, to: (node.source?.end?.line ?? line - offset) + offset });
  });
  return sheet;
}

// The run files an import could name: relative to the sheet, then each load path; Sass partials, index files and
// extensions, or Less's `.less`.
function candidates(sheet: Sheet, target: string, loadPaths: readonly string[]): string[] {
  if (/^(?:~|pkg:|[a-z][\w+.-]*:)/i.test(target)) return [];
  const out: string[] = [];
  for (const base of [path.posix.dirname(sheet.file), ...loadPaths]) {
    const at = path.posix.normalize(path.posix.join(base, target));
    if (at.startsWith('..')) continue;
    const dir = path.posix.dirname(at);
    const name = path.posix.basename(at);
    if (sheet.lang === 'less') {
      out.push(extOf(at) === '' ? `${at}.less` : at);
      continue;
    }
    const bare = extOf(name) === '.scss' || extOf(name) === '.css' ? name.slice(0, -extOf(name).length) : name;
    for (const n of [bare, `_${bare}`]) for (const ext of ['.scss', '.css']) out.push(path.posix.join(dir, `${n}${ext}`));
    for (const index of ['_index.scss', 'index.scss']) out.push(path.posix.join(at, index));
  }
  return out;
}

// The package an import names: `~pkg/x`, `pkg:pkg/x`, or a bare `pkg/x`, scoped names included.
function packageOf(target: string): string | null {
  const spec = target.replace(/^~/, '').replace(/^pkg:/, '');
  if (/^(?:\.|\/|[a-z][\w+.-]*:)/i.test(spec)) return null;
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
}

// The node_modules package a file lies in, scoped names included; null outside node_modules.
function packageOfFile(rel: string): string | null {
  const parts = rel.split('/');
  const at = parts.lastIndexOf('node_modules');
  if (at === -1 || at + 1 >= parts.length) return null;
  return parts[at + 1]!.startsWith('@') ? parts.slice(at + 1, at + 3).join('/') : parts[at + 1]!;
}

// A repo-relative POSIX path, or the absolute one when outside the repo.
function shown(root: string, file: string): string {
  const rel = path.relative(root, file);
  return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
}

const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;
const NOT_FOUND_HINT = 'check the package is installed or add its folder to preprocessor.loadPaths';
const isBare = (target: string) => !/^(?:\.|\/|~|[a-z][\w+.-]*:)/i.test(target);

// Maps a compiled line of one sheet's input (its prepend, then its text) to a file and line.
type LineMap = (file: string, line: number) => { file: string; line: number };

/** How a sheet's compiled input maps back: its prepend's files (lines counted in the input), then the sheet itself. */
interface LineSpec {
  prependLines: number;
  parts: { file: string; first: number; lines: number }[]; // repo-relative prepend files
  offset: number; // a block's lines are its markup file's, `offset` lines down; 0 for a file
}
function lineMapFrom(root: string, abs: string, spec: LineSpec): LineMap {
  return (file, line) => {
    if (file !== abs) return { file, line };
    if (line > spec.prependLines) return { file: abs, line: line - spec.prependLines + spec.offset };
    const part = spec.parts.find((x) => line >= x.first && line < x.first + x.lines) ?? spec.parts[0]!;
    return { file: path.join(root, part.file), line: line - part.first + 1 };
  };
}

function sassError(root: string, entry: string, err: unknown, map: LineMap): string {
  const e = err as { sassMessage?: unknown; span?: { url?: URL; start?: { line?: number }; text?: string } };
  if (typeof e.sassMessage === 'string' && typeof e.span?.start?.line === 'number') {
    const at = map(e.span.url !== undefined ? fileURLToPath(e.span.url) : path.join(root, entry), e.span.start.line + 1);
    const target = /(['"])([^'"]+)\1/.exec(e.span.text ?? '')?.[2];
    const hint = e.sassMessage === "Can't find stylesheet to import." && target !== undefined && isBare(target) ? `; ${NOT_FOUND_HINT}` : '';
    return `${shown(root, at.file)}:${at.line}: ${e.sassMessage}${hint}`;
  }
  return `${entry}: ${firstLine(err)}`;
}

function lessError(root: string, entry: string, err: unknown, map: LineMap): string {
  const e = err as { message?: unknown; filename?: unknown; line?: unknown };
  if (typeof e.message === 'string' && typeof e.line === 'number') {
    const at = map(path.resolve(root, typeof e.filename === 'string' ? e.filename : entry), e.line);
    const target = /^'([^']+)' wasn't found/.exec(e.message)?.[1];
    const hint = target !== undefined && isBare(target) ? `; ${NOT_FOUND_HINT}` : '';
    return `${shown(root, at.file)}:${at.line}: ${e.message}${hint}`;
  }
  return `${entry}: ${firstLine(err)}`;
}

const isFile = (file: string) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

// Sass's lookup on disk (https://sass-lang.com/documentation/at-rules/use#finding-the-module): the file as written,
// its `_` partial, the .scss / .sass / .css extensions, then a folder's `index` / `_index`; for `@import`, an
// import-only file (`x.import.scss`) first. As the installed sass's `resolveImportPath`: the first step that finds
// anything gives all it found (more than one is ambiguous). The path stays as written.
function sassLookup(at: string, fromImport = false): string[] {
  const dir = path.dirname(at);
  const base = path.basename(at);
  const ext = path.extname(base);
  const both = (d: string, b: string) => [path.join(d, `_${b}`), path.join(d, b)].filter(isFile);
  // .sass / .scss, then .css only when neither exists
  const withExt = (d: string, b: string) => {
    const sassy = [...both(d, `${b}.sass`), ...both(d, `${b}.scss`)];
    return sassy.length > 0 ? sassy : both(d, `${b}.css`);
  };
  const steps: (() => string[])[] =
    ext === '.scss' || ext === '.sass' || ext === '.css'
      ? [() => (fromImport ? both(dir, `${base.slice(0, -ext.length)}.import${ext}`) : []), () => both(dir, base)]
      : [
          () => (fromImport ? withExt(dir, `${base}.import`) : []),
          () => withExt(dir, base),
          () => (fromImport ? withExt(at, 'index.import') : []),
          () => withExt(at, 'index'),
        ];
  for (const step of steps) {
    const found = step();
    if (found.length > 0) return found;
  }
  return [];
}

const SASS_EXTENSIONS = new Set(['.scss', '.sass', '.css']);

// For `@import`, a file's import-only variant (`x.import.scss`) when it exists, as Sass's `_resolveImportOnly`.
const importOnly = (file: string, fromImport: boolean) => {
  if (!fromImport) return file;
  const ext = path.extname(file);
  const variant = `${file.slice(0, file.length - ext.length)}.import${ext}`;
  return isFile(variant) ? variant : file;
};

// The export subpaths Sass's NodePackageImporter tries for a `pkg:` subpath (its `_exportsToCheck`): as written, with
// each extension when it has none, then each as a partial; with `addIndex`, those of `<subpath>/index`. null is the
// package's main export.
function exportVariants(subpath: string | null, addIndex: boolean): (string | null)[] {
  const sub = addIndex ? (subpath === null ? 'index' : path.posix.join(subpath, 'index')) : subpath;
  if (sub === null) return [null];
  const paths = SASS_EXTENSIONS.has(path.posix.extname(sub)) ? [sub] : [sub, `${sub}.scss`, `${sub}.sass`, `${sub}.css`];
  const dir = path.posix.dirname(sub);
  if (path.posix.basename(sub).startsWith('_')) return paths;
  return [...paths, ...paths.map((p) => (dir === '.' ? `_${path.posix.basename(p)}` : path.posix.join(dir, `_${path.posix.basename(p)}`)))];
}

/**
 * Resolves a `pkg:` (or `~`) URL's path as Sass's NodePackageImporter does, with oxc-resolver for the package.json
 * rules: the package is the nearest `node_modules/<name>` at or above `fromDir` (the importing file's directory), never
 * above the repo root, its package.json read only when readAllowed lets it; then its `exports` (conditions `sass`,
 * `style`, `default`, with subpath patterns and the shorthand form) for each of Sass's subpath variants; else, for the
 * package itself, its `sass` or `style` field, then its index file; else the subpath on disk. Every candidate it
 * returns is checked by the importer before it is used.
 */
function packageResolver(p: Dirs, confine: Confine) {
  const resolvers = new Map<string, { exports: ResolverFactory; fields: ResolverFactory }>();
  const resolverIn = (modules: string) => {
    let r = resolvers.get(modules);
    if (r === undefined) {
      const common = { symlinks: false, nodePath: false, modules: [modules], extensions: ['.scss', '.sass', '.css'] };
      r = {
        exports: new ResolverFactory({ ...common, conditionNames: ['sass', 'style', 'default'], mainFields: ['sass', 'style'] }),
        fields: new ResolverFactory({ ...common, exportsFields: [], mainFields: ['sass', 'style'], mainFiles: [] }),
      };
      resolvers.set(modules, r);
    }
    return r;
  };
  // Resolved from the package's own directory: its nearest package.json is the package's, so oxc's self-reference
  // lookup gives the same package and never walks above the repo.
  const hit = (resolver: ResolverFactory, from: string, spec: string) => {
    const found = resolver.sync(from, spec).path;
    return found !== undefined && isFile(found) ? found : null;
  };
  return async (spec: string, fromDir: string, fromImport: boolean): Promise<string[]> => {
    const name = packageOf(spec);
    if (name === null || name.includes('%') || name.includes('\\')) return [];
    const subpath = spec.length > name.length ? spec.slice(name.length + 1) : null;
    let found: { dir: string; json: Record<string, unknown> } | null;
    try {
      found = await findPackage(fromDir, name, { root: p.root, allowed: confine.allowed });
    } catch (err) {
      if (err instanceof PackageReadRefused) throw new Error(err.reason === undefined ? confine.refusal(err.file) : `${shown(p.root, err.file)} ${err.reason}`);
      throw err;
    }
    if (found === null) return [];
    const modules = found.dir.slice(0, found.dir.length - name.length - 1);
    const { exports, fields } = resolverIn(modules);
    if (found.json.exports !== undefined && found.json.exports !== null) {
      const match = (variants: (string | null)[]) => {
        const matches = [...new Set(variants.map((v) => hit(exports, found.dir, v === null ? name : `${name}/${v}`)).filter((f): f is string => f !== null))];
        if (matches.length > 1) throw new Error(`Unable to determine which of multiple potential resolutions found for ${subpath ?? 'root'} in ${name} should be used. Found: ${matches.map((f) => shown(p.root, f)).join(', ')}`);
        return matches[0] ?? null;
      };
      const exported = match(exportVariants(subpath, false)) ?? (subpath !== null && path.posix.extname(subpath) !== '' ? null : match(exportVariants(subpath, true)));
      if (exported !== null) {
        if (!SASS_EXTENSIONS.has(path.extname(exported))) {
          throw new Error(`The export for '${subpath ?? 'root'}' in '${name}' resolved to '${shown(p.root, exported)}', which is not a '.scss', '.sass', or '.css' file.`);
        }
        return [importOnly(exported, fromImport)];
      }
    }
    if (subpath === null) {
      const field = hit(fields, found.dir, name);
      if (field !== null && SASS_EXTENSIONS.has(path.extname(field))) return [importOnly(field, fromImport)];
      return sassLookup(path.join(found.dir, 'index'), fromImport);
    }
    return sassLookup(path.join(found.dir, ...subpath.split('/')), fromImport);
  };
}

// A `pkg:` URL's path, checked as Sass checks it, and decoded.
function pkgPath(url: string): string {
  const u = new URL(url);
  if (u.host !== '' || u.username !== '' || u.password !== '' || u.port !== '') throw new Error('A pkg: URL must not have a host, port, username or password.');
  if (u.pathname.startsWith('/')) throw new Error("A pkg: URL's path must not begin with /.");
  if (u.pathname === '') throw new Error('A pkg: URL must not have an empty path.');
  if (u.search !== '' || u.hash !== '') throw new Error('A pkg: URL must not have a query or fragment.');
  return decodeURIComponent(u.pathname);
}

/**
 * The one importer Sass loads through (the entry's `importer` and the only one in `importers`, in place of
 * `loadPaths`): relative and `file:` loads, load paths, `~pkg/…` and `pkg:` (resolved from the importing file, which
 * `nonCanonicalScheme` makes Sass pass) all resolve here. Every candidate is checked before it is returned or read, so
 * Sass never opens a file outside the repo, nor one that isn't a regular file; the one returned has each path segment
 * in its real on-disk case, as Dart Sass does, so `x` and `X` are one module.
 */
function confinedSassImporter(p: Dirs, loadPaths: readonly string[], confine: Confine, resolvePackage: ReturnType<typeof packageResolver>, realCase: (file: string) => string) {
  const check = (file: string) => {
    if (!confine.allowed(file)) throw new Error(confine.refusal(file));
    return file;
  };
  // Every candidate is checked first, so even an ambiguity names no outside file it would have read.
  const one = (found: string[]): URL | null => {
    for (const f of found) check(f);
    if (found.length > 1) throw new Error(`It's not clear which file to import. Found: ${found.map((f) => shown(p.root, f)).join(', ')}`);
    return found.length === 0 ? null : pathToFileURL(realCase(check(found[0]!)));
  };
  return {
    nonCanonicalScheme: 'pkg',
    async canonicalize(url: string, context?: { fromImport?: boolean; containingUrl?: URL | null }): Promise<URL | null> {
      const fromImport = context?.fromImport === true;
      const containing = context?.containingUrl;
      const fromDir = containing?.protocol === 'file:' ? path.dirname(fileURLToPath(containing)) : p.dir;
      if (url.startsWith('file:')) return one(sassLookup(fileURLToPath(url), fromImport));
      if (url.startsWith('pkg:')) return one(await resolvePackage(pkgPath(url), fromDir, fromImport));
      if (url.startsWith('~')) return one(await resolvePackage(decodeURIComponent(url.slice(1)), fromDir, fromImport));
      if (/^[a-z][\w+.-]*:/i.test(url)) return null; // another scheme (sass: is Sass's own)
      for (const dir of loadPaths) {
        // a URL, so decoded: `my%20dir/t%C3%B6k` is `my dir/tök`
        const found = one(sassLookup(fileURLToPath(new URL(url, pathToFileURL(`${dir}${path.sep}`))), fromImport));
        if (found !== null) return found;
      }
      return null;
    },
    async load(url: URL): Promise<{ contents: string; syntax: 'scss' | 'indented' | 'css'; sourceMapUrl: URL }> {
      const file = check(fileURLToPath(url));
      if (!isFile(file)) throw new Error(notRegular(p.root, file));
      const ext = path.extname(file);
      return { contents: await readFile(file, 'utf8'), syntax: ext === '.sass' ? 'indented' : ext === '.css' ? 'css' : 'scss', sourceMapUrl: url };
    },
  };
}

/** Whether a Sass error came through a file outside the repo: its span, or any file in its stack trace. */
export function outsideTrace(err: unknown, allowed: Allowed): boolean {
  const e = err as { span?: { url?: URL }; sassStack?: unknown };
  const files: string[] = [];
  if (e.span?.url?.protocol === 'file:') files.push(fileURLToPath(e.span.url));
  if (typeof e.sassStack === 'string') {
    for (const m of e.sassStack.matchAll(/(\S+)\s+\d+:\d+/g)) {
      const token = m[1]!;
      if (token.startsWith('file:')) files.push(fileURLToPath(token));
      else if (/^[a-z][\w+.-]*:/i.test(token)) continue; // another scheme (pkg:, sass:) names no file on disk
      else if (/\.(?:scss|sass|css)$/i.test(token)) files.push(path.resolve(token));
    }
  }
  return files.some((f) => !allowed(f));
}

const missing = (compiler: string) => `${compiler} isn't installed; the compiled check can't run`;

// ---- the compile child's side ----

/** What a compile child runs: one language's compiler, for one repo. Its argv, in this order. */
export interface CompilerSpec {
  lang: 'scss' | 'less';
  compiler: CompilerName;
  root: string; // the repo root, absolute
  dir: string; // the package directory the compiler is installed in, absolute
}
/** A refusal of the module hook in the child, as it crosses the channel (PR #14 re-review 3; round 3 row 6: one protocol for the whole compile child, SCSS, Less and Tailwind alike). */
export interface ChildRefusal {
  kind: 'refused';
  tool: string;
  file: string;
  reason: string;
}
/** The child's ChildRefusal of a ToolRefusedError. */
export function childRefusal(r: ToolRefusedError): ChildRefusal {
  return { kind: 'refused', tool: r.tool, file: r.file ?? '', reason: r.reason ?? r.message };
}
// The parent's check of what crossed: a tool named as npm names a package (or the hook's own fallbacks), short plain
// text everywhere, so a child can't name a unit `web:compat:<anything>`.
export function validRefusal(v: unknown): ChildRefusal | null {
  if (v === null || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const text = (x: unknown, max: number) => typeof x === 'string' && x.length <= max && !/[\u0000-\u001f\u007f]/.test(x);
  if (r.kind !== 'refused' || !text(r.tool, 214) || !text(r.file, 4096) || !text(r.reason, 4096)) return null;
  if (!/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i.test(r.tool as string) && r.tool !== 'a project file') return null;
  return { kind: 'refused', tool: r.tool as string, file: r.file as string, reason: r.reason as string };
}

/** Display text from the child: control characters escaped (`\t`, `\n`, `\u001b`), never dropped; at most 4096 units. */
export function displayText(x: unknown): string {
  const text = typeof x === 'string' ? x.slice(0, 4096) : '';
  return text.replace(/[\u0000-\u001f\u007f]/g, (c) =>
    c === '\t' ? '\\t' : c === '\n' ? '\\n' : c === '\r' ? '\\r' : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/**
 * A refusal the child reported, as the parent routes it (PR #14 round 4 row 6): its tool from a valid envelope, else
 * `known` (the tool the parent asked the child to run), so it reaches `web:compat:<tool>` either way; its display text
 * escaped, never dropped.
 */
export function routedRefusal(reply: { error: string; refusal?: unknown }, known: string): ToolRefusedError {
  const valid = validRefusal(reply.refusal);
  const raw = (reply.refusal ?? {}) as Record<string, unknown>;
  const err = new ToolRefusedError(valid?.tool ?? known, displayText(reply.error), { file: displayText(raw.file), reason: displayText(raw.reason) });
  reportRefusal(err);
  return err;
}

/** One compile, sent to the child: a sheet's compiled input (its language's prepend, then its text). */
export interface CompileRequest {
  id: number;
  file: string; // repo-relative: messages name it
  abs: string;
  source: string;
  loadPaths: string[]; // absolute: the sheet's directory, then preprocessor.loadPaths
  lines: LineSpec;
}
/** The child's answer: the CSS, its source map and the files it loaded (absolute), or the error line to report. */
export type CompileReply =
  | { id: number; ok: true; css: string; map?: object | string; loaded: string[] }
  | { id: number; ok: false; error: string; refused?: true; refusal?: ChildRefusal }; // refused: the trust-boundary hook refused a load (tool-guard.ts)

/**
 * The compile a child runs for each request (exported for compile-child.ts, and for tests that watch its reads in
 * process): the project's own compiler, loaded once, confined as above. Every outcome is a reply, never a throw.
 */
export function childCompiler(spec: CompilerSpec): (req: CompileRequest) => Promise<CompileReply> {
  const p: Dirs = { root: spec.root, dir: spec.dir };
  const confine = confineOf(p);
  // Each path segment below the root in its real on-disk case (a directory read once per child), as Dart Sass's
  // `_realCasePath`; on a case-sensitive disk every name is already exact.
  const listings = new Map<string, string[] | null>();
  const realCase = (file: string): string => {
    if (!within(p.root, file)) return file;
    let cur = p.root;
    for (const seg of path.relative(p.root, file).split(path.sep).filter((x) => x !== '')) {
      let names = listings.get(cur);
      if (names === undefined) {
        try {
          names = readdirSync(cur);
        } catch {
          names = null;
        }
        listings.set(cur, names);
      }
      cur = path.join(cur, names === null || names.includes(seg) ? seg : (names.find((n) => n.toLowerCase() === seg.toLowerCase()) ?? seg));
    }
    return cur;
  };
  const resolvePackage = packageResolver(p, confine);

  if (spec.lang === 'scss') {
    let loading: Promise<SassModule> | undefined;
    const load = async () => {
      const mod = await importFromProject<SassModule & { default?: SassModule }>(p.dir, spec.compiler);
      return typeof mod.compileStringAsync === 'function' ? mod : mod.default!;
    };
    return async (req) => {
      let sass: SassModule;
      try {
        sass = await (loading ??= load());
      } catch (err) {
        return { id: req.id, ok: false, error: `${req.file}: ${firstLine(err)}` };
      }
      try {
        const importer = confinedSassImporter(p, req.loadPaths, confine, resolvePackage, realCase);
        const out = await sass.compileStringAsync(req.source, {
          syntax: 'scss',
          url: pathToFileURL(req.abs),
          importer,
          importers: [importer],
          sourceMap: true,
          sourceMapIncludeSources: false,
          style: 'expanded',
          ...(sass.Logger ? { logger: sass.Logger.silent } : {}),
        });
        const loaded = (out.loadedUrls ?? []).filter((u) => u.protocol === 'file:').map((u) => fileURLToPath(u));
        return { id: req.id, ok: true, css: out.css, ...(out.sourceMap !== undefined ? { map: out.sourceMap } : {}), loaded };
      } catch (err) {
        // Defence in depth: an error that came through an outside file says so, and nothing it printed.
        const error = outsideTrace(err, confine.allowed)
          ? `${req.file}: compile error in an import outside the repo`
          : sassError(p.root, req.file, err, lineMapFrom(p.root, req.abs, req.lines));
        return { id: req.id, ok: false, error };
      }
    };
  }

  let loading: Promise<{ less: LessModule; requireResolve: (spec: string) => string | null; cwdIsRoot: boolean }> | undefined;
  const load = async () => {
    const mod = await importFromProject<{ default?: LessModule } & Partial<LessModule>>(p.dir, spec.compiler);
    const less = (typeof mod.render === 'function' ? mod : mod.default) as LessModule;
    // Less's `require.resolve`, from its own directory, as Node's CommonJS resolution (NODE_PATH not read)
    const lessDir = path.dirname(resolveFromProject(p.dir, spec.compiler));
    const cjs = new ResolverFactory({ conditionNames: ['node', 'require'], extensions: ['.js', '.json', '.node'], nodePath: false });
    const requireResolve = (s: string) => cjs.sync(lessDir, s).path ?? null;
    let cwdIsRoot: boolean;
    try {
      cwdIsRoot = realpathSync.native(path.resolve()) === realpathSync.native(p.root);
    } catch {
      cwdIsRoot = false;
    }
    return { less, requireResolve, cwdIsRoot };
  };
  return async (req) => {
    let compiler: Awaited<ReturnType<typeof load>>;
    try {
      compiler = await (loading ??= load());
    } catch (err) {
      return { id: req.id, ok: false, error: `${req.file}: ${firstLine(err)}` };
    }
    try {
      const refusals: string[] = [];
      const out = await compiler.less.render(req.source, {
        filename: req.abs,
        paths: req.loadPaths,
        sourceMap: { outputSourceFiles: false },
        plugins: [lessGuard(compiler.less, p.root, confine, compiler.requireResolve, compiler.cwdIsRoot, refusals)],
      });
      if (refusals.length > 0) return { id: req.id, ok: false, error: `${req.file}: ${refusals[0]}` }; // a data-uri() refused
      const loaded = (out.imports ?? []).map((f) => path.resolve(path.dirname(req.abs), f));
      return { id: req.id, ok: true, css: out.css, ...(out.map !== undefined ? { map: out.map } : {}), loaded };
    } catch (err) {
      return { id: req.id, ok: false, error: lessError(p.root, req.file, err, lineMapFrom(p.root, req.abs, req.lines)) };
    }
  };
}

// ---- this process's side: the child, its deadline, its process group ----

/** The built child (it can't run src/*.ts). */
export function compileChildPath(): string {
  return path.join(packageRoot(), 'dist/web/compile-child.js');
}

// The live children. Each leads its own process group (`detached`), which a terminal's Ctrl-C doesn't reach, and a
// child stuck in a compile never sees its IPC channel close: so while any lives, izzy-ds exiting or being stopped by a
// signal kills their groups first, then lets the signal do what it would have done.
const live = new Set<ChildProcess>();
const STOP_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
// The children whose group was killed once they had exited: izzy-ds no longer owns that id, which may be reused.
const released = new WeakSet<ChildProcess>();
// Kills a child's process group: the child and anything it started (sass-embedded's compiler). A leader that has
// exited still names its group while anything it started runs in it (the kernel doesn't reuse a live group's id), so
// only a released group is left alone.
const killGroup = (child: ChildProcess) => {
  if (child.pid === undefined || released.has(child)) return;
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL'); // no group left: at most the child itself
  }
};
const killLive = () => {
  for (const child of live) killGroup(child);
};
const onStopSignal = (signal: NodeJS.Signals) => {
  killLive();
  stopGuarding();
  process.kill(process.pid, signal); // with izzy-ds's listener gone: the default action, or another listener's
};
let guarding = false;
function stopGuarding() {
  if (!guarding) return;
  guarding = false;
  process.off('exit', killLive);
  for (const signal of STOP_SIGNALS) process.off(signal, onStopSignal);
}
function track(child: ChildProcess) {
  live.add(child);
  if (!guarding) {
    guarding = true;
    process.on('exit', killLive);
    for (const signal of STOP_SIGNALS) process.on(signal, onStopSignal);
  }
  const untrack = () => {
    if (live.delete(child) && live.size === 0) stopGuarding();
  };
  // Registered before any other exit listener: whatever ended the child (a crash, a kill, its own exit), its group goes
  // first, so a subprocess it started can't outlive it (PR #13 round 2 row 7); then the group is released, and only
  // then is the child untracked and its compile settled.
  child.once('exit', () => {
    killGroup(child);
    released.add(child);
    untrack();
  });
  child.on('error', () => {
    if (child.pid === undefined) untrack(); // it never started, so no exit follows
  });
}

/** What a child's failures say: `label` names what was being done (the file, the entry). */
export interface ChildMessages {
  timeout: (label: string, seconds: number) => string;
  stopped: (label: string, why: string) => string;
  notBuilt: (label: string, script: string) => string;
}

/**
 * One kind of compile child (PR #14 row 2: the SCSS/Less compile and the Tailwind build share it): started on the
 * first request (and again after a timeout), sent one request at a time. A request that doesn't answer within
 * `seconds` has the child's process group killed, and fails; so does one whose child stops (a crash, a heap cap).
 */
export function childRunner<Req extends object, Rep extends { id: number }>(
  args: readonly string[],
  execArgv: readonly string[],
  seconds: number,
  messages: ChildMessages,
  failure: (id: number, error: string) => Rep,
) {
  const script = compileChildPath();
  let child: ChildProcess | null = null;
  let exited: Promise<void> = Promise.resolve();
  let pending: { id: number; label: string; settle: (reply: Rep) => void } | null = null;
  let next = 0;
  const settle = (reply: Rep) => {
    const p = pending;
    if (p === null || p.id !== reply.id) return;
    pending = null;
    p.settle(reply);
  };
  const start = (): ChildProcess => {
    // no shell: execPath with an explicit argv, IPC on the fourth descriptor, nothing else inherited
    const c = fork(script, [...args], {
      detached: true,
      execArgv: [...execArgv],
      serialization: 'json',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    track(c);
    exited = new Promise((resolve) => {
      c.once('exit', () => resolve());
      c.on('error', () => {
        if (c.pid === undefined) resolve(); // it never started, so no exit follows
      });
    });
    const stopped = (why: string) => {
      if (child === c) child = null;
      if (pending !== null) settle(failure(pending.id, messages.stopped(pending.label, why)));
    };
    c.on('message', (m: Rep) => settle(m));
    c.once('exit', (code, signal) => stopped(signal ?? `exit code ${code}`));
    c.on('error', (err) => {
      stopped(firstLine(err));
      killGroup(c);
    });
    return c;
  };
  return {
    send(req: Req, label: string): Promise<Rep> {
      const id = ++next;
      if (!existsSync(script)) return Promise.resolve(failure(id, messages.notBuilt(label, script)));
      return new Promise((resolve) => {
        const c = (child ??= start());
        const timer = setTimeout(() => {
          if (pending?.id !== id) return;
          pending = null; // answered by the deadline, not by the exit it causes
          if (child === c) child = null;
          killGroup(c);
          void exited.then(() => resolve(failure(id, messages.timeout(label, seconds))));
        }, seconds * 1000);
        pending = {
          id,
          label,
          settle: (reply) => {
            clearTimeout(timer);
            resolve(reply);
          },
        };
        try {
          c.send({ ...req, id });
        } catch (err) {
          // its channel closed before its exit was seen: the child is gone, and the next request starts another
          if (child === c) child = null;
          settle(failure(id, messages.stopped(label, firstLine(err))));
        }
      });
    },
    /** Kills the child's group, if it runs, and resolves once it has exited. */
    async close(): Promise<void> {
      const c = child;
      child = null;
      if (c !== null) killGroup(c);
      await exited;
    },
  };
}

/**
 * The compile child of one language of a run: started on the first compile (and again after a timeout), sent one
 * compile at a time. A compile that doesn't answer within `seconds` has the child's process group killed, and fails.
 */
function compileChild(spec: CompilerSpec, seconds: number) {
  const runner = childRunner<Omit<CompileRequest, 'id'>, CompileReply>(
    [spec.lang, spec.compiler, spec.root, spec.dir],
    [],
    seconds,
    {
      timeout: (file, n) => `${file}: compile didn't finish in ${n} s`,
      stopped: (file, why) => `${file}: the compile process stopped (${why})`,
      notBuilt: (file, script) => `${file}: izzy-ds's compile child ${script} isn't built`,
    },
    (id, error) => ({ id, ok: false, error }),
  );
  return {
    compile: (req: Omit<CompileRequest, 'id'>): Promise<CompileReply> => runner.send(req, req.file),
    close: () => runner.close(),
  };
}

/**
 * Compiles a run's SCSS and Less with the project's own compiler (`sass`, else `sass-embedded`; `less`), in a child
 * process: every entry (a stylesheet no other run stylesheet imports, an SCSS partial never) and every
 * `<style lang="scss|less">` block of its markup files, each with `prepend` injected first. Load paths: the
 * stylesheet's directory, then `loadPaths`. An entry that doesn't compile puts its file in `failed` with the compiler's
 * first error line, and one that doesn't finish within `timeoutSeconds` with `compile didn't finish in <n> s`; with no
 * compiler of a supported version installed, every file of that language does. No child outlives the call.
 */
export async function compileEntries(p: WebProject, files: readonly string[], opts: CompileOptions): Promise<CompileOutcome> {
  const compiled: CompiledEntry[] = [];
  const failed: CompileOutcome['failed'] = [];
  const seconds = opts.timeoutSeconds ?? COMPILE_TIMEOUT_SECONDS;
  const paths = opts.loadPaths.map((l) => path.join(p.root, l));
  const confine = confineOf(p);
  const allowed = confine.allowed;
  const inRun = new Set(files);
  const generated = (rel: string) => opts.generated.some((g) => path.posix.matchesGlob(rel, g));

  // The run's stylesheets, read once.
  const sheets: Sheet[] = [];
  for (const file of files) {
    const ext = extOf(file);
    let text: string;
    try {
      if (ext !== '.scss' && ext !== '.less' && !MARKUP_EXT.has(ext)) continue;
      text = await readTextSafe(p.root, file);
    } catch {
      continue; // the source pass reports an unreadable file
    }
    if (ext === '.scss' || ext === '.less') {
      sheets.push(await readSheet(p, file, ext === '.scss' ? 'scss' : 'less', text, 0));
      continue;
    }
    const starts = lineStarts(text);
    for (const block of markupStyleBlocks(text, ext === '.astro')) {
      if ((block.lang !== 'scss' && block.lang !== 'less') || block.external) continue;
      sheets.push(await readSheet(p, file, block.lang, block.content, lineOf(starts, block.contentStart) - 1, block));
    }
  }
  const imported = new Set(sheets.flatMap((s) => s.imports.flatMap((i) => candidates(s, i.target, opts.loadPaths))));
  const isEntry = (s: Sheet) =>
    s.block !== undefined || (!imported.has(s.file) && !(s.lang === 'scss' && path.posix.basename(s.file).startsWith('_')));

  // The prepend of each language, read once (contained: a missing file, or one leading out of the repo, fails that
  // language's sheets): its text and where each file's lines start in it. `.scss` / `.sass` files go before SCSS,
  // `.less` before Less, `.css` before both.
  const prepends = { scss: { text: '', lines: 0, parts: [] as LineSpec['parts'], error: null as string | null }, less: { text: '', lines: 0, parts: [] as LineSpec['parts'], error: null as string | null } };
  for (const file of opts.prepend) {
    const ext = extOf(file);
    const langs: ('scss' | 'less')[] = ext === '.less' ? ['less'] : ext === '.css' ? ['scss', 'less'] : ['scss'];
    let text: string;
    try {
      text = await readTextSafe(p.root, file);
    } catch (err) {
      for (const lang of langs) prepends[lang].error ??= `preprocessor.prepend ${file}: ${firstLine(err)}`;
      continue;
    }
    const body = text.endsWith('\n') ? text : `${text}\n`;
    const lines = body.split('\n').length - 1;
    for (const lang of langs) {
      const pre = prepends[lang];
      pre.parts.push({ file, first: pre.lines + 1, lines });
      pre.text += body;
      pre.lines += lines;
    }
  }

  // A sheet's compiled input is its language's prepend, then the sheet: its lines back to files.
  const lineSpecOf = (sheet: Sheet): LineSpec => ({ prependLines: prepends[sheet.lang].lines, parts: prepends[sheet.lang].parts, offset: sheet.offset });
  const lineMapOf = (sheet: Sheet): LineMap => lineMapFrom(p.root, sheet.abs, lineSpecOf(sheet));

  // Where a compiled finding goes. A run file is itself; a generated file is exempt; anything else (node_modules, a
  // repo file outside the run) goes to the import line that brought it in, matched exactly: first the import that
  // names the file, else one that names its package, among the entry and the run files it loaded.
  const placeOf = (sheet: Sheet, loaded: readonly string[], outsideRun: readonly Sheet[], at: { file: string; line: number; column?: number } | null): Place | null => {
    const entryLine = sheet.imports[0]?.line ?? sheet.block?.tagLine ?? 1;
    if (at === null) return { file: sheet.file, line: entryLine, from: 'an unmapped part of the output' };
    const rel = shown(p.root, at.file);
    if (inRun.has(rel)) return { file: rel, line: at.line, ...(at.column !== undefined ? { column: at.column } : {}), source: rel };
    if (!path.isAbsolute(rel) && generated(rel)) return null;
    const pkg = path.isAbsolute(rel) ? null : packageOfFile(rel);
    const from = pkg ?? rel;
    const source = path.isAbsolute(rel) ? {} : { source: rel };
    // The loaded files outside the run that lead to it, through their own imports: a run file's import of any of them
    // is the one that brought it in.
    const reaching = new Set([rel]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const s of outsideRun) {
        if (reaching.has(s.file) || !s.imports.some((i) => candidates(s, i.target, opts.loadPaths).some((c) => reaching.has(c)))) continue;
        reaching.add(s.file);
        grew = true;
      }
    }
    const closure = [sheet, ...sheets.filter((s) => s !== sheet && loaded.includes(s.abs))];
    for (const s of closure) {
      const hit = s.imports.find((i) => candidates(s, i.target, opts.loadPaths).some((c) => reaching.has(c)));
      if (hit) return { file: s.file, line: hit.line, from, ...source };
    }
    if (pkg !== null) {
      for (const s of closure) {
        const hit = s.imports.find((i) => packageOf(i.target) === pkg);
        if (hit) return { file: s.file, line: hit.line, from, ...source };
      }
    }
    return { file: sheet.file, line: entryLine, from, ...source };
  };

  // The compiled entry: mapping through the source map, then the line map.
  const entryOf = async (sheet: Sheet, css: string, map: object | string | undefined, loaded: readonly string[]): Promise<CompiledEntry> => {
    const lineMap = lineMapOf(sheet);
    const input = map === undefined ? null : new Input(css, { from: `${sheet.abs}.css`, map: { prev: map } });
    const origin = (line: number, column: number) => {
      const at = input?.origin(line, column);
      if (at === undefined || at === false || at.file === undefined) return null;
      const mapped = lineMap(at.file, at.line);
      return { ...mapped, column: at.column };
    };
    // The stylesheets it loaded from outside the run (in the repo, or the repo's node_modules), read for their imports.
    const outsideRun: Sheet[] = [];
    for (const file of loaded) {
      const rel = shown(p.root, file);
      const lang = extOf(rel) === '.less' ? 'less' : extOf(rel) === '.scss' ? 'scss' : null;
      if (lang === null || inRun.has(rel) || path.isAbsolute(rel) || !allowed(file)) continue;
      try {
        outsideRun.push(await readSheet(p, rel, lang, await readFile(file, 'utf8'), 0));
      } catch {
        // unreadable: attribution falls back
      }
    }
    const covered = new Map<string, Set<number>>();
    input?.map.consumer().eachMapping((m) => {
      const at = origin(m.generatedLine, m.generatedColumn + 1);
      if (at === null) return;
      const rel = shown(p.root, at.file);
      if (!covered.has(rel)) covered.set(rel, new Set());
      covered.get(rel)!.add(at.line);
    });
    const label = sheet.block ? `${sheet.file} <style lang="${sheet.lang}"> at line ${sheet.block.tagLine}` : sheet.file;
    return {
      entry: sheet.file,
      label,
      css,
      place: (line, column) => placeOf(sheet, loaded, outsideRun, origin(line, column)),
      covers: (file, from, to) => [...(covered.get(file) ?? [])].some((l) => l >= from && l <= to),
    };
  };

  // The compiler serving a language: the first installed one in its supported range. Its version comes from the
  // package the child loads (tools.ts resolves both the same way); one whose package.json names no version is refused.
  const pick = async (anyOf: { name: CompilerName }[]): Promise<{ name: CompilerName } | { error: string }> => {
    let issue: string | null = null;
    for (const { name } of anyOf) {
      let version: string | null;
      try {
        const found = await toolPackage(p.dir, name);
        if (found === null) continue;
        resolveFromProject(p.dir, name); // it has an entry to load
        version = found.version;
      } catch (err) {
        if (err instanceof ToolRefusedError) {
          issue ??= err.message;
          continue;
        }
        if (err instanceof ToolMissingError) continue;
        throw err;
      }
      const why = version === null ? `${name}'s package.json names no version, so izzy-ds can't check it` : compilerVersionIssue(name, version);
      if (why === null) return { name };
      issue ??= why;
    }
    return { error: issue ?? missing(anyOf[0]!.name) };
  };

  const ofLang = (lang: 'scss' | 'less') => sheets.filter((s) => s.lang === lang);
  for (const need of requiredCompilers({ scss: ofLang('scss').length > 0, less: ofLang('less').length > 0 })) {
    const own = ofLang(need.language);
    const pre = prepends[need.language];
    const chosen = pre.error !== null ? { error: pre.error } : await pick(need.anyOf);
    if ('error' in chosen) {
      failed.push(...[...new Set(own.map((s) => s.file))].map((file) => ({ file, error: chosen.error })));
      continue;
    }
    const note = (s: Sheet) => (s.block ? ` (<style lang="${s.lang}"> at line ${s.block.tagLine})` : '');
    const child = compileChild({ lang: need.language, compiler: chosen.name, root: p.root, dir: p.dir }, seconds);
    // One sheet, compiled in the child: its CSS checked and kept, or its error kept. The files it loaded, or null.
    const compileOne = async (sheet: Sheet): Promise<readonly string[] | null> => {
      const reply = await child.compile({
        file: sheet.file,
        abs: sheet.abs,
        source: pre.text + sheet.text,
        loadPaths: [path.dirname(sheet.abs), ...paths],
        lines: lineSpecOf(sheet),
      });
      if (!reply.ok) {
        // a load the trust-boundary hook refused in the child: the compiler can't be trusted for any entry, so the run
        // fails as a whole (runStylelint rejects, and stylelint gets one error unit)
        // the tool the hook named (else this compiler), routed to its compat unit as a refusal made in process
        if (reply.refused === true) throw routedRefusal(reply, chosen.name);
        failed.push({ file: sheet.file, error: reply.error + note(sheet) });
        return null;
      }
      const outside = reply.loaded.find((f) => !allowed(f)); // defence in depth: the child's importers refuse these first
      if (outside !== undefined) {
        failed.push({ file: sheet.file, error: `${sheet.file}: ${confine.refusal(outside)}${note(sheet)}` });
        return null; // its CSS holds that file: never linted, never shown
      }
      compiled.push(await entryOf(sheet, reply.css, reply.map, reply.loaded));
      return [sheet.abs, ...reply.loaded];
    };
    // Entries come from what was loaded: first every sheet no import names, then every other non-partial file sheet no
    // compiled entry actually loaded (a plain-CSS `@import`, a media query, `url()`, a `.css` file or a shadowed load
    // path names a sheet without loading it).
    let entries: Sheet[];
    try {
      const first = own.filter(isEntry);
      const loadedAll = new Set<string>();
      for (const sheet of first) for (const f of (await compileOne(sheet)) ?? []) loadedAll.add(f);
      const second = own.filter(
        (s) => !first.includes(s) && s.block === undefined && !(s.lang === 'scss' && path.posix.basename(s.file).startsWith('_')) && !loadedAll.has(s.abs),
      );
      for (const sheet of second) await compileOne(sheet);
      entries = [...first, ...second];
    } finally {
      await child.close();
    }
    if (need.language === 'less') {
      // A Less each() body is checked only in compiled CSS: one no compiled entry covers can't pass silently.
      const lessCompiled = compiled.filter((c) => entries.some((s) => s.file === c.entry));
      const broken = new Set(failed.map((f) => f.file));
      for (const sheet of own) {
        if (broken.has(sheet.file)) continue;
        const body = sheet.bodies.find((b) => !lessCompiled.some((c) => c.covers(sheet.file, b.from, b.to)));
        if (body !== undefined) {
          failed.push({ file: sheet.file, error: `Less each() at line ${body.from} is in no compiled CSS, so izzy-ds can't check it; unroll it or use a mixin` });
        }
      }
    }
  }
  return { compiled, failed };
}
