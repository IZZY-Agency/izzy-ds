// Web module graph (Plan 4 Task 10): the import closure of each file, for Plan 2's change expansion and digests.
// Conservative by design: a missing edge is a stale cached pass, so anything that cannot be resolved to repo files
// (an unresolvable relative or aliased specifier, a non-literal dynamic import, an unmappable glob alias) makes the
// whole call return null.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { ResolverFactory } from 'oxc-resolver';
import type { AdapterContext } from '../../core/adapter.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { readTextSafe, resolveInside, toRepoPath } from '../../core/safe-fs.js';
import type { WebOptions } from './options.js';
import { classifyProject, readWebProject, type WebProject } from './project.js';
import { scriptBlocks, styleBlocks } from './source/templates/index.js';

export interface Imports { specifiers: string[]; globs: string[]; unknownDynamic: boolean }

type Lang = 'ts' | 'tsx' | 'js' | 'jsx';
const SCRIPT_LANG: Record<string, Lang> = {
  '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx',
};
const MARKUP_EXT = new Set(['.astro', '.vue', '.svelte', '.html']);
const CSS_EXT = new Set(['.css', '.scss', '.less']);
const extOf = (file: string) => path.posix.extname(file).toLowerCase();
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// ---- resolver ----

// One resolver for the process, like tools.ts: it caches the filesystem, so a long-lived caller must start afresh after installs.
let resolver: ResolverFactory | undefined;
function resolverOf(): ResolverFactory {
  resolver ??= new ResolverFactory({
    extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.astro', '.vue', '.svelte', '.css', '.scss', '.less', '.json'],
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'], '.jsx': ['.tsx', '.jsx'], '.mjs': ['.mts', '.mjs'], '.cjs': ['.cts', '.cjs'] },
    conditionNames: ['import', 'browser', 'default'],
    tsconfig: 'auto', // finds the nearest tsconfig.json per file, so `paths` aliases resolve
    symlinks: false,
  });
  return resolver;
}

// ---- tsconfig (for glob aliases and for telling an alias from a package) ----

interface Level { dir: string; paths?: Record<string, string[]>; baseUrl?: string }
interface AliasConfig {
  paths: { map: Record<string, string[]>; base: string } | null; // base: absolute directory the targets resolve against
  baseUrl: string | null; // absolute
  incomplete: boolean; // some config in the chain could not be read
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

