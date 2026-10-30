// The compiled check (Plan 4 Task 4, the Hybrid ruling): SCSS and Less entries compiled with the project's own
// compiler. Raw values can reach the CSS through constructs the source-level rules can't follow (`@each` lists,
// `@return` values, `@use … with (…)`, defaults passed down a nested `@include`, Less `each()`); the compiled CSS shows
// them, and its source map leads back to the line that wrote them. Only the CLI path (runStylelint) uses this; the
// editor config never compiles.
//
// APIs (installed types and docs): sass 1.106.1 `compileAsync(path, { loadPaths, importers, sourceMap,
// sourceMapIncludeSources, logger })` → `{ css, sourceMap }`, errors `Exception { sassMessage, span: { url, start } }`
// (0-based lines); less 4.9.1 `render(input, { filename, paths, sourceMap: { outputSourceFiles } })` → `{ css, map }`
// (map a JSON string), errors `{ message, filename, line }` (1-based).
import { Parser } from 'htmlparser2';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Input } from 'postcss';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage, installedVersion } from '../packages.js';
import { MARKUP_EXT, type WebProject } from '../project.js';
import { compilerVersionIssue, importFromProject, requiredCompilers, type CompilerName } from '../tools.js';
import { lineOf, lineStarts } from './lines.js';
import { resolveOptional } from './stylelint-config.js';
import { blankFrontmatter } from './suppressions.js';

export interface CompiledEntry {
  entry: string; // repo-relative: the stylesheet, or the markup file holding the block
  label: string; // how messages name it: the entry, or `<file> <style lang="scss"> at line <n>`
  css: string;
  /** Where a compiled position (1-based line and column) came from: an absolute file and its 1-based line, or null. */
  origin(line: number, column: number): { file: string; line: number } | null;
}
export interface CompileOutcome {
  compiled: CompiledEntry[];
  failed: { file: string; error: string }[];
}

