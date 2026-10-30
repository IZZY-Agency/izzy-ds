// The compiled check (Plan 4 Task 4, the Hybrid ruling): SCSS and Less entries compiled with the project's own
// compiler. Raw values can reach the CSS through constructs the source-level rules can't follow (`@each` lists,
// `@return` values, `@use … with (…)`, defaults passed down a nested `@include`, Less `each()`); the compiled CSS shows
// them, and its source map leads back to the line that wrote them. Only the CLI path (runStylelint) uses this; the
// editor config never compiles.
//
// APIs (installed types and docs): sass 1.106.1 `compileStringAsync(source, { syntax, url, loadPaths, importers,
// sourceMap, sourceMapIncludeSources, logger })` → `{ css, sourceMap, loadedUrls }`, errors `Exception { sassMessage,
// span: { url, start, text } }` (0-based lines); less 4.9.1 `render(input, { filename, paths, sourceMap:
// { outputSourceFiles } })` → `{ css, map, imports }` (map a JSON string), errors `{ message, filename, line }`
// (1-based).
import { Parser } from 'htmlparser2';
import { realpathSync } from 'node:fs';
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
  NodePackageImporter: new (entryPointDirectory?: string) => object;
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
// anywhere into the compiled CSS, and from there into a finding's snippet or the CI log. Every file they load must have
// a real path inside the repo (a node_modules link out of it, as a package store makes, counts as inside); Less
// @plugin, which runs JavaScript, and remote imports are refused.
const PLUGIN_BLOCKED = "Less @plugin runs JavaScript from the repo; izzy-ds doesn't run it";
const REMOTE_BLOCKED = 'remote imports are not fetched';
const refused = (root: string, file: string) => `import outside the repo refused: ${shown(root, file)}`;
const REMOTE = /^(?:https?:)?\/\//i;

function insideRepo(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return false;
  let real: string;
  try {
    real = realpathSync.native(file);
  } catch {
    return true; // not there: nothing is read
  }
  const realRel = path.relative(realpathSync.native(root), real);
  return (!realRel.startsWith('..') && !path.isAbsolute(realRel)) || rel.split(path.sep).includes('node_modules');
}

