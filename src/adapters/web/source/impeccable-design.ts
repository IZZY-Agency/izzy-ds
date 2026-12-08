// Where impeccable looks for a target's DESIGN.md, mirrored from the engine izzy-ds runs: impeccable 4.7.0's native
// engine 0.1.16 (github.com/pbakaus/impeccable, tag engine-v0.1.16, crates/detect/src/design_system.rs:
// design_system_start_dir, find_design_root, resolve_design_md_path, resolve_design_sidecar_path, is_monorepo_root,
// monorepo_owns_path, read_workspace_pattern_groups). The `web:source:design-md` unit and the impeccable runner both
// read it: the unit to say where drift rules can't run, the runner to keep impeccable inside the repo.
//
// The walk goes up from the target's folder. Before a project boundary it stops at the first folder with a DESIGN.md
// (DESIGN.md, Design.md or design.md, there or in `.agents/context` or `docs`). The first folder holding `.git`,
// `package.json` or `.impeccable` is the boundary: the walk ends there when it is a monorepo root or holds `.git`, and
// otherwise goes on looking only for a monorepo root that owns the boundary (whose DESIGN.md it inherits) or a `.git`.
// It also ends at the home folder and the filesystem root. Every folder the walk visits is one the engine reads, so a
// walk that would go above the repo root is reported as leaving the repo; izzy-ds never looks there itself. So is a walk
// on which the engine would list a folder (a monorepo marker's `apps` or `packages`) or read a workspace file
// (package.json, lerna.json, pnpm-workspace.yaml, `.impeccable/config*.json`) whose real path leaves the repo: izzy-ds
// checks each one's real path first, and never lists or reads it.
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { readTextSafe, toRepoPath } from '../../../core/safe-fs.js';
import { compileTerms, literal, type Term } from './linear-glob.js';

/** Where the engine finds a target's design system. */
export type DesignLookup =
  | { kind: 'found'; dir: string; reads: string[] } // the folder it inherits from, and the files it reads there (absolute)
  | { kind: 'none'; dir: string } // the folder the walk ends at without a DESIGN.md
  | { kind: 'outside' }; // the walk, or a DESIGN.md or sidecar it reads, leaves the repo

