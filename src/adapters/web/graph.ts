// Web module graph (Plan 4 Task 10): the import closure of each file, for Plan 2's change expansion and digests.
// Conservative by design: a missing edge is a stale cached pass, so anything that cannot be resolved to repo files
// (an unresolvable relative or aliased specifier, a non-literal dynamic import, an unmappable glob alias) makes the
// whole call return null.
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { ResolverFactory } from 'oxc-resolver';
import type { AdapterContext } from '../../core/adapter.js';
import { walkRepo, type RepoGap } from '../../core/glob.js';
import { readTextSafe, resolveInside, toRepoPath } from '../../core/safe-fs.js';
import type { WebOptions } from './options.js';
import { classifyProject, readWebProject, type WebProject } from './project.js';
import { htmlStylesheetLinks } from './source/templates/html.js';
import { astroScriptSources } from './source/templates/astro.js';
import { scriptRefusal } from './source/templates/nesting.js';
import { parseTemplate, scriptBlocksOf, styleBlocksOf, type ScriptBlock } from './source/templates/index.js';
import { byCodePoint } from '../../core/order.js';

// globs: the patterns of each glob call, one group per call; a `!` pattern excludes within its own call only (review
// round 2, Y02)
export interface Imports { specifiers: string[]; globs: string[][]; unknownDynamic: boolean }

type Lang = 'ts' | 'tsx' | 'js' | 'jsx';
const SCRIPT_LANG: Record<string, Lang> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'jsx', '.mjs': 'jsx', '.cjs': 'jsx', '.jsx': 'jsx', // JSX is legal in .js under Next, Vite and webpack
};
const MARKUP_EXT = new Set(['.astro', '.vue', '.svelte', '.html', '.htm', '.xhtml']);
const HTML_EXT = new Set(['.html', '.htm', '.xhtml']);
const CSS_EXT = new Set(['.css', '.pcss', '.postcss', '.scss', '.sass', '.less']);
const PLAIN_CSS_EXT = new Set(['.css', '.pcss', '.postcss']);
const SASS_EXT = new Set(['.scss', '.sass', '.less']);
const extOf = (file: string) => path.posix.extname(file).toLowerCase();

// ---- resolver ----

// Resolvers for the process, like tools.ts: they cache the filesystem, so a long-lived caller must start afresh after installs.
// The default one finds the nearest tsconfig.json per file; a project that has only a jsconfig.json gets a resolver pinned to it.
const resolvers = new Map<string, ResolverFactory>();
const OPTIONS = {
  extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.astro', '.vue', '.svelte', '.css', '.scss', '.sass', '.less', '.json'],
  extensionAlias: { '.js': ['.ts', '.tsx', '.js'], '.jsx': ['.tsx', '.jsx'], '.mjs': ['.mts', '.mjs'], '.cjs': ['.cts', '.cjs'] },
  conditionNames: ['import', 'browser', 'default'],
  mainFiles: ['index', '_index'], // `@use 'folder'` loads folder/_index.scss
  symlinks: false,
};
function resolverOf(jsconfig: string | null = null): ResolverFactory {
  const key = jsconfig ?? '';
  let r = resolvers.get(key);
  if (r === undefined) {
    r = new ResolverFactory({ ...OPTIONS, tsconfig: jsconfig === null ? 'auto' : { configFile: jsconfig } });
    resolvers.set(key, r);
  }
  return r;
}

// ---- tsconfig (for glob aliases and for telling an alias from a package) ----

interface Level { dir: string; paths?: Record<string, string[]>; baseUrl?: string }
interface AliasConfig {
  paths: { map: Record<string, string[]>; base: string } | null; // base: absolute directory the targets resolve against
  baseUrl: string | null; // absolute
  incomplete: boolean; // some config in the chain could not be read
  jsconfig: string | null; // absolute path when the nearest config is a jsconfig.json (oxc only finds tsconfig.json by itself)
}

