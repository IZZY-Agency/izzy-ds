// The compiled check (Plan 4 Task 4, the Hybrid ruling): SCSS and Less entries compiled with the project's own
// compiler. Raw values can reach the CSS through constructs the source-level rules can't follow (`@each` lists,
// `@return` values, `@use … with (…)`, defaults passed down a nested `@include`, Less `each()`); the compiled CSS shows
// them, and its source map leads back to the line that wrote them. Only the CLI path (runStylelint) uses this; the
// editor config never compiles.
//
// APIs (installed types and docs): sass 1.106.1 `compileStringAsync(source, { syntax, url, importer, importers,
// sourceMap, sourceMapIncludeSources, logger })` → `{ css, sourceMap, loadedUrls }`, an importer `{ canonicalize(url,
// { fromImport }), load(url) → { contents, syntax, sourceMapUrl } }` (relative loads go to the entry's `importer`,
// then `importers` in order; with no `loadPaths` nothing else is read), errors `Exception { sassMessage, span: { url,
// start, text }, sassStack }` (0-based lines); less 4.9.1 `render(input, { filename, paths, sourceMap:
// { outputSourceFiles } })` → `{ css, map, imports }` (map a JSON string), errors `{ message, filename, line }`
// (1-based).
import { Parser } from 'htmlparser2';
import { realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Input, type Document, type Root } from 'postcss';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, installedVersion } from '../packages.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import { compilerVersionIssue, importFromProject, requiredCompilers, type CompilerName } from '../tools.js';
import { loadSyntax } from './feeds.js';
import { lineOf, lineStarts } from './lines.js';
import { hasParamsBody, type PreprocessorNode } from './preprocessor.js';
import { resolveOptional } from './stylelint-config.js';
import { blankFrontmatter } from './suppressions.js';

/** Where a compiled finding goes: a run file and line; `from` names what it came from when that isn't in the run. */
export interface Place {
  file: string;
  line: number;
  column?: number; // the mapped column, when the finding sits in a run file
  from?: string;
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
}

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
  supports(filename: string): boolean;
  supportsSync(filename: string): boolean;
  loadFile(filename: string, dir: string, options: object, environment: object, callback?: unknown): Promise<{ filename: string }> | { filename?: string };
  loadFileSync(filename: string, dir: string, options: object, environment: object): { filename?: string; error?: unknown };
}

// Confinement. The compilers read what the project's stylesheets name, so a crafted import could pull a file from
// anywhere into the compiled CSS, and from there into a finding's snippet or the CI log. Every file they load is
// checked with `readAllowed` before it is read (a package linked out of the repo's own, real node_modules, as a pnpm
// store makes, is allowed); Less @plugin, which runs JavaScript, and remote imports are refused.
const PLUGIN_BLOCKED = "Less @plugin runs JavaScript from the repo; izzy-ds doesn't run it";
const REMOTE_BLOCKED = 'remote imports are not fetched';
const refused = (root: string, file: string) => `import outside the repo refused: ${shown(root, file)}`;
const REMOTE = /^(?:https?:)?\/\//i;

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Whether a compiler may read `file`: its path is in the repo, and so is its real path; or it lies under the repo's own
 * `node_modules` (`<root>/node_modules`, `<root>/<packageDir>/node_modules`), which must be a real directory there, not
 * a link, though the packages in it may link out (a pnpm store). A `node_modules` anywhere else has no exemption.
 */
export function readAllowed(root: string, packageDir: string | null, file: string): boolean {
  if (!within(root, file)) return false;
  let real: string;
  let realRoot: string;
  try {
    realRoot = realpathSync.native(root);
    real = realpathSync.native(file);
  } catch {
    return true; // not there: nothing is read
  }
  if (within(realRoot, real)) return true;
  for (const dir of [root, ...(packageDir === null ? [] : [path.join(root, packageDir)])]) {
    const modules = path.join(dir, 'node_modules');
    if (!within(modules, file)) continue;
    try {
      if (realpathSync.native(modules) === path.join(realRoot, path.relative(root, modules))) return true;
    } catch {
      // no node_modules there
    }
  }
  return false;
}
export type Allowed = (file: string) => boolean;