  // packageDir: Plan 0 config's repo-relative POSIX package directory (the Vite root)
  constructor(readonly root: string, readonly p: WebProject, readonly packageDir: string) {}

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
        const candidate = path.join(cur, 'tsconfig.json');
        try {
          await readTextSafe(this.root, path.relative(this.root, candidate).split(path.sep).join('/'));
          return this.fromConfig(candidate);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return { paths: null, baseUrl: null, incomplete: true };
        }
        if (cur === this.root || path.dirname(cur) === cur) break;
      }
      return { paths: null, baseUrl: null, incomplete: false };
    })();
    this.aliasCache.set(dirAbs, job);
    return job;
  }

  private async fromConfig(configAbs: string): Promise<AliasConfig> {
    const levels = await this.levels(configAbs);
    if (levels === null) return { paths: null, baseUrl: null, incomplete: true };
    const withPaths = levels.find((l) => l.paths !== undefined);
    const withBase = levels.find((l) => l.baseUrl !== undefined);
    const baseUrl = withBase?.baseUrl ?? null;
    return {
      paths: withPaths === undefined ? null : { map: withPaths.paths!, base: baseUrl ?? withPaths.dir },
      baseUrl,
      incomplete: false,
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
const isGlobMember = (n: unknown): boolean =>
  isNode(n) && n.type === 'MemberExpression' && isImportMeta(n.object)
  && ((!n.computed && /^glob(Eager)?$/.test(String((n.property as Node | undefined)?.name ?? '')))
    || (n.computed === true && /^glob(Eager)?$/.test(literalOf(n.property) ?? '')));

function scanScript(code: string, lang: Lang, out: Imports): void {
  const result = parseSync(`block.${lang}`, code, { lang, preserveParens: false });
  if (result.errors.some((e) => String(e.severity) === 'Error')) {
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
          if (one !== undefined) out.globs.push(one);
          else if (isNode(first) && first.type === 'ArrayExpression') {
            for (const el of first.elements as unknown[]) {
              const lit = literalOf(el);
              if (lit === undefined) out.unknownDynamic = true;
              else out.globs.push(lit);
            }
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
        if (isGlobMember(n)) { out.unknownDynamic = true; return; } // import.meta.glob not called directly
        break;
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

const CSS_FILE_LIKE = /\.(css|scss|less)$/i;
const SCHEME = /^[a-z][a-z0-9+.-]+:/i;

/** The `@import`, `@use`, `@forward`, `@config` and `@plugin` specifiers of a stylesheet. `url()` values are not imports. */
function cssSpecifiers(text: string, line: boolean): string[] {
  let src = text.replace(/\/\*[\s\S]*?\*\//g, '');
  if (line) src = src.replace(/^\s*\/\/.*$/gm, '');
  const found: string[] = [];
  for (const m of src.matchAll(/@(import|use|forward|config|plugin)\b([^;{}]*)/g)) {
    const rule = m[1]!;
    const body = m[2]!;
    const specs: string[] = [];
    for (const t of body.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|"([^"]*)"|'([^']*)'|\([^()]*\)/g)) {
      const s = t[1] ?? t[2] ?? t[3] ?? t[4] ?? t[5];
      if (s !== undefined) specs.push(s);
    }
    found.push(...(rule === 'import' ? specs : specs.slice(0, 1)));
  }
  // A bare name that is a stylesheet file is relative in CSS.
  return found.filter((s) => s !== '').map((s) => (!/^[./~@]/.test(s) && !SCHEME.test(s) && CSS_FILE_LIKE.test(s) ? `./${s}` : s.replace(/^~/, '')));
}

export async function importsOf(file: string, text: string, p: WebProject): Promise<Imports> {
  const out: Imports = { specifiers: [], globs: [], unknownDynamic: false };
  const ext = extOf(file);
  if (CSS_EXT.has(ext)) {
    out.specifiers.push(...cssSpecifiers(text, ext !== '.css'));
  } else {
    const lang = SCRIPT_LANG[ext];
    const blocks = lang !== undefined ? [{ code: text, lang }] : await scriptBlocks(file, text, p);
    for (const b of blocks) scanScript(b.code, b.lang, out);
    if (MARKUP_EXT.has(ext)) {
      for (const css of await styleBlocks(file, text, p)) out.specifiers.push(...cssSpecifiers(css, true));
    }
  }
  out.specifiers = [...new Set(out.specifiers)];
  out.globs = [...new Set(out.globs)];
  return out;
}

// ---- resolution ----

const UNKNOWN = Symbol('unknown');
type Edge = string | null | typeof UNKNOWN; // a repo file, null to skip, UNKNOWN to give up

async function resolveSpecifier(g: Graph, fileAbs: string, specIn: string): Promise<Edge> {
  const spec = specIn.startsWith('#') ? specIn : specIn.replace(/[?#].*$/, '');
  if (spec === '' || SCHEME.test(spec) || spec.startsWith('//') || spec.includes('\0')) return null;
  const r = resolverOf();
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
  const tryResolve = (from: string, request: string): string | undefined => {
    const hit = r.resolveFileSync(from, request);
    if (hit.path !== undefined && hit.error === undefined) return hit.path;
    // a Sass partial: `./vars` may be `./_vars.scss`
    if (/^\.{1,2}\//.test(request) && !SCRIPT_LANG[extOf(request)]) {
      const dir = path.posix.dirname(request);
      const partial = `${dir === '.' ? './' : `${dir}/`}_${path.posix.basename(request)}`;
      const second = r.resolveFileSync(from, partial);
      if (second.path !== undefined && second.error === undefined) return second.path;
    }
    return undefined;
  };

  if (spec.startsWith('/')) {
    const hit = tryResolve(path.join(g.p.dir, 'index.ts'), `./${spec.slice(1)}`); // Vite: root-relative
    return hit === undefined ? UNKNOWN : finish(hit);
  }
  if (spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')) {
    const hit = tryResolve(fileAbs, spec);
    return hit === undefined ? UNKNOWN : finish(hit);
  }
  const hit = tryResolve(fileAbs, spec);
  if (hit !== undefined) return finish(hit);
  // Unresolved bare specifier: an alias is an unknown edge, a missing package is not.
  if (spec.startsWith('#')) return UNKNOWN;
  const alias = await g.aliasConfig(path.dirname(fileAbs));
  if (alias.paths !== null && matchPaths(alias.paths.map, spec) !== null) return UNKNOWN;
  if (alias.baseUrl !== null) {
    const first = spec.split('/')[0]!;
    try {
      const names = await readdir(alias.baseUrl);
      if (names.some((n) => n === first || n.replace(/\.[^.]+$/, '') === first)) return UNKNOWN;
    } catch {
      return UNKNOWN; // a baseUrl we cannot read might hold it
    }
  }
  return null;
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

async function directEdges(g: Graph, fileRel: string): Promise<string[] | null> {
  const ext = extOf(fileRel);
  if (!(ext in SCRIPT_LANG) && !MARKUP_EXT.has(ext) && !CSS_EXT.has(ext)) return [];
  let text: string;
  try {
    text = await readTextSafe(g.root, fileRel);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; // gone: it imports nothing
    throw err;
  }
  const imports = await importsOf(fileRel, text, g.p);
  if (imports.unknownDynamic) return null;
  const fileAbs = path.join(g.root, ...fileRel.split('/'));
  const edges = new Set<string>();
  for (const spec of imports.specifiers) {
    const e = await resolveSpecifier(g, fileAbs, spec);
    if (e === UNKNOWN) return null;
    if (e !== null) edges.add(e);
  }
  if (imports.globs.length > 0) {
    const positives: string[] = [];
    const negatives: string[] = [];
    for (const raw of imports.globs) {
      const negative = raw.startsWith('!');
      const mapped = await repoGlob(g, fileRel, fileAbs, negative ? raw.slice(1) : raw);
      if (mapped === UNKNOWN) return null;
      (negative ? negatives : positives).push(mapped);
    }
    if (positives.length > 0) {
      let matched: string[];
      try {
        matched = await expandRepoGlobs(g.root, positives, negatives);
      } catch {
        return null; // a pattern the contained walk refuses is an unknown edge
      }
      for (const m of matched) edges.add(m);
    }
  }
  return [...edges];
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

export async function webDependencies(ctx: AdapterContext<WebOptions>, files: string[]): Promise<Record<string, string[]> | null> {
  const g = new Graph(ctx.root, await projectOf(ctx), ctx.config.packageDir);
  const direct = new Map<string, string[] | null>();
  const edgesOf = async (file: string): Promise<string[] | null> => {
    if (!direct.has(file)) direct.set(file, await directEdges(g, file));
    return direct.get(file)!;
  };
  const result: Record<string, string[]> = {};
  for (const file of files) {
    const seen = new Set<string>();
    const queue = [file];
    while (queue.length > 0) {
      const cur = queue.pop()!;
      const next = await edgesOf(cur);
      if (next === null) return null;
      for (const n of next) {
        if (n !== file && !seen.has(n)) {
          seen.add(n);
          queue.push(n);
        }
      }
    }
    result[file] = [...seen].sort(byCodePoint);
  }
  return result;
}