// JSON with comments and trailing commas, as tsconfig allows.
function parseJsonc(text: string): unknown {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? text.length : end + 1;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1').replace(/^﻿/, ''));
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

class Graph {
  private readonly aliasCache = new Map<string, Promise<AliasConfig>>();
  private readonly levelCache = new Map<string, Promise<Level[] | null>>();

  readonly root: string;
  readonly p: WebProject;
  readonly packageDir: string;

  // packageDir: Plan 0 config's repo-relative POSIX package directory (the Vite root). Fields assigned by hand, not as
  // parameter properties: node runs src through type stripping, which refuses non-erasable syntax (erasableSyntaxOnly).
  constructor(root: string, p: WebProject, packageDir: string) {
    this.root = root;
    this.p = p;
    this.packageDir = packageDir;
  }

  // The tsconfig levels of `configAbs` and its `extends`, nearest first (a child's value beats its parents'). null: unreadable.
  private levels(configAbs: string, seen: string[] = []): Promise<Level[] | null> {
    const cached = this.levelCache.get(configAbs);
    if (cached !== undefined && seen.length === 0) return cached;
    const job = (async (): Promise<Level[] | null> => {
      if (seen.includes(configAbs)) return null;
      let json: unknown;
      try {
        const rel = path.relative(this.root, configAbs).split(path.sep).join('/');
        json = parseJsonc(await readTextSafe(this.root, rel));
      } catch {
        return null;
      }
      if (!isObject(json)) return null;
      const dir = path.dirname(configAbs);
      const co = isObject(json.compilerOptions) ? json.compilerOptions : {};
      const own: Level = { dir };
      if (isObject(co.paths)) {
        own.paths = {};
        for (const [k, v] of Object.entries(co.paths)) own.paths[k] = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
      }
      if (typeof co.baseUrl === 'string') own.baseUrl = path.resolve(dir, co.baseUrl);
      const parents = typeof json.extends === 'string' ? [json.extends] : Array.isArray(json.extends) ? json.extends : [];
      const chain: Level[] = [own];
      // TS 5: later entries of an extends array override earlier ones
      for (const ext of [...parents].reverse()) {
        if (typeof ext !== 'string') return null;
        const target = this.extendsTarget(dir, ext);
        if (target === null) return null;
        const up = await this.levels(target, [...seen, configAbs]);
        if (up === null) return null;
        chain.push(...up);
      }
      return chain;
    })();
    if (seen.length === 0) this.levelCache.set(configAbs, job);
    return job;
  }

  private extendsTarget(dir: string, ext: string): string | null {
    if (ext.startsWith('.') || path.isAbsolute(ext)) {
      const abs = path.resolve(dir, ext);
      return abs.endsWith('.json') ? abs : `${abs}.json`;
    }
    for (const candidate of [ext, `${ext}.json`, `${ext}/tsconfig.json`]) {
      const r = resolverOf().resolveFileSync(path.join(dir, 'tsconfig.json'), candidate);
      if (r.path !== undefined && r.path.endsWith('.json')) return r.path;
    }
    return null;
  }

  // The alias config in force for files in `dirAbs`: the nearest tsconfig.json at or above it (inside the repo).
  aliasConfig(dirAbs: string): Promise<AliasConfig> {
    const hit = this.aliasCache.get(dirAbs);
    if (hit !== undefined) return hit;
    const job = (async (): Promise<AliasConfig> => {
      for (let cur = dirAbs; ; cur = path.dirname(cur)) {
        for (const name of ['tsconfig.json', 'jsconfig.json']) {
          const candidate = path.join(cur, name);
          try {
            await readTextSafe(this.root, path.relative(this.root, candidate).split(path.sep).join('/'));
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            return { paths: null, baseUrl: null, incomplete: true, jsconfig: null };
          }
          return this.fromConfig(candidate, name === 'jsconfig.json');
        }
        if (cur === this.root || path.dirname(cur) === cur) break;
      }
      return { paths: null, baseUrl: null, incomplete: false, jsconfig: null };
    })();
    this.aliasCache.set(dirAbs, job);
    return job;
  }

  private async fromConfig(configAbs: string, isJsconfig: boolean): Promise<AliasConfig> {
    const levels = await this.levels(configAbs);
    if (levels === null) return { paths: null, baseUrl: null, incomplete: true, jsconfig: isJsconfig ? configAbs : null };
    const withPaths = levels.find((l) => l.paths !== undefined);
    const withBase = levels.find((l) => l.baseUrl !== undefined);
    const baseUrl = withBase?.baseUrl ?? null;
    return {
      paths: withPaths === undefined ? null : { map: withPaths.paths!, base: baseUrl ?? withPaths.dir },
      baseUrl,
      incomplete: false,
      jsconfig: isJsconfig ? configAbs : null,
    };
  }
}

// TypeScript's `paths` match: an exact key, or `prefix*suffix` with the longest prefix winning.
function matchPaths(map: Record<string, string[]>, spec: string): { targets: string[]; capture: string } | null {
  let best: { targets: string[]; capture: string; len: number } | null = null;
  for (const [key, targets] of Object.entries(map)) {
    const star = key.indexOf('*');
    if (star === -1) {
      if (key === spec) return { targets, capture: '' };
      continue;
    }
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (spec.length >= prefix.length + suffix.length && spec.startsWith(prefix) && spec.endsWith(suffix)
      && (best === null || prefix.length > best.len)) {
      best = { targets, capture: spec.slice(prefix.length, spec.length - suffix.length), len: prefix.length };
    }
  }
  return best;
}

// ---- imports of one file ----

type Node = { type: string; [key: string]: unknown };
const isNode = (v: unknown): v is Node => v !== null && typeof v === 'object' && typeof (v as Node).type === 'string';

// A string literal or an expression-free template, else undefined.
function literalOf(n: unknown): string | undefined {
  if (!isNode(n)) return undefined;
  if (n.type === 'TSAsExpression' || n.type === 'TSSatisfiesExpression' || n.type === 'TSNonNullExpression' || n.type === 'ParenthesizedExpression') {
    return literalOf(n.expression);
  }
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'TemplateLiteral' && Array.isArray(n.expressions) && n.expressions.length === 0 && Array.isArray(n.quasis)) {
    const cooked = (n.quasis[0] as { value?: { cooked?: string | null } } | undefined)?.value?.cooked;
    return typeof cooked === 'string' ? cooked : undefined;
  }
  return undefined;
}