const DESIGN_NAMES = ['DESIGN.md', 'Design.md', 'design.md'];
const FALLBACK_DIRS = ['.agents/context', 'docs'];
const PROJECT_ROOT_MARKERS = ['.git', 'package.json', '.impeccable'];
const MONOREPO_MARKER_FILES = ['pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'lerna.json'];
const MONOREPO_FALLBACK_PROJECT_DIRS = ['apps', 'packages'];

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

// The walk reaches a folder or file the engine would list or read, whose real path is outside the repo.
class LeavesRepo extends Error {}
const within = (dir: string, p: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const exists = (p: string) => stat(p).then(() => true, () => false);
// JS `String(value)` for a JSON value, as the engine computes it (util.rs js_string).
const jsString = (v: unknown): string =>
  v === null ? 'null' : Array.isArray(v) ? v.map(jsString).join(',') : typeof v === 'object' ? '[object Object]' : String(v);
const stripEdgeQuotes = (s: string) => s.replace(/^["']|["']$/g, '');

// strip_inline_yaml_comment: a `#` after whitespace, outside quotes, starts a comment.
function stripYamlComment(s: string): string {
  let quote: string | null = null;
  let prev: string | null = null;
  let i = 0;
  for (const ch of s) {
    if (quote !== null) {
      if (ch === quote && prev !== '\\') quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && i > 0 && prev !== null && /\s/.test(prev)) return s.slice(0, i).trimEnd();
    prev = ch;
    i += ch.length;
  }
  return s;
}

// segment_matches and match_glob_segments: workspace globs, one path segment at a time. The engine escapes a segment
// pattern for Rust's regex crate and turns each `*` into `[^/]*`; that crate never backtracks, and neither do these: a
// segment pattern is a linear-time pattern (linear-glob.ts), and the `**` recursion is memoised (one answer per pattern
// and path position), so a pattern of many stars or many `**` segments can't stall the run.
const NOT_SLASH = (cp: number) => cp !== 0x2f;
function segmentMatches(pattern: string, segment: string): boolean {
  if (pattern === '*') return true;
  if (!pattern.includes('*')) return pattern === segment;
  const terms: Term[] = [...pattern].map((c) => (c === '*' ? { atom: NOT_SLASH, rep: 'star' } : { atom: literal(c), rep: 'one' }));
  return compileTerms(terms).test(segment);
}
function matchGlobSegments(patterns: readonly string[], rel: readonly string[]): boolean {
  const memo = new Map<number, boolean>();
  const rec = (pi: number, ri: number): boolean => {
    const key = pi * (rel.length + 1) + ri;
    const hit = memo.get(key);
    if (hit !== undefined) return hit;
    let out: boolean;
    if (pi === patterns.length) out = ri === rel.length;
    else if (patterns[pi] === '**') {
      out = pi === patterns.length - 1;
      for (let k = ri; !out && k <= rel.length; k++) out = rec(pi + 1, k);
    } else out = ri < rel.length && segmentMatches(patterns[pi]!, rel[ri]!) && rec(pi + 1, ri + 1);
    memo.set(key, out);
    return out;
  };
  return rec(0, 0);
}
const normalizeWorkspacePattern = (pattern: string): string => {
  let s = stripEdgeQuotes(pattern.trim());
  if (s.startsWith('./')) s = s.slice(2);
  return s.replace(/\/+$/, '');
};

/** The lookups of one repo, memoised: a run looks up every target, and targets share folders. */
export function designLookups(root: string): (target: string) => Promise<DesignLookup> {
  const memo = new Map<string, Promise<unknown>>();
  // Each stored promise is marked handled (PR #14 fixes 5, row 1): one nobody awaits yet, such as `realRoot` when no
  // lookup needs it, never rejects unobserved, which would end the process (a repo removed mid-run). Every caller still
  // awaits the same promise and sees its error.
  const once = <T>(k: string, f: () => Promise<T>): Promise<T> => {
    let hit = memo.get(k) as Promise<T> | undefined;
    if (hit === undefined) {
      hit = f();
      hit.catch(() => {});
      memo.set(k, hit);
    }
    return hit;
  };
  const env = process.env;
  const home = (process.platform === 'win32' ? env.USERPROFILE ?? env.HOME : env.HOME ?? env.USERPROFILE) ?? '';
  const realRoot = once('real', () => realpath(root));

  // The real path of a folder or file the engine would read, or null when it can't be resolved (the engine's read fails
  // too). One outside the repo throws LeavesRepo: the walk that reaches it is `outside`.
  const realInside = (abs: string) => once(`real:${abs}`, async (): Promise<string | null> => {
    let real: string;
    try {
      real = await realpath(abs);
    } catch {
      return null;
    }
    if (!within(await realRoot, real)) throw new LeavesRepo();
    return real;
  });

  // A repo file's text (read_json/read_text), or null when it is absent or izzy-ds can't read it inside the repo (not a
  // regular file); one whose real path leaves the repo throws LeavesRepo.
  const text = (abs: string) => once(`text:${abs}`, async () => {
    try {
      return await readTextSafe(root, toRepoPath(root, abs));
    } catch (err) {
      if (!isMissing(err)) await realInside(abs);
      return null;
    }
  });
  const json = async (abs: string): Promise<unknown> => {
    const t = await text(abs);
    if (t === null) return null;
    try {
      return JSON.parse(t) as unknown;
    } catch {
      return null;
    }
  };

  // read_workspace_pattern_groups: impeccable's projectRoots, then the package manager's workspace globs.
  const patternGroups = (dir: string) => once(`groups:${dir}`, async () => {
    const impeccable: string[] = [];
    for (const name of ['config.json', 'config.local.json']) {
      const config = await json(path.join(dir, '.impeccable', name));
      const roots = isObject(config) ? config.projectRoots : undefined;
      if (Array.isArray(roots)) for (const r of roots) if (typeof r === 'string' && r.trim() !== '') impeccable.push(r.trim());
    }
    const pkg: string[] = [];
    const manifest = await json(path.join(dir, 'package.json'));
    const workspaces = isObject(manifest) ? manifest.workspaces : undefined;
    if (Array.isArray(workspaces)) pkg.push(...workspaces.map(jsString));
    else if (isObject(workspaces) && Array.isArray(workspaces.packages)) pkg.push(...workspaces.packages.map(jsString));
    const lerna = await json(path.join(dir, 'lerna.json'));
    if (isObject(lerna) && Array.isArray(lerna.packages)) pkg.push(...lerna.packages.map(jsString));
    const pnpm = await text(path.join(dir, 'pnpm-workspace.yaml'));
    if (pnpm !== null) {
      let inPackages = false;
      for (const line of pnpm.split('\r\n').flatMap((l) => l.split('\n'))) {
        const trimmed = stripYamlComment(line).trim();
        if (trimmed === '' || trimmed.startsWith('#')) continue;
        const flow = /^packages:\s*\[([^\n]*)\]\s*$/.exec(trimmed);
        if (flow !== null) {
          for (const entry of flow[1]!.split(',')) {
            const e = stripEdgeQuotes(entry.trim());
            if (e !== '') pkg.push(e);
          }
          break;
        }
        if (/^packages:\s*$/.test(trimmed)) {
          inPackages = true;
          continue;
        }
        if (!inPackages) continue;
        const item = /^-\s*([^\n]+)$/.exec(trimmed);
        if (item !== null) pkg.push(stripEdgeQuotes(item[1]!.trim()));
        else if (/^[A-Za-z0-9_-]+:\s*/.test(trimmed)) break;
      }
    }
    return { impeccable, pkg };
  });

  // is_monorepo_root
  const isMonorepoRoot = (dir: string) => once(`mono:${dir}`, async () => {
    const { impeccable, pkg } = await patternGroups(dir);
    if ([...impeccable, ...pkg].some((p) => !p.trim().startsWith('!'))) return true;
    let marked = false;
    for (const f of MONOREPO_MARKER_FILES) if (await exists(path.join(dir, f))) marked = true;
    if (!marked) return false;
    for (const name of MONOREPO_FALLBACK_PROJECT_DIRS) {
      const real = await realInside(path.join(dir, name)); // the engine lists it (read_dir follows a link): never outside
      if (real === null) continue; // not there
      try {
        if ((await readdir(real, { withFileTypes: true })).some((e) => e.isDirectory())) return true;
      } catch {
        // not a folder
      }
    }
    return false;
  });

  // monorepo_owns_path
  const ownsPath = async (dir: string, boundary: string): Promise<boolean> => {
    const rel = path.relative(dir, boundary);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    const relSegments = rel.split(path.sep).filter((s) => s !== '');
    const segmentsOf = (pattern: string) => normalizeWorkspacePattern(pattern).split('/').filter((s) => s !== '');
    const prefixMatches = (segs: string[]) => relSegments.length >= segs.length && segs.every((p, i) => segmentMatches(p, relSegments[i]!));
    const negates = (pattern: string) => {
      const segs = segmentsOf(pattern);
      if (segs.length === 0) return false;
      return segs.includes('**') ? matchGlobSegments(segs, relSegments) : prefixMatches(segs);
    };
    const owns = async (pattern: string) => {
      const segs = segmentsOf(pattern);
      if (segs.length === 0) return false;
      if (segs.includes('**')) return matchGlobSegments(segs, relSegments);
      if (!prefixMatches(segs)) return false;
      if (relSegments.length === segs.length) return true;
      return exists(path.join(dir, ...relSegments.slice(0, segs.length), 'package.json'));
    };
    const groupOwns = async (raw: readonly string[]): Promise<boolean | null> => {
      const patterns = raw.map(normalizeWorkspacePattern).filter((p) => p !== '');
      if (patterns.length === 0) return null;
      const excluded = patterns.some((p) => p.startsWith('!') && negates(p.slice(1)));
      let included = false;
      for (const p of patterns) if (!p.startsWith('!') && (await owns(p))) included = true;
      if (!excluded && !included) return null;
      return !excluded;
    };
    const { impeccable, pkg } = await patternGroups(dir);
    const fromImpeccable = await groupOwns(impeccable);
    if (fromImpeccable !== null) return fromImpeccable;
    const fromPkg = await groupOwns(pkg);
    if (fromPkg !== null) return fromPkg;
    if ([...impeccable, ...pkg].some((p) => !normalizeWorkspacePattern(p).startsWith('!'))) return false;
    return relSegments.length >= 2 && MONOREPO_FALLBACK_PROJECT_DIRS.includes(relSegments[0]!);
  };

  // resolve_design_md_path and resolve_design_sidecar_path: the DESIGN.md that governs `dir`, and the files the engine
  // reads for it (load_design_system_for_cwd), or null.
  const designFiles = (dir: string) => once(`design:${dir}`, async (): Promise<string[] | null> => {
    const first = async (d: string) => {
      for (const name of DESIGN_NAMES) if (await exists(path.join(d, name))) return path.join(d, name);
      return null;
    };
    let md = await first(dir);
    let context = dir;
    for (const rel of FALLBACK_DIRS) {
      if (md !== null) break;
      context = path.resolve(dir, rel);
      md = await first(context);
    }
    if (md === null) return null;
    const candidates = [path.join(dir, '.impeccable', 'design.json'), path.join(dir, 'DESIGN.json'), path.join(context, 'DESIGN.json')];
    for (const c of new Set(candidates)) if (await exists(c)) return [md, c];
    return [md];
  });

  // Whether reading `file` stays in the repo: its path is in it, and so is its real path (nothing is read when absent).
  const staysInside = async (file: string) => {
    if (!within(root, file)) return false;
    try {
      return within(await realRoot, await realpath(file));
    } catch {
      return true;
    }
  };
  const foundAt = async (dir: string, reads: string[]): Promise<DesignLookup> => {
    for (const f of reads) if (!(await staysInside(f))) return { kind: 'outside' };
    return { kind: 'found', dir, reads };
  };

  // find_design_root, from the folder a target's walk starts in (fromDir memoises it)
  const walk = async (start: string): Promise<DesignLookup> => {
    const cwd = await realRoot; // the engine's working directory, as getcwd reports it
    const homes = [path.resolve(cwd, home)];
    try {
      const real = await realpath(homes[0]!);
      if (!homes.includes(real)) homes.push(real);
    } catch {
      // no such folder
    }
    let boundary: string | null = null;
    for (let dir = path.resolve(cwd, start); ; dir = path.dirname(dir)) {
      if (!within(root, dir)) return { kind: 'outside' }; // the engine would read above the repo root
      if (boundary === null) {
        const files = await designFiles(dir);
        if (files !== null) return foundAt(dir, files);
        let marked = false;
        for (const m of PROJECT_ROOT_MARKERS) if (await exists(path.join(dir, m))) marked = true;
        if (marked) {
          boundary = dir;
          if ((await isMonorepoRoot(dir)) || (await exists(path.join(dir, '.git')))) return { kind: 'none', dir };
        }
      } else {
        if (!homes.includes(dir) && (await isMonorepoRoot(dir))) {
          // the engine reads this root's DESIGN.md when it owns the boundary; izzy-ds reads less of the workspace files
          // than the engine might (only regular files), so the DESIGN.md is checked either way
          const files = await designFiles(dir);
          const checked = files === null ? null : await foundAt(dir, files);
          if (checked?.kind === 'outside') return checked;
          if (!(await ownsPath(dir, boundary))) return { kind: 'none', dir: boundary };
          return checked ?? { kind: 'none', dir };
        }
        if (await exists(path.join(dir, '.git'))) return { kind: 'none', dir: boundary };
      }
      if (homes.includes(dir) || path.dirname(dir) === dir) return { kind: 'none', dir: boundary ?? dir };
    }
  };
  // a walk that would list or read a folder or file outside the repo is `outside`
  const fromDir = (start: string) => once(`walk:${start}`, async (): Promise<DesignLookup> => {
    try {
      return await walk(start);
    } catch (err) {
      if (err instanceof LeavesRepo) return { kind: 'outside' };
      throw err;
    }
  });

  // design_system_start_dir: a folder target is its own start, a file's is its folder.
  return async (target: string) => {
    const abs = path.isAbsolute(target) ? target : path.resolve(await realRoot, target);
    let start: string;
    try {
      start = (await stat(abs)).isDirectory() ? abs : path.dirname(abs);
    } catch {
      start = path.extname(abs) === '' ? abs : path.dirname(abs);
    }
    return fromDir(start);
  };
}