interface SassModule {
  compileAsync(file: string, options: Record<string, unknown>): Promise<{ css: string; sourceMap?: object }>;
  compileStringAsync(source: string, options: Record<string, unknown>): Promise<{ css: string; sourceMap?: object }>;
  NodePackageImporter: new (entryPointDirectory?: string) => object;
  Logger?: { silent: object };
}
interface LessModule {
  render(input: string, options: Record<string, unknown>): Promise<{ css: string; map?: string }>;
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

/** The SCSS entries of a run: every `.scss` file that isn't a partial (`_name.scss`). */
export function scssEntries(files: readonly string[]): string[] {
  return files.filter((f) => extOf(f) === '.scss' && !path.posix.basename(f).startsWith('_'));
}

const LESS_IMPORT = /@import\s*(?:\([^)]*\)\s*)?(?:url\(\s*)?(['"])([^'"]+)\1/g;

/** The Less entries of a run: every `.less` file no other `.less` file in the run imports (relative or via a load path). */
export async function lessEntries(root: string, files: readonly string[], loadPaths: readonly string[]): Promise<string[]> {
  const less = files.filter((f) => extOf(f) === '.less');
  const inRun = new Set(less);
  const imported = new Set<string>();
  for (const file of less) {
    let text: string;
    try {
      text = await readTextSafe(root, file);
    } catch {
      continue; // unreadable: it stays an entry, and its compile reports why
    }
    for (const m of text.matchAll(LESS_IMPORT)) {
      const target = path.posix.extname(m[2]!) === '' ? `${m[2]!}.less` : m[2]!;
      for (const base of [path.posix.dirname(file), ...loadPaths]) {
        const candidate = path.posix.normalize(path.posix.join(base, target));
        if (candidate !== file && inRun.has(candidate)) imported.add(candidate);
      }
    }
  }
  return less.filter((f) => !imported.has(f));
}

// A repo-relative POSIX path, or the absolute one when outside the repo.
function shown(root: string, file: string): string {
  const rel = path.relative(root, file);
  return rel.startsWith('..') || path.isAbsolute(rel) ? file : rel.split(path.sep).join('/');
}

const firstLine = (err: unknown) => (err instanceof Error ? err.message : String(err)).split('\n')[0]!;

// A block's lines are its markup file's, `offset` lines down.
interface InBlock {
  abs: string;
  offset: number;
}
const lineIn = (file: string, line: number, block?: InBlock) => (block !== undefined && file === block.abs ? line + block.offset : line);

function sassError(root: string, entry: string, err: unknown, block?: InBlock): string {
  const e = err as { sassMessage?: unknown; span?: { url?: URL; start?: { line?: number } } };
  if (typeof e.sassMessage === 'string' && typeof e.span?.start?.line === 'number') {
    const file = e.span.url !== undefined ? fileURLToPath(e.span.url) : (block?.abs ?? path.join(root, entry));
    return `${shown(root, file)}:${lineIn(file, e.span.start.line + 1, block)}: ${e.sassMessage}`;
  }
  return `${entry}: ${firstLine(err)}`;
}

function lessError(root: string, entry: string, err: unknown, block?: InBlock): string {
  const e = err as { message?: unknown; filename?: unknown; line?: unknown };
  if (typeof e.message === 'string' && typeof e.line === 'number') {
    const file = path.resolve(root, typeof e.filename === 'string' ? e.filename : (block?.abs ?? path.join(root, entry)));
    return `${shown(root, file)}:${lineIn(file, e.line, block)}: ${e.message}`;
  }
  return `${entry}: ${firstLine(err)}`;
}

// `~pkg/path` (the webpack convention) is `<node_modules>/pkg/path`, from the package directory up.
function tildeImporter(dir: string) {
  return {
    async findFileUrl(url: string): Promise<URL | null> {
      if (!url.startsWith('~')) return null;
      const rest = url.slice(1);
      const parts = rest.split('/');
      const name = rest.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!;
      const found = await findPackage(dir, name);
      return found === null ? null : pathToFileURL(path.join(found.dir, rest.slice(name.length)));
    },
  };
}

// Maps compiled positions back through a compiler's source map (postcss's Input reads it with source-map-js).
function originOf(css: string, cssFile: string, map: object | string | undefined): CompiledEntry['origin'] {
  if (map === undefined) return () => null;
  const input = new Input(css, { from: cssFile, map: { prev: map } });
  return (line, column) => {
    const at = input.origin(line, column);
    return at === false || at.file === undefined ? null : { file: at.file, line: at.line };
  };
}

const missing = (compiler: string) => `${compiler} isn't installed; the compiled check can't run`;

// A block's compiled origin: lines in the block itself are moved to the markup file's lines.
const shifted = (origin: CompiledEntry['origin'], file: string, offset: number): CompiledEntry['origin'] => (line, column) => {
  const at = origin(line, column);
  return at !== null && at.file === file ? { file, line: at.line + offset } : at;
};

interface Block {
  file: string; // repo-relative markup file
  abs: string;
  block: MarkupStyleBlock;
  offset: number; // markup line of the block's first content line, minus one
}

/**
 * Compiles a run's SCSS and Less with the project's own compiler (`sass`, else `sass-embedded`; `less`): its entries,
 * and each `<style lang="scss|less">` block of its markup files as a standalone entry (load paths: the markup file's
 * directory, then `preprocessor.loadPaths`). An entry or block that doesn't compile puts its file in `failed` with the
 * compiler's first error line; with no compiler installed, or one outside its supported range, every file of that
 * language does.
 */
export async function compileEntries(p: WebProject, files: readonly string[], loadPaths: readonly string[]): Promise<CompileOutcome> {
  const compiled: CompiledEntry[] = [];
  const failed: CompileOutcome['failed'] = [];
  const paths = loadPaths.map((l) => path.join(p.root, l));

  const blocks: Block[] = [];
  for (const file of files.filter((f) => MARKUP_EXT.has(extOf(f)))) {
    let text: string;
    try {
      text = await readTextSafe(p.root, file);
    } catch {
      continue; // the source pass reports an unreadable file
    }
    const starts = lineStarts(text);
    for (const block of markupStyleBlocks(text, extOf(file) === '.astro')) {
      if ((block.lang === 'scss' || block.lang === 'less') && !block.external) {
        blocks.push({ file, abs: path.join(p.root, file), block, offset: lineOf(starts, block.contentStart) - 1 });
      }
    }
  }
  const of = (lang: 'scss' | 'less') => ({
    files: files.filter((f) => extOf(f) === `.${lang}`),
    blocks: blocks.filter((b) => b.block.lang === lang),
  });

  // The compiler serving a language: the first installed one; a reason it can't run otherwise.
  const pick = async (anyOf: { name: CompilerName }[]): Promise<{ name: CompilerName } | { error: string }> => {
    const name = anyOf.find((c) => resolveOptional(p.dir, c.name) !== null)?.name;
    if (name === undefined) return { error: missing(anyOf[0]!.name) };
    const version = await installedVersion(p.dir, name);
    const issue = version === null ? null : compilerVersionIssue(name, version);
    return issue === null ? { name } : { error: issue };
  };

  for (const need of requiredCompilers({ scss: of('scss').files.length + of('scss').blocks.length > 0, less: of('less').files.length + of('less').blocks.length > 0 })) {
    const { files: own, blocks: inMarkup } = of(need.language);
    const chosen = await pick(need.anyOf);
    if ('error' in chosen) {
      const affected = [...new Set([...own, ...inMarkup.map((b) => b.file)])];
      failed.push(...affected.map((file) => ({ file, error: chosen.error })));
      continue;
    }
    const blockNote = (b: Block) => ` (<style lang="${b.block.lang}"> at line ${b.block.tagLine})`;
    const label = (b: Block) => `${b.file} <style lang="${b.block.lang}"> at line ${b.block.tagLine}`;

    if (need.language === 'scss') {
      const mod = await importFromProject<SassModule & { default?: SassModule }>(p.dir, chosen.name);
      const sass = typeof mod.compileAsync === 'function' ? mod : mod.default!;
      const common = (dirs: string[]) => ({
        loadPaths: [...dirs, ...paths],
        importers: [new sass.NodePackageImporter(p.dir), tildeImporter(p.dir)],
        sourceMap: true,
        sourceMapIncludeSources: false,
        style: 'expanded',
        ...(sass.Logger ? { logger: sass.Logger.silent } : {}),
      });
      for (const entry of scssEntries(own)) {
        const abs = path.join(p.root, entry);
        try {
          const out = await sass.compileAsync(abs, common([]));
          compiled.push({ entry, label: entry, css: out.css, origin: originOf(out.css, `${abs}.css`, out.sourceMap) });
        } catch (err) {
          failed.push({ file: entry, error: sassError(p.root, entry, err) });
        }
      }
      for (const b of inMarkup) {
        try {
          const out = await sass.compileStringAsync(b.block.content, { ...common([path.dirname(b.abs)]), syntax: 'scss', url: pathToFileURL(b.abs) });
          compiled.push({ entry: b.file, label: label(b), css: out.css, origin: shifted(originOf(out.css, `${b.abs}.css`, out.sourceMap), b.abs, b.offset) });
        } catch (err) {
          failed.push({ file: b.file, error: sassError(p.root, b.file, err, { abs: b.abs, offset: b.offset }) + blockNote(b) });
        }
      }
    } else {
      const mod = await importFromProject<{ default?: LessModule } & Partial<LessModule>>(p.dir, chosen.name);
      const compiler = (typeof mod.render === 'function' ? mod : mod.default) as LessModule;
      const render = (text: string, abs: string) => compiler.render(text, { filename: abs, paths: [path.dirname(abs), ...paths], sourceMap: { outputSourceFiles: false } });
      for (const entry of await lessEntries(p.root, own, loadPaths)) {
        const abs = path.join(p.root, entry);
        try {
          const out = await render(await readTextSafe(p.root, entry), abs);
          compiled.push({ entry, label: entry, css: out.css, origin: originOf(out.css, abs.replace(/\.less$/i, '.css'), out.map) });
        } catch (err) {
          failed.push({ file: entry, error: lessError(p.root, entry, err) });
        }
      }
      for (const b of inMarkup) {
        try {
          const out = await render(b.block.content, b.abs);
          compiled.push({ entry: b.file, label: label(b), css: out.css, origin: shifted(originOf(out.css, `${b.abs}.css`, out.map), b.abs, b.offset) });
        } catch (err) {
          failed.push({ file: b.file, error: lessError(p.root, b.file, err, { abs: b.abs, offset: b.offset }) + blockNote(b) });
        }
      }
    }
  }
  return { compiled, failed };
}