const isImportMeta = (n: unknown): boolean =>
  isNode(n) && n.type === 'MetaProperty' && (n.meta as Node | undefined)?.name === 'import' && (n.property as Node | undefined)?.name === 'meta';
// require.context(...) and import.meta.webpackContext(...) load whole directories (webpack, Storybook).
const isContextMember = (n: unknown): boolean =>
  isNode(n) && n.type === 'MemberExpression' && !n.computed
  && ((isNode(n.object) && n.object.type === 'Identifier' && n.object.name === 'require' && (n.property as Node | undefined)?.name === 'context')
    || (isImportMeta(n.object) && (n.property as Node | undefined)?.name === 'webpackContext'));
const isImportMetaUrl = (n: unknown): boolean =>
  isNode(n) && n.type === 'MemberExpression' && !n.computed && isImportMeta(n.object) && (n.property as Node | undefined)?.name === 'url';
const isGlobMember = (n: unknown): boolean =>
  isNode(n) && n.type === 'MemberExpression' && isImportMeta(n.object)
  && ((!n.computed && /^glob(Eager)?$/.test(String((n.property as Node | undefined)?.name ?? '')))
    || (n.computed === true && /^glob(Eager)?$/.test(literalOf(n.property) ?? '')));

/**
 * What oxc says of a `return` outside a function, which an `.astro` frontmatter may hold (a redirect, a 404 response).
 * oxc has no option that allows it there and gives no error code, so the diagnostic is told by its text. It is a
 * recoverable one: the tree and the module record come whole with it. graph-astro-frontmatter.test.ts pins both, so a
 * parser upgrade that changes either fails there.
 */
export const RETURN_OUTSIDE_FUNCTION = "A 'return' statement can only be used within a function body.";

/**
 * The glob Vite makes of `new URL(`./icons/${name}.svg`, import.meta.url)` (review round 1, Z02): vite 8.4.1's
 * assetImportMetaUrlPlugin cuts the raw template at its first `?` outside `${}`, writes each run of expressions as one `*`
 * (buildGlobPattern) and hands the pattern to import.meta.glob; a pattern that would start with `*` it leaves to the
 * runtime. null: not such a template, or one Vite leaves alone.
 */
function urlTemplateGlob(n: unknown): string | null {
  if (!isNode(n) || n.type !== 'TemplateLiteral') return null;
  const quasis = n.quasis as { value: { raw: string } }[];
  const expressions = n.expressions as unknown[];
  if (expressions.length === 0) return null;
  let pattern = '';
  let lastIsGlob = false;
  for (let i = 0; i < quasis.length; i++) {
    const raw = quasis[i]!.value.raw;
    const query = raw.indexOf('?');
    if (query !== -1) {
      pattern += raw.slice(0, query);
      break; // the query is no part of the pattern, and nor is what follows it
    }
    if (raw !== '') { pattern += raw; lastIsGlob = false; }
    if (i < expressions.length && !lastIsGlob) { pattern += '*'; lastIsGlob = true; }
  }
  return pattern === '' || pattern.startsWith('*') ? null : pattern;
}

// Statements a return can stand in and still return from the component body: blocks and control flow, nothing that opens
// a scope of its own (a function, a class, a namespace, a declared module).
const BODY_STATEMENTS = new Set([
  'BlockStatement', 'IfStatement', 'TryStatement', 'CatchClause', 'ForStatement', 'ForInStatement', 'ForOfStatement',
  'WhileStatement', 'DoWhileStatement', 'SwitchStatement', 'SwitchCase', 'LabeledStatement',
]);
// Where each return of the component body starts (UTF-16 offsets, as oxc gives both node spans and diagnostic labels).
function componentBodyReturns(program: { body: unknown[] }): Set<number> {
  const starts = new Set<number>();
  const visit = (n: unknown): void => {
    if (Array.isArray(n)) { for (const c of n) visit(c); return; }
    if (!isNode(n)) return;
    if (n.type === 'ReturnStatement') { starts.add(n.start as number); return; }
    if (!BODY_STATEMENTS.has(n.type)) return;
    for (const key of ['body', 'consequent', 'alternate', 'block', 'handler', 'finalizer', 'cases']) visit(n[key]);
  };
  visit(program.body);
  return starts;
}