// A Less plugin (`render` option) that installs the confinement: a plugin loader that refuses every @plugin, a file
// manager that refuses remote imports, and one that loads files as Less does but refuses those outside the repo
// (imports, `(inline)` included, and data-uri()).
function lessGuard(less: LessModule, root: string, allowed: Allowed) {
  const base = new less.FileManager();
  const fail = (message: string) => ({ type: 'File', message });
  const confined: LessFileManager = Object.assign(Object.create(base) as LessFileManager, {
    supports: (filename: string) => !REMOTE.test(filename),
    supportsSync: (filename: string) => !REMOTE.test(filename),
    loadFile(filename: string, dir: string, options: object, environment: object) {
      return Promise.resolve(base.loadFile(filename, dir, options, environment)).then((loaded) => {
        if (loaded.filename !== undefined && !allowed(loaded.filename)) throw fail(refused(root, loaded.filename));
        return loaded;
      });
    },
    loadFileSync(filename: string, dir: string, options: object, environment: object) {
      const loaded = base.loadFileSync(filename, dir, options, environment);
      if (loaded.filename !== undefined && !allowed(loaded.filename)) return { error: fail(refused(root, loaded.filename)) };
      return loaded;
    },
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
function importTargets(node: PreprocessorNode, lang: 'scss' | 'less'): string[] {
  if (node.type !== 'atrule') return [];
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

// A package's stylesheet for `pkg:name[/path]` (as Sass's NodePackageImporter reads it): the path inside the package,
// else its package.json `exports` (the `sass`, `style` or `default` condition of `.`), `sass` or `style` field, else its
// index file.
async function packageStylesheet(dir: string, spec: string): Promise<string[]> {
  const name = packageOf(spec);
  if (name === null) return [];
  const found = await findPackage(dir, name);
  if (found === null) return [];
  const sub = spec.slice(name.length).replace(/^\//, '');
  if (sub !== '') return sassLookup(path.join(found.dir, sub));
  const json = found.json as { exports?: unknown; sass?: unknown; style?: unknown };
  const dot = typeof json.exports === 'string' ? json.exports : (json.exports as Record<string, unknown> | undefined)?.['.'];
  const fromExports = typeof dot === 'string' ? dot : (['sass', 'style', 'default'].map((c) => (dot as Record<string, unknown> | undefined)?.[c]).find((v) => typeof v === 'string') as string | undefined);
  const field = [fromExports, json.sass, json.style].find((v): v is string => typeof v === 'string');
  return field !== undefined ? sassLookup(path.join(found.dir, field)) : sassLookup(path.join(found.dir, 'index'));
}

/**
 * The one importer Sass loads through (the entry's `importer` and the only one in `importers`, in place of
 * `loadPaths`): relative and `file:` loads, load paths, `~pkg/…` and `pkg:` all resolve here, and every candidate's
 * real path is checked before it is returned or read, so Sass never opens a file outside the repo.
 */
function confinedSassImporter(p: WebProject, loadPaths: readonly string[], allowed: Allowed) {
  const check = (file: string) => {
    if (!allowed(file)) throw new Error(refused(p.root, file));
    return pathToFileURL(file);
  };
  // Every candidate is checked first, so even an ambiguity names no outside file it would have read.
  const one = (found: string[]): URL | null => {
    for (const f of found) check(f);
    if (found.length > 1) throw new Error(`It's not clear which file to import. Found: ${found.map((f) => shown(p.root, f)).join(', ')}`);
    return found.length === 0 ? null : check(found[0]!);
  };
  return {
    async canonicalize(url: string, context?: { fromImport?: boolean }): Promise<URL | null> {
      const fromImport = context?.fromImport === true;
      if (url.startsWith('file:')) return one(sassLookup(fileURLToPath(url), fromImport));
      if (url.startsWith('pkg:') || url.startsWith('~')) return one(await packageStylesheet(p.dir, url.replace(/^pkg:/, '').replace(/^~/, '')));
      if (/^[a-z][\w+.-]*:/i.test(url)) return null; // another scheme (sass: is Sass's own)
      for (const dir of loadPaths) {
        const found = one(sassLookup(path.join(dir, url), fromImport));
        if (found !== null) return found;
      }
      return null;
    },
    async load(url: URL): Promise<{ contents: string; syntax: 'scss' | 'indented' | 'css'; sourceMapUrl: URL }> {
      const file = fileURLToPath(url);
      check(file);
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
      else if (/\.(?:scss|sass|css)$/i.test(token)) files.push(path.resolve(token));
    }
  }
  return files.some((f) => !allowed(f));
}

const missing = (compiler: string) => `${compiler} isn't installed; the compiled check can't run`;

/**
 * Compiles a run's SCSS and Less with the project's own compiler (`sass`, else `sass-embedded`; `less`): every entry
 * (a stylesheet no other run stylesheet imports, an SCSS partial never) and every `<style lang="scss|less">` block of
 * its markup files, each with `prepend` injected first. Load paths: the stylesheet's directory, then `loadPaths`. An
 * entry that doesn't compile puts its file in `failed` with the compiler's first error line; with no compiler of a
 * supported version installed, every file of that language does.
 */
export async function compileEntries(p: WebProject, files: readonly string[], opts: CompileOptions): Promise<CompileOutcome> {
  const compiled: CompiledEntry[] = [];
  const failed: CompileOutcome['failed'] = [];
  const paths = opts.loadPaths.map((l) => path.join(p.root, l));
  const packageDir = within(p.root, p.dir) ? path.relative(p.root, p.dir) : null;
  const allowed: Allowed = (file) => readAllowed(p.root, packageDir, file);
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
  const prepends = { scss: { text: '', lines: 0, parts: [] as { file: string; first: number; lines: number }[], error: null as string | null }, less: { text: '', lines: 0, parts: [] as { file: string; first: number; lines: number }[], error: null as string | null } };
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
  const lineMapOf = (sheet: Sheet): LineMap => (file, line) => {
    const pre = prepends[sheet.lang];
    if (file !== sheet.abs) return { file, line };
    if (line > pre.lines) return { file: sheet.abs, line: line - pre.lines + sheet.offset };
    const part = pre.parts.find((x) => line >= x.first && line < x.first + x.lines) ?? pre.parts[0]!;
    return { file: path.join(p.root, part.file), line: line - part.first + 1 };
  };

  // Where a compiled finding goes. A run file is itself; a generated file is exempt; anything else (node_modules, a
  // repo file outside the run) goes to the import line that brought it in, matched exactly: first the import that
  // names the file, else one that names its package, among the entry and the run files it loaded.
  const placeOf = (sheet: Sheet, loaded: readonly string[], outsideRun: readonly Sheet[], at: { file: string; line: number; column?: number } | null): Place | null => {
    const entryLine = sheet.imports[0]?.line ?? sheet.block?.tagLine ?? 1;
    if (at === null) return { file: sheet.file, line: entryLine, from: 'an unmapped part of the output' };
    const rel = shown(p.root, at.file);
    if (inRun.has(rel)) return { file: rel, line: at.line, ...(at.column !== undefined ? { column: at.column } : {}) };
    if (!path.isAbsolute(rel) && generated(rel)) return null;
    const pkg = path.isAbsolute(rel) ? null : packageOfFile(rel);
    const from = pkg ?? rel;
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
      if (hit) return { file: s.file, line: hit.line, from };
    }
    if (pkg !== null) {
      for (const s of closure) {
        const hit = s.imports.find((i) => packageOf(i.target) === pkg);
        if (hit) return { file: s.file, line: hit.line, from };
      }
    }
    return { file: sheet.file, line: entryLine, from };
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

  // The compiler serving a language: the first installed one in its supported range.
  const pick = async (anyOf: { name: CompilerName }[]): Promise<{ name: CompilerName } | { error: string }> => {
    let issue: string | null = null;
    for (const { name } of anyOf) {
      if (resolveOptional(p.dir, name) === null) continue;
      const version = await installedVersion(p.dir, name);
      const why = version === null ? null : compilerVersionIssue(name, version);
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
    // Entries come from what was loaded: first every sheet no import names, then every other non-partial file sheet no
    // compiled entry actually loaded (a plain-CSS `@import`, a media query, `url()`, a `.css` file or a shadowed load
    // path names a sheet without loading it).
    const passes = async (compileOne: (sheet: Sheet) => Promise<readonly string[] | null>): Promise<Sheet[]> => {
      const first = own.filter(isEntry);
      const loadedAll = new Set<string>();
      for (const sheet of first) for (const f of (await compileOne(sheet)) ?? []) loadedAll.add(f);
      const second = own.filter(
        (s) => !first.includes(s) && s.block === undefined && !(s.lang === 'scss' && path.posix.basename(s.file).startsWith('_')) && !loadedAll.has(s.abs),
      );
      for (const sheet of second) await compileOne(sheet);
      return [...first, ...second];
    };
    if (need.language === 'scss') {
      const mod = await importFromProject<SassModule & { default?: SassModule }>(p.dir, chosen.name);
      const sass = typeof mod.compileStringAsync === 'function' ? mod : mod.default!;
      await passes(async (sheet) => {
        try {
          const importer = confinedSassImporter(p, [path.dirname(sheet.abs), ...paths], allowed);
          const out = await sass.compileStringAsync(pre.text + sheet.text, {
            syntax: 'scss',
            url: pathToFileURL(sheet.abs),
            importer,
            importers: [importer],
            sourceMap: true,
            sourceMapIncludeSources: false,
            style: 'expanded',
            ...(sass.Logger ? { logger: sass.Logger.silent } : {}),
          });
          const loaded = (out.loadedUrls ?? []).filter((u) => u.protocol === 'file:').map((u) => fileURLToPath(u));
          const outside = loaded.find((f) => !allowed(f)); // defence in depth: the importer refuses these first
          if (outside !== undefined) {
            failed.push({ file: sheet.file, error: `${sheet.file}: ${refused(p.root, outside)}${note(sheet)}` });
            return null; // its CSS holds that file: never linted, never shown
          }
          compiled.push(await entryOf(sheet, out.css, out.sourceMap, loaded));
          return [sheet.abs, ...loaded];
        } catch (err) {
          // Defence in depth: an error that came through an outside file says so, and nothing it printed.
          const error = outsideTrace(err, allowed) ? `${sheet.file}: compile error in an import outside the repo` : sassError(p.root, sheet.file, err, lineMapOf(sheet));
          failed.push({ file: sheet.file, error: error + note(sheet) });
          return null;
        }
      });
    } else {
      const mod = await importFromProject<{ default?: LessModule } & Partial<LessModule>>(p.dir, chosen.name);
      const compiler = (typeof mod.render === 'function' ? mod : mod.default) as LessModule;
      const entries = await passes(async (sheet) => {
        try {
          const out = await compiler.render(pre.text + sheet.text, {
            filename: sheet.abs,
            paths: [path.dirname(sheet.abs), ...paths],
            sourceMap: { outputSourceFiles: false },
            plugins: [lessGuard(compiler, p.root, allowed)],
          });
          const loaded = (out.imports ?? []).map((f) => path.resolve(path.dirname(sheet.abs), f));
          compiled.push(await entryOf(sheet, out.css, out.map, loaded));
          return [sheet.abs, ...loaded];
        } catch (err) {
          failed.push({ file: sheet.file, error: lessError(p.root, sheet.file, err, lineMapOf(sheet)) + note(sheet) });
          return null;
        }
      });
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
