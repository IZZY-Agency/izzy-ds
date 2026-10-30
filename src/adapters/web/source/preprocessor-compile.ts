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
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Input } from 'postcss';
import { readTextSafe } from '../../../core/safe-fs.js';
import { findPackage } from '../packages.js';
import type { WebProject } from '../project.js';
import { importFromProject } from '../tools.js';
import { resolveOptional } from './stylelint-config.js';

export interface CompiledEntry {
  entry: string; // repo-relative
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
  NodePackageImporter: new (entryPointDirectory?: string) => object;
  Logger?: { silent: object };
}
interface LessModule {
  render(input: string, options: Record<string, unknown>): Promise<{ css: string; map?: string }>;
}

const extOf = (file: string) => path.posix.extname(file).toLowerCase();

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

function sassError(root: string, entry: string, err: unknown): string {
  const e = err as { sassMessage?: unknown; span?: { url?: URL; start?: { line?: number } } };
  if (typeof e.sassMessage === 'string' && typeof e.span?.start?.line === 'number') {
    const file = e.span.url !== undefined ? fileURLToPath(e.span.url) : path.join(root, entry);
    return `${shown(root, file)}:${e.span.start.line + 1}: ${e.sassMessage}`;
  }
  return `${entry}: ${firstLine(err)}`;
}

function lessError(root: string, entry: string, err: unknown): string {
  const e = err as { message?: unknown; filename?: unknown; line?: unknown };
  if (typeof e.message === 'string' && typeof e.line === 'number') {
    const file = typeof e.filename === 'string' ? e.filename : path.join(root, entry);
    return `${shown(root, path.resolve(root, file))}:${e.line}: ${e.message}`;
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

/**
 * Compiles a run's SCSS and Less entries with the project's own compiler (`sass`, else `sass-embedded`; `less`).
 * An entry that doesn't compile goes to `failed` with the compiler's first error line; with no compiler installed,
 * every file of that language does.
 */
export async function compileEntries(p: WebProject, files: readonly string[], loadPaths: readonly string[]): Promise<CompileOutcome> {
  const compiled: CompiledEntry[] = [];
  const failed: CompileOutcome['failed'] = [];
  const paths = loadPaths.map((l) => path.join(p.root, l));

  const scss = files.filter((f) => extOf(f) === '.scss');
  if (scss.length > 0) {
    const name = resolveOptional(p.dir, 'sass') !== null ? 'sass' : resolveOptional(p.dir, 'sass-embedded') !== null ? 'sass-embedded' : null;
    if (name === null) {
      failed.push(...scss.map((file) => ({ file, error: missing('sass') })));
    } else {
      const mod = await importFromProject<SassModule & { default?: SassModule }>(p.dir, name);
      const sass = typeof mod.compileAsync === 'function' ? mod : mod.default!;
      for (const entry of scssEntries(files)) {
        const abs = path.join(p.root, entry);
        try {
          const out = await sass.compileAsync(abs, {
            loadPaths: paths,
            importers: [new sass.NodePackageImporter(p.dir), tildeImporter(p.dir)],
            sourceMap: true,
            sourceMapIncludeSources: false,
            style: 'expanded',
            ...(sass.Logger ? { logger: sass.Logger.silent } : {}),
          });
          compiled.push({ entry, css: out.css, origin: originOf(out.css, `${abs}.css`, out.sourceMap) });
        } catch (err) {
          failed.push({ file: entry, error: sassError(p.root, entry, err) });
        }
      }
    }
  }

  const less = files.filter((f) => extOf(f) === '.less');
  if (less.length > 0) {
    if (resolveOptional(p.dir, 'less') === null) {
      failed.push(...less.map((file) => ({ file, error: missing('less') })));
    } else {
      const mod = await importFromProject<{ default?: LessModule } & Partial<LessModule>>(p.dir, 'less');
      const compiler = (typeof mod.render === 'function' ? mod : mod.default) as LessModule;
      for (const entry of await lessEntries(p.root, files, loadPaths)) {
        const abs = path.join(p.root, entry);
        try {
          const text = await readTextSafe(p.root, entry);
          const out = await compiler.render(text, { filename: abs, paths, sourceMap: { outputSourceFiles: false } });
          const cssFile = abs.replace(/\.less$/i, '.css');
          compiled.push({ entry, css: out.css, origin: originOf(out.css, cssFile, out.map) });
        } catch (err) {
          failed.push({ file: entry, error: lessError(p.root, entry, err) });
        }
      }
    }
  }
  return { compiled, failed };
}