function scanScript({ code, lang, frontmatter }: ScriptBlock, out: Imports): void {
  // a script nested deeper than oxc survives is one whose imports can't be read (PR #16 round 8: oxc aborts the process)
  if (scriptRefusal(code, lang === 'tsx' || lang === 'jsx', lang === 'ts' || lang === 'tsx') !== null) {
    out.unknownDynamic = true;
    return;
  }
  // Astro compiles a frontmatter inside a module, so `await` is never a name there; left to guess, oxc reads one with
  // no import or export as a script
  const result = parseSync(`block.${lang}`, code, { lang, preserveParens: false, ...(frontmatter ? { sourceType: 'module' as const } : {}) });
  const bodyReturns = frontmatter ? componentBodyReturns(result.program) : new Set<number>();
  // each tolerated diagnostic must point at a return of the component body (review round 1, Z03): oxc words a return in a
  // namespace or a declared module the same way, and Astro can't compile those
  const tolerated = (e: (typeof result.errors)[number]) =>
    e.message === RETURN_OUTSIDE_FUNCTION && e.labels.length > 0 && e.labels.every((l) => bodyReturns.has(l.start));
  if (result.errors.some((e) => String(e.severity) === 'Error' && !tolerated(e))) {
    out.unknownDynamic = true; // cannot tell what an unparsable file imports
    return;
  }
  for (const imp of result.module.staticImports) out.specifiers.push(imp.moduleRequest.value);
  for (const exp of result.module.staticExports) {
    for (const entry of exp.entries) if (entry.moduleRequest !== null) out.specifiers.push(entry.moduleRequest.value);
  }
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { for (const c of n) walk(c); return; }
    if (!isNode(n)) return;
    switch (n.type) {
      case 'ImportExpression': {
        const lit = literalOf(n.source);
        if (lit === undefined) out.unknownDynamic = true;
        else out.specifiers.push(lit);
        walk(n.options);
        return;
      }
      case 'CallExpression': {
        if (isGlobMember(n.callee)) {
          const args = n.arguments as unknown[];
          const first = args[0];
          const one = literalOf(first);
          if (one !== undefined) out.globs.push([one]);
          else if (isNode(first) && first.type === 'ArrayExpression') {
            const group: string[] = [];
            for (const el of first.elements as unknown[]) {
              const lit = literalOf(el);
              if (lit === undefined) out.unknownDynamic = true;
              else group.push(lit);
            }
            out.globs.push(group);
          } else out.unknownDynamic = true;
          walk(args.slice(1));
          return;
        }
        if (isNode(n.callee) && n.callee.type === 'Identifier' && n.callee.name === 'require') {
          const lit = literalOf((n.arguments as unknown[])[0]);
          if (lit === undefined) out.unknownDynamic = true;
          else out.specifiers.push(lit);
        }
        break;
      }
      case 'MemberExpression':
        if (isGlobMember(n) || isContextMember(n)) { out.unknownDynamic = true; return; } // import.meta.glob not called directly, or a directory load
        break;
      case 'NewExpression': {
        // new URL('./worker.ts', import.meta.url): a literal relative URL is an edge
        const args = n.arguments as unknown[];
        if (isNode(n.callee) && n.callee.type === 'Identifier' && n.callee.name === 'URL' && isImportMetaUrl(args[1])) {
          const lit = literalOf(args[0]);
          if (lit !== undefined && /^\.{1,2}\//.test(lit)) out.specifiers.push(lit);
          const glob = urlTemplateGlob(args[0]);
          if (glob !== null) out.globs.push([glob]);
        }
        break;
      }
      case 'TSExternalModuleReference': {
        const lit = literalOf(n.expression);
        if (lit === undefined) out.unknownDynamic = true;
        else out.specifiers.push(lit);
        return;
      }
      case 'TSImportType': {
        const arg = n.argument ?? n.parameter;
        const lit = literalOf(isNode(arg) && arg.type === 'TSLiteralType' ? arg.literal : arg);
        if (lit === undefined) out.unknownDynamic = true;
        else out.specifiers.push(lit);
        return;
      }
    }
    for (const [k, v] of Object.entries(n)) if (k !== 'type' && v !== null && typeof v === 'object') walk(v);
  };
  walk(result.program);
}