// A Less plugin (`render` option) that installs the confinement: a plugin loader that refuses every @plugin, a file
// manager that refuses remote imports, and one that loads files as Less does but refuses those outside the repo
// (imports, `(inline)` included, and data-uri()).
function lessGuard(less: LessModule, root: string) {
  const base = new less.FileManager();
  const fail = (message: string) => ({ type: 'File', message });
  const confined: LessFileManager = Object.assign(Object.create(base) as LessFileManager, {
    supports: (filename: string) => !REMOTE.test(filename),
    supportsSync: (filename: string) => !REMOTE.test(filename),
    loadFile(filename: string, dir: string, options: object, environment: object) {
      return Promise.resolve(base.loadFile(filename, dir, options, environment)).then((loaded) => {
        if (loaded.filename !== undefined && !insideRepo(root, loaded.filename)) throw fail(refused(root, loaded.filename));
        return loaded;
      });
    },
    loadFileSync(filename: string, dir: string, options: object, environment: object) {
      const loaded = base.loadFileSync(filename, dir, options, environment);
      if (loaded.filename !== undefined && !insideRepo(root, loaded.filename)) return { error: fail(refused(root, loaded.filename)) };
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

// `~pkg/path` (the webpack convention) is `<node_modules>/pkg/path`, from the package directory up.
function tildeImporter(dir: string) {
  return {
    async findFileUrl(url: string): Promise<URL | null> {
      if (!url.startsWith('~')) return null;
      const rest = url.slice(1);
      const name = packageOf(rest) ?? rest;
      const found = await findPackage(dir, name);
      return found === null ? null : pathToFileURL(path.join(found.dir, rest.slice(name.length)));
    },
  };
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

  // The prepend, read once: its text and where each file's lines start in it.
  let prependText = '';
  let prependLines = 0;
  const prependParts: { file: string; first: number; lines: number }[] = [];
  for (const file of opts.prepend) {
    const text = await readTextSafe(p.root, file);
    const body = text.endsWith('\n') ? text : `${text}\n`;
    const lines = body.split('\n').length - 1;
    prependParts.push({ file, first: prependLines + 1, lines });
    prependText += body;
    prependLines += lines;
  }

  // A sheet's compiled input is the prepend, then the sheet: its lines back to files.
  const lineMapOf = (sheet: Sheet): LineMap => (file, line) => {
    if (file !== sheet.abs) return { file, line };
    if (line > prependLines) return { file: sheet.abs, line: line - prependLines + sheet.offset };
    const part = prependParts.find((x) => line >= x.first && line < x.first + x.lines) ?? prependParts[0]!;
    return { file: path.join(p.root, part.file), line: line - part.first + 1 };
  };

  // Where a compiled finding goes. A run file is itself; a generated file is exempt; anything else (node_modules, a
  // repo file outside the run) goes to the import line that brought it in, matched exactly: first the import that
  // names the file, else one that names its package, among the entry and the run files it loaded.
  const placeOf = (sheet: Sheet, loaded: readonly string[], at: { file: string; line: number } | null): Place | null => {
    const entryLine = sheet.imports[0]?.line ?? sheet.block?.tagLine ?? 1;
    if (at === null) return { file: sheet.file, line: entryLine, from: 'an unmapped part of the output' };
    const rel = shown(p.root, at.file);
    if (inRun.has(rel)) return { file: rel, line: at.line };
    if (!path.isAbsolute(rel) && generated(rel)) return null;
    const pkg = path.isAbsolute(rel) ? null : packageOfFile(rel);
    const from = pkg ?? rel;
    const closure = [sheet, ...sheets.filter((s) => s !== sheet && loaded.includes(s.abs))];
    for (const s of closure) {
      const hit = s.imports.find((i) => candidates(s, i.target, opts.loadPaths).includes(rel));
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
  const entryOf = (sheet: Sheet, css: string, map: object | string | undefined, loaded: readonly string[]): CompiledEntry => {
    const lineMap = lineMapOf(sheet);
    const input = map === undefined ? null : new Input(css, { from: `${sheet.abs}.css`, map: { prev: map } });
    const origin = (line: number, column: number) => {
      const at = input?.origin(line, column);
      return at === undefined || at === false || at.file === undefined ? null : lineMap(at.file, at.line);
    };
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
      place: (line, column) => placeOf(sheet, loaded, origin(line, column)),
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
    const chosen = await pick(need.anyOf);
    if ('error' in chosen) {
      failed.push(...[...new Set(own.map((s) => s.file))].map((file) => ({ file, error: chosen.error })));
      continue;
    }
    const note = (s: Sheet) => (s.block ? ` (<style lang="${s.lang}"> at line ${s.block.tagLine})` : '');
    if (need.language === 'scss') {
      const mod = await importFromProject<SassModule & { default?: SassModule }>(p.dir, chosen.name);
      const sass = typeof mod.compileStringAsync === 'function' ? mod : mod.default!;
      for (const sheet of own.filter(isEntry)) {
        try {
          const out = await sass.compileStringAsync(prependText + sheet.text, {
            syntax: 'scss',
            url: pathToFileURL(sheet.abs),
            loadPaths: [path.dirname(sheet.abs), ...paths],
            importers: [new sass.NodePackageImporter(p.dir), tildeImporter(p.dir)],
            sourceMap: true,
            sourceMapIncludeSources: false,
            style: 'expanded',
            ...(sass.Logger ? { logger: sass.Logger.silent } : {}),
          });
          const loaded = (out.loadedUrls ?? []).filter((u) => u.protocol === 'file:').map((u) => fileURLToPath(u));
          const outside = loaded.find((f) => !insideRepo(p.root, f));
          if (outside !== undefined) {
            failed.push({ file: sheet.file, error: `${sheet.file}: ${refused(p.root, outside)}${note(sheet)}` });
            continue; // its CSS holds that file: never linted, never shown
          }
          compiled.push(entryOf(sheet, out.css, out.sourceMap, loaded));
        } catch (err) {
          const url = (err as { span?: { url?: URL } }).span?.url;
          const at = url?.protocol === 'file:' ? fileURLToPath(url) : null;
          const error = at !== null && !insideRepo(p.root, at) ? `${sheet.file}: ${refused(p.root, at)}` : sassError(p.root, sheet.file, err, lineMapOf(sheet));
          failed.push({ file: sheet.file, error: error + note(sheet) });
        }
      }
    } else {
      const mod = await importFromProject<{ default?: LessModule } & Partial<LessModule>>(p.dir, chosen.name);
      const compiler = (typeof mod.render === 'function' ? mod : mod.default) as LessModule;
      const entries = own.filter(isEntry);
      for (const sheet of entries) {
        try {
          const out = await compiler.render(prependText + sheet.text, {
            filename: sheet.abs,
            paths: [path.dirname(sheet.abs), ...paths],
            sourceMap: { outputSourceFiles: false },
            plugins: [lessGuard(compiler, p.root)],
          });
          compiled.push(entryOf(sheet, out.css, out.map, (out.imports ?? []).map((f) => path.resolve(path.dirname(sheet.abs), f))));
        } catch (err) {
          failed.push({ file: sheet.file, error: lessError(p.root, sheet.file, err, lineMapOf(sheet)) + note(sheet) });
        }
      }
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