const CSS_FILE_LIKE = /\.(css|scss|sass|less)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;

/**
 * The `@import`, `@use`, `@forward`, `@config` and `@plugin` specifiers of a stylesheet. `url()` values are not imports.
 * `sassy` stylesheets (SCSS, Sass, Less) keep their names as written, for Sass-style lookup; in plain CSS a bare name
 * that is a stylesheet file is relative.
 */
function cssSpecifiers(text: string, line: boolean, indented: boolean, sassy: boolean): string[] {
  let src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  if (line) src = src.replace(/^\s*\/\/.*$/gm, '');
  const found: string[] = [];
  const statement = indented ? /@(import|use|forward|config|plugin)\b([^;{}\n]*)/g : /@(import|use|forward|config|plugin)\b([^;{}]*)/g;
  for (const m of src.matchAll(statement)) {
    const rule = m[1]!;
    const body = m[2]!;
    const specs: string[] = [];
    for (const t of body.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)'|\([^()]*\)/g)) {
      const s = t[1] ?? t[2] ?? t[3] ?? t[4] ?? t[5];
      if (s !== undefined) specs.push(s);
    }
    found.push(...(rule === 'import' ? specs : specs.slice(0, 1)));
  }
  return found.filter((s) => s !== '').map((s) => {
    if (sassy) return s;
    return !/^[./~@]/.test(s) && !SCHEME.test(s) && CSS_FILE_LIKE.test(s) ? `./${s}` : s.replace(/^~/, '');
  });
}

// The import statements of an MDX file: ESM blocks (consecutive lines starting with import/export, outside code fences).
function mdxEsm(text: string): string[] {
  const blocks: string[] = [];
  let cur: string[] = [];
  let fence: string | null = null;
  const flush = () => { if (cur.length > 0) blocks.push(cur.join('\n')); cur = []; };
  for (const l of text.split(/\r?\n/)) {
    const f = /^\s*(```+|~~~+)/.exec(l);
    if (f) {
      flush();
      if (fence === null) fence = f[1]!; else if (l.trim().startsWith(fence)) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (cur.length > 0 ? l.trim() !== '' : /^(import|export)\s/.test(l)) cur.push(l);
    else flush();
  }
  flush();
  return blocks;
}

/** What `importsOf` found, plus the specifiers that came from Sass-style stylesheets (looked up as partials and folders). */
interface Scan {
  imports: Imports;
  entries: { spec: string; sass: boolean }[];
  links: string[];
  scriptSrcs: string[]; // the `src` of each <script> an .astro file has bundled (astroScriptSources)
}

async function scan(file: string, text: string, p: WebProject): Promise<Scan> {
  const out: Imports = { specifiers: [], globs: [], unknownDynamic: false };
  const entries: Scan['entries'] = [];
  const links = HTML_EXT.has(extOf(file)) ? htmlStylesheetLinks(text) : [];
  const scriptSrcs: string[] = [];
  const add = (specs: string[], sass: boolean) => { for (const spec of specs) entries.push({ spec, sass }); };
  const ext = extOf(file);
  if (CSS_EXT.has(ext)) {
    const specs = cssSpecifiers(text, !PLAIN_CSS_EXT.has(ext), ext === '.sass', SASS_EXT.has(ext));
    out.specifiers.push(...specs);
    add(specs, SASS_EXT.has(ext));
  } else if (ext === '.mdx') {
    for (const block of mdxEsm(text)) scanScript({ code: block, lang: 'jsx' }, out);
    add(out.specifiers, false);
  } else {
    const lang = SCRIPT_LANG[ext];
    // a markup file is parsed once for its script and style blocks
    const parsed = lang === undefined ? await parseTemplate(file, text, p) : null;
    const blocks: ScriptBlock[] = parsed === null ? [{ code: text, lang: lang! }] : scriptBlocksOf(parsed);
    for (const b of blocks) scanScript(b, out);
    // a block the Astro compiler can't parse is missing from its tree: its imports are unknown, not none
    if (parsed?.kind === 'astro' && parsed.refused) out.unknownDynamic = true;
    if (parsed?.kind === 'astro') {
      for (const src of astroScriptSources(parsed.ast)) {
        if (src === null) out.unknownDynamic = true;
        else scriptSrcs.push(src);
      }
    }
    add(out.specifiers, false);
    if (MARKUP_EXT.has(ext)) {
      for (const block of parsed === null ? [] : styleBlocksOf(parsed)) {
        const sassy = block.lang === 'scss' || block.lang === 'sass' || block.lang === 'less';
        const specs = cssSpecifiers(block.css, true, block.lang === 'sass', sassy);
        out.specifiers.push(...specs);
        add(specs, sassy);
      }
    }
  }
  out.specifiers = [...new Set(out.specifiers)];
  out.globs = [...new Map(out.globs.map((group) => [JSON.stringify(group), group])).values()];
  return { imports: out, entries, links, scriptSrcs: [...new Set(scriptSrcs)] };
}

export async function importsOf(file: string, text: string, p: WebProject): Promise<Imports> {
  return (await scan(file, text, p)).imports;
}

// ---- resolution ----

const UNKNOWN = Symbol('unknown');
type Edge = string | null | typeof UNKNOWN; // a repo file, null to skip, UNKNOWN to give up

// Names that cannot be an npm package (`@/x`, `~/x`, `$lib/x`): alias-looking.
const PACKAGE_LIKE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(\/|$)/;

// Where Sass looks for `@use 'a/b'`: as written, the `_` partial, `.scss`, `.css`, then a folder's `_index`/`index`.
function sassVariants(spec: string): string[] {
  const dir = path.posix.dirname(spec);
  const partial = `${dir === '.' ? './' : `${dir}/`}_${path.posix.basename(spec)}`;
  return [spec, partial, `${spec}.scss`, `${spec}.css`, `${partial}.scss`, `${spec}/_index`, `${spec}/index`, `${spec}/_index.scss`, `${spec}/index.scss`];
}

async function resolveSpecifier(g: Graph, fileAbs: string, specIn: string, sass: boolean): Promise<Edge> {
  const spec = specIn.startsWith('#') ? specIn : specIn.replace(/[?#].*$/, '');
  if (spec === '' || SCHEME.test(spec) || spec.startsWith('//') || spec.includes('\0')) return null; // includes sass:*
  const alias = await g.aliasConfig(path.dirname(fileAbs));
  const r = resolverOf(alias.jsconfig);
  const finish = (abs: string): Edge => {
    if (abs.split(path.sep).includes('node_modules')) return null;
    let rel: string;
    try {
      rel = toRepoPath(g.root, abs);
    } catch {
      return null; // outside the repo
    }
    return rel;
  };
  const one = (from: string, request: string): string | undefined => {
    const hit = r.resolveFileSync(from, request);
    return hit.path !== undefined && hit.error === undefined ? hit.path : undefined;
  };
  const tryResolve = (from: string, request: string): string | undefined => {
    const hit = one(from, request);
    if (hit !== undefined) return hit;
    // a Sass partial: `./vars` may be `./_vars.scss`
    if (/^\.{1,2}\//.test(request) && !SCRIPT_LANG[extOf(request)]) {
      const dir = path.posix.dirname(request);
      return one(from, `${dir === '.' ? './' : `${dir}/`}_${path.posix.basename(request)}`);
    }
    return undefined;
  };

  if (spec.startsWith('/')) {
    const hit = tryResolve(path.join(g.p.dir, 'index.ts'), `./${spec.slice(1)}`); // Vite: root-relative
    return hit === undefined ? UNKNOWN : finish(hit);
  }
  const relative = spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../');
  if (sass && !spec.startsWith('~')) {
    // Sass-style stylesheets: a bare name is tried relative to the file first. Next's `includePaths` are invisible,
    // so a name that is neither a file nor a package is an unknown edge.
    const base = relative ? spec : `./${spec}`;
    for (const v of sassVariants(base)) {
      const hit = one(fileAbs, v);
      if (hit !== undefined) return finish(hit);
    }
    if (relative) return UNKNOWN;
    const pkg = one(fileAbs, spec);
    return pkg === undefined ? UNKNOWN : finish(pkg);
  }
  if (relative) {
    const hit = tryResolve(fileAbs, spec);
    return hit === undefined ? UNKNOWN : finish(hit);
  }
  const bare = spec.startsWith('~') && sass ? spec.slice(1) : spec;
  const hit = tryResolve(fileAbs, bare);
  if (hit !== undefined) return finish(hit);
  // Unresolved bare specifier: an alias is an unknown edge, a missing package is not.
  if (bare.startsWith('#')) return UNKNOWN;
  if (alias.paths !== null && matchPaths(alias.paths.map, bare) !== null) return UNKNOWN;
  if (alias.incomplete && !PACKAGE_LIKE.test(bare)) return UNKNOWN; // the config that might map it could not be read
  if (alias.baseUrl !== null) {
    const first = bare.split('/')[0]!;
    try {
      // review round 1, Z07: listed only where its real path is inside the repository; elsewhere (a sibling folder, a
      // symlink out) the lookup is unresolved, as a baseUrl we cannot read
      const rel = path.relative(g.root, alias.baseUrl).split(path.sep).join('/');
      const names = await readdir(rel === '' ? await realpath(g.root) : await resolveInside(g.root, rel));
      if (names.some((n) => n === first || n.replace(/\.[^.]+$/, '') === first)) return UNKNOWN;
    } catch {
      return UNKNOWN; // a baseUrl we cannot read might hold it
    }
  }
  return null;
}

// A stylesheet <link href>: relative to the HTML file; root-relative against <packageDir>/public (the default of both Next.js
// and Storybook staticDirs, which may point elsewhere, so a miss is an unknown edge).
async function resolveLink(g: Graph, fileAbs: string, hrefIn: string): Promise<Edge> {
  const href = hrefIn.trim().replace(/[?#].*$/, '');
  if (href === '' || SCHEME.test(href) || href.startsWith('//')) return null;
  const alias = await g.aliasConfig(path.dirname(fileAbs));
  const r = resolverOf(alias.jsconfig);
  const rooted = href.startsWith('/');
  const hit = rooted
    ? r.resolveFileSync(path.join(g.p.dir, 'public', 'index.html'), `./${href.slice(1)}`)
    : r.resolveFileSync(fileAbs, href.startsWith('.') ? href : `./${href}`);
  if (hit.path === undefined || hit.error !== undefined) return UNKNOWN;
  if (hit.path.split(path.sep).includes('node_modules')) return null;
  try {
    return toRepoPath(g.root, hit.path);
  } catch {
    return null;
  }
}

// A glob pattern as a repo-relative pattern, or UNKNOWN when it cannot be mapped.
async function repoGlob(g: Graph, fileRel: string, fileAbs: string, pattern: string): Promise<string | typeof UNKNOWN> {
  let out: string;
  if (pattern.startsWith('./') || pattern.startsWith('../')) {
    out = path.posix.normalize(path.posix.join(path.posix.dirname(fileRel), pattern));
  } else if (pattern.startsWith('/')) {
    out = path.posix.normalize(path.posix.join(g.packageDir, pattern.slice(1)));
  } else {
    const alias = await g.aliasConfig(path.dirname(fileAbs));
    if (alias.paths === null) return UNKNOWN;
    const m = matchPaths(alias.paths.map, pattern);
    const target = m?.targets[0];
    if (m === null || target === undefined) return UNKNOWN;
    const abs = path.resolve(alias.paths.base, target.replace('*', m.capture));
    out = path.relative(g.root, abs).split(path.sep).join('/');
  }
  if (out.includes('..') || out === '' || out === '.' || path.posix.isAbsolute(out)) return UNKNOWN;
  return out;
}

// What a parser or a tool threw while scanning a file, told apart from a failed read, whose message names the file.
class ParserFailure {
  readonly error: unknown;
  constructor(error: unknown) {
    this.error = error;
  }
}

/**
 * A file's direct edges. `unresolved`: it has an edge that can't be followed (a computed import, an alias, a file it
 * can't parse); `edges` then holds the ones it could follow, for the walk that names files only (review round 1, Z08).
 */
interface Direct { edges: string[]; unresolved: boolean; gaps: RepoGap[] } // gaps: what an import.meta.glob's walk could not look at

async function directEdges(g: Graph, fileRel: string): Promise<Direct> {
  const ext = extOf(fileRel);
  if (!(ext in SCRIPT_LANG) && !MARKUP_EXT.has(ext) && !CSS_EXT.has(ext) && ext !== '.mdx') return { edges: [], unresolved: false, gaps: [] };
  let text: string;
  try {
    text = await readTextSafe(g.root, fileRel);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { edges: [], unresolved: false, gaps: [] }; // gone: it imports nothing
    throw err;
  }
  let scanned: Scan;
  try {
    scanned = await scan(fileRel, text, g.p);
  } catch (err) {
    throw new ParserFailure(err); // its message names no file: the walk adds it (webDependencies)
  }
  const { imports, entries, links, scriptSrcs } = scanned;
  let unresolved = imports.unknownDynamic;
  const unread: RepoGap[] = [];
  const fileAbs = path.join(g.root, ...fileRel.split('/'));
  const edges = new Set<string>();
  const add = (e: Edge) => {
    if (e === UNKNOWN) unresolved = true;
    else if (e !== null) edges.add(e);
  };
  for (const { spec, sass } of entries) add(await resolveSpecifier(g, fileAbs, spec, sass));
  for (const src of scriptSrcs) {
    const e = await resolveSpecifier(g, fileAbs, src, false);
    // a root URL that is no file under the package root is one in its public folder, which Vite serves as it is
    add(e === UNKNOWN && src.startsWith('/') && !src.startsWith('//') ? null : e);
  }
  for (const href of links) add(await resolveLink(g, fileAbs, href));
  for (const group of imports.globs) {
    // each call alone, and the edges are the union (Y02)
    const positives: string[] = [];
    const negatives: string[] = [];
    for (const raw of group) {
      const negative = raw.startsWith('!');
      const mapped = await repoGlob(g, fileRel, fileAbs, negative ? raw.slice(1) : raw);
      if (mapped === UNKNOWN) unresolved = true;
      else (negative ? negatives : positives).push(mapped);
    }
    if (positives.length > 0) {
      try {
        const { files, gaps } = await walkRepo(g.root, positives, negatives);
        for (const m of files) edges.add(m);
        if (gaps.length > 0) unresolved = true; // what the bundler would find there is unknown (issue #121)
        unread.push(...gaps);
      } catch {
        unresolved = true; // a pattern the contained walk refuses is an unknown edge
      }
    }
  }
  return { edges: [...edges], unresolved, gaps: unread };
}

async function projectOf(ctx: AdapterContext<WebOptions>): Promise<WebProject> {
  const packageDir = ctx.config.packageDir;
  try {
    return await readWebProject(ctx.root, packageDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return { ...classifyProject({}, {}), root: ctx.root, dir: await resolveInside(ctx.root, packageDir) };
  }
}

/**
 * What the walk throws when readers threw (review round 2, Y10; Z06: the same whichever file came first). One failure is
 * the original error object: a parser's or a tool's message (Svelte's, a missing tool's) names no file, so it is led
 * by `<file>: `; a failed read (an UnsafePathError) is thrown as it is. Several are an AggregateError holding each
 * original, its message naming each file in file order.
 */
function readerFailure(thrown: ReadonlyMap<string, unknown>): unknown {
  const files = [...thrown.keys()].sort(byCodePoint);
  const original = (f: string) => { const t = thrown.get(f); return t instanceof ParserFailure ? t.error : t; };
  const text = (f: string) => {
    const err = original(f);
    const message = err instanceof Error ? err.message : String(err);
    return thrown.get(f) instanceof ParserFailure && !message.startsWith(`${f}: `) ? `${f}: ${message}` : message;
  };
  if (files.length > 1) return new AggregateError(files.map(original), `${files.length} files could not be read: ${files.map(text).join('; ')}`);
  const [file] = files as [string];
  const err = original(file);
  if (!(err instanceof Error)) return new Error(text(file), { cause: err });
  err.message = text(file);
  return err;
}

export async function webDependencies(
  ctx: AdapterContext<WebOptions>, files: string[], onUnresolved?: (file: string) => void, onGap?: (gap: RepoGap) => void,
): Promise<Record<string, string[]> | null> {
  const g = new Graph(ctx.root, await projectOf(ctx), ctx.config.packageDir);
  // Review round 1, Z05 and Z06: every direct read is memoized, a reader that throws included, so a file is read once.
  const direct = new Map<string, Promise<Direct | { thrown: unknown }>>();
  const edgesOf = (file: string) => {
    let hit = direct.get(file);
    if (hit === undefined) {
      hit = directEdges(g, file).catch((thrown: unknown) => ({ thrown }));
      direct.set(file, hit);
    }
    return hit;
  };
  const unknown = new Set<string>(); // files with an edge that can't be followed
  const thrown = new Map<string, unknown>(); // files whose reader threw, with what it threw
  const result: Record<string, string[]> = {};
  let i = 0;
  // The closures, until the first file that can't be followed or read.
  for (; i < files.length && unknown.size === 0 && thrown.size === 0; i++) {
    const file = files[i]!;
    const seen = new Set<string>();
    const queue = [file];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const d = await edgesOf(cur);
      if ('thrown' in d) { thrown.set(cur, d.thrown); break; }
      if (d.unresolved) { unknown.add(cur); break; } // the walk below gets to it again, and tells its gaps
      for (const n of d.edges) {
        if (n !== file && !seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    if (unknown.size === 0 && thrown.size === 0) result[file] = [...seen].sort(byCodePoint);
  }
  if (unknown.size === 0 && thrown.size === 0) return result;
  // The answer is null now; the rest of the walk only names files. It visits every file reachable from any root once,
  // builds no closure, and follows the edges an unresolved file could resolve (Z08).
  const visited = new Set<string>();
  const queue = [...files];
  while (queue.length > 0) {
    const cur = queue.pop()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const d = await edgesOf(cur);
    if ('thrown' in d) { thrown.set(cur, d.thrown); continue; }
    if (d.unresolved) unknown.add(cur);
    for (const gap of d.gaps) onGap?.(gap);
    for (const n of d.edges) if (!visited.has(n)) queue.push(n);
  }
  if (onUnresolved !== undefined) for (const file of [...unknown].sort(byCodePoint)) onUnresolved(file);
  if (thrown.size > 0) throw readerFailure(thrown);
  return null;
}
