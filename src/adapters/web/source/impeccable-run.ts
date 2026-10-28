// The impeccable source runner (Plan 4 Task 7): `impeccable detect --json` with its own inline ignores off, design-system
// drift promoted to failures, and impeccable's config ignores reported as suppressions, never honoured.
//
// `--no-config` also turns off DESIGN.md (verified on 4.7.0, 2026-10-28), so the second pass can't recover a
// `design-system-*` finding. A config ignore that hides one is reported as the ignore entry itself, located in the
// config file. Every other finding a config ignore hides is recovered by the second pass at its real source line.
import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';
import path from 'node:path';
import { readTextSafe, toRepoPath } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import type { WebProject } from '../project.js';
import { binOf } from '../tools.js';
import { annotate, findSuppressions, type Suppression } from './suppressions.js';

export interface ImpeccableFinding {
  antipattern: string; name: string; description: string; severity: string; category: string;
  file: string; line: number; snippet: string; advisory?: boolean; ignoreValue?: string; selector?: string;
  suppression?: { marker: string; reason?: string };
}

const TIMEOUT_MS = 120_000;
const CONFIG_FILES = ['.impeccable/config.json', '.impeccable/config.local.json'] as const;
const KINDS = ['ignoreRules', 'ignoreFiles', 'ignoreValues'] as const;
type Kind = (typeof KINDS)[number];
const CONFIG_CATEGORY = 'config';
const isDesignSystem = (rule: string) => rule.startsWith('design-system-');

/** Failures: every non-advisory finding, and the advisory `design-system-*` ones (drift from the project's DESIGN.md). */
export function promote(raw: ImpeccableFinding[]): ImpeccableFinding[] {
  return raw.filter((f) => f.advisory !== true || isDesignSystem(f.antipattern));
}

/** The one mapper from an impeccable finding to a Finding (source and rendered stages). */
export function toFinding(f: ImpeccableFinding, root: string, render?: Finding['render']): Finding {
  const file = path.isAbsolute(f.file) ? toRepoPath(root, f.file) : undefined;
  return {
    rule: `web/impeccable/${f.antipattern}`,
    scope: 'web',
    stage: render === undefined ? 'source' : 'rendered',
    message: f.category === CONFIG_CATEGORY ? f.name : `${f.name}: ${f.snippet}`,
    ...(file === undefined ? {} : { file }),
    ...(f.line > 0 ? { line: f.line } : {}), // a config entry whose line can't be found has none (0)
    symbol: f.selector ?? '(file)',
    snippet: f.snippet,
    ...(render === undefined ? {} : { render }),
    ...(f.suppression === undefined ? {} : { suppression: f.suppression }),
  };
}

export function sourceFindings(raw: ImpeccableFinding[], root: string): Finding[] {
  return promote(raw).map((f) => toFinding(f, root));
}

// ---- config ignores ----

interface ConfigEntry {
  kind: Kind;
  index: number;
  file: string; // repo-relative config file
  text: string; // that file's text
  value: unknown;
}

const isObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

async function readConfigEntries(root: string): Promise<ConfigEntry[]> {
  const entries: ConfigEntry[] = [];
  for (const file of CONFIG_FILES) {
    let text: string;
    try {
      text = await readTextSafe(root, file);
    } catch {
      continue; // no such config file
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue; // impeccable ignores a config it can't parse
    }
    const detector = isObject(parsed) ? parsed.detector : undefined;
    if (!isObject(detector)) continue;
    for (const kind of KINDS) {
      const list = detector[kind];
      if (Array.isArray(list)) list.forEach((value, index) => entries.push({ kind, index, file, text, value }));
    }
  }
  return entries;
}

const reasonOf = (e: ConfigEntry): string | undefined => {
  const r = isObject(e.value) ? e.value.reason : undefined;
  return typeof r === 'string' && r !== '' ? r : undefined;
};
const ruleOf = (e: ConfigEntry): string | undefined => {
  if (e.kind === 'ignoreRules') return typeof e.value === 'string' ? e.value : undefined;
  if (e.kind === 'ignoreValues') return isObject(e.value) && typeof e.value.rule === 'string' ? e.value.rule : undefined;
  return undefined;
};
const globOf = (e: ConfigEntry): string | undefined => (e.kind === 'ignoreFiles' && typeof e.value === 'string' ? e.value : undefined);

// A rule pattern: a name, or a name with `*` wildcards.
function ruleMatches(pattern: string, rule: string): boolean {
  if (!pattern.includes('*')) return pattern === rule;
  const re = new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(rule);
}
const hidesDesignSystem = (pattern: string) => (pattern.includes('*') ? ruleMatches(pattern, 'design-system-x') : isDesignSystem(pattern));

// Whether an entry of `kind` hides this pass-two finding.
function entryHides(e: ConfigEntry, f: ImpeccableFinding, rel: string): boolean {
  const rule = ruleOf(e);
  if (e.kind === 'ignoreRules') return rule !== undefined && ruleMatches(rule, f.antipattern);
  if (e.kind === 'ignoreFiles') {
    const glob = globOf(e);
    return glob !== undefined && path.posix.matchesGlob(rel, glob.replace(/^\.\//, ''));
  }
  if (rule === undefined || !isObject(e.value) || !ruleMatches(rule, f.antipattern)) return false;
  const value = e.value.value;
  const files = Array.isArray(e.value.files) ? e.value.files.filter((g): g is string => typeof g === 'string') : [];
  if (files.length > 0 && !files.some((g) => path.posix.matchesGlob(rel, g.replace(/^\.\//, '')))) return false;
  if (typeof value !== 'string' || value === '*') return true;
  const v = value.toLowerCase();
  return f.ignoreValue?.toLowerCase() === v || f.snippet.toLowerCase().includes(v);
}

// 1-based line of the entry in its config file, or undefined when it can't be found.
function lineOfEntry(e: ConfigEntry): number | undefined {
  const keyAt = e.text.indexOf(`"${e.kind}"`);
  if (keyAt === -1) return undefined;
  const end = e.text.indexOf(']', keyAt);
  const section = e.text.slice(keyAt, end === -1 ? undefined : end);
  let at = -1;
  if (typeof e.value === 'string') {
    const needle = JSON.stringify(e.value);
    let from = 0;
    for (let n = 0; n <= e.index; n++) {
      at = section.indexOf(needle, from);
      if (at === -1) return undefined;
      from = at + needle.length;
    }
  } else if (isObject(e.value) && typeof e.value.rule === 'string') {
    const rule = new RegExp(`"rule"\\s*:\\s*${JSON.stringify(e.value.rule).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'g');
    const matches = [...section.matchAll(rule)];
    const own = matches[Math.min(e.index, matches.length - 1)];
    at = own?.index ?? -1;
  }
  if (at === -1) return undefined;
  const upTo = e.text.slice(0, keyAt + at);
  return upTo.split('\n').length;
}

// The entries of a config that hide a `design-system-*` finding, reported as findings located in the config file.
function entryFinding(e: ConfigEntry, root: string): ImpeccableFinding | null {
  let rule: string;
  let detail = '';
  if (e.kind === 'ignoreFiles') {
    const glob = globOf(e);
    if (glob === undefined) return null;
    rule = 'ignore-files';
    detail = ` ${glob}`;
  } else {
    const r = ruleOf(e);
    if (r === undefined || !hidesDesignSystem(r)) return null;
    rule = r;
    if (e.kind === 'ignoreValues' && isObject(e.value) && typeof e.value.value === 'string') detail = ` ${e.value.value}`;
  }
  const message = `impeccable config hides ${rule}${detail}; izzy-ds reports the ignore as a suppression`;
  const reason = reasonOf(e);
  const line = lineOfEntry(e);
  return {
    antipattern: rule,
    name: message,
    description: message,
    severity: 'warning',
    category: CONFIG_CATEGORY,
    file: path.join(root, e.file),
    line: line ?? 0,
    snippet: JSON.stringify(e.value),
    selector: `detector.${e.kind}[${e.index}]`,
    suppression: { marker: `impeccable-config:${e.kind}`, ...(reason === undefined ? {} : { reason }) },
  };
}

// ---- running ----

interface Spawned {
  code: number;
  stdout: string;
  stderr: string;
}

// execFile (no shell) in its own process group: the npm shim spawns the native engine, so a timeout kills the group.
function spawnDetect(bin: string, args: string[], cwd: string): Promise<Spawned> {
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    // `detached` reaches spawn (a new process group) though ExecFileOptions doesn't declare it.
    const options = { cwd, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8', detached: true } as const;
    const child = execFile(
      process.execPath,
      [bin, ...args],
      options as ExecFileOptionsWithStringEncoding,
      (err, stdout, stderr) => {
        if (timer !== undefined) clearTimeout(timer);
        const code = err === null ? 0 : typeof (err as NodeJS.ErrnoException).code === 'number' ? ((err as unknown) as { code: number }).code : 1;
        resolve({ code, stdout, stderr: err !== null && typeof (err as NodeJS.ErrnoException).code !== 'number' ? `${stderr}\n${err.message}` : stderr });
      },
    );
    timer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, TIMEOUT_MS);
  });
}

const tail = (s: string, n: number) => s.split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');

function parseFindings(stdout: string): ImpeccableFinding[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? (parsed as ImpeccableFinding[]) : null;
  } catch {
    return null;
  }
}

async function pass(bin: string, p: WebProject, targets: string[], extra: string[]): Promise<{ raw: ImpeccableFinding[]; error?: string }> {
  const out = await spawnDetect(bin, ['detect', '--json', '--no-inline-ignores', ...extra, ...targets], p.root);
  if (out.code !== 0 && out.code !== 2) return { raw: [], error: tail(out.stderr, 20) || `impeccable exited with ${out.code}` };
  const raw = parseFindings(out.stdout);
  if (raw === null) return { raw: [], error: `impeccable printed no JSON: ${tail(out.stdout + out.stderr, 20)}` };
  return { raw };
}

const key = (f: ImpeccableFinding) => `${f.antipattern}\0${f.file}\0${f.line}\0${f.snippet}\0${f.selector ?? ''}`;

// Sets `suppression` on findings an inline impeccable marker of their file covers (Plan 4 Task 4); never honoured.
async function annotateInline(raw: ImpeccableFinding[], root: string): Promise<ImpeccableFinding[]> {
  const byFile = new Map<string, Suppression[]>();
  for (const f of raw) {
    if (!path.isAbsolute(f.file) || f.suppression !== undefined) continue;
    const rel = toRepoPath(root, f.file);
    if (byFile.has(rel)) continue;
    try {
      byFile.set(rel, findSuppressions(await readTextSafe(root, rel)));
    } catch {
      byFile.set(rel, []); // not readable inside the repo: no markers to report
    }
  }
  return raw.map((f) => {
    if (!path.isAbsolute(f.file)) return f;
    const found = annotate([toFinding(f, root)], byFile)[0]?.suppression;
    return found === undefined || f.suppression !== undefined ? f : { ...f, suppression: found };
  });
}

/** Runs `impeccable detect` on files (absolute) or URLs, with cwd = the repo root. */
export async function runImpeccable(p: WebProject, targets: string[]): Promise<{ raw: ImpeccableFinding[]; error?: string }> {
  const bin = await binOf(p.dir, 'impeccable');
  const entries = await readConfigEntries(p.root);

  const first = await pass(bin, p, targets, []);
  if (first.error !== undefined) return { raw: [], error: first.error };
  let raw = first.raw;

  if (entries.length > 0) {
    const second = await pass(bin, p, targets, ['--no-config']);
    if (second.error !== undefined) return { raw: [], error: second.error };
    const seen = new Set(raw.map(key));
    const hidden: ImpeccableFinding[] = [];
    for (const f of second.raw) {
      if (seen.has(key(f)) || isDesignSystem(f.antipattern)) continue;
      const rel = path.isAbsolute(f.file) ? toRepoPath(p.root, f.file) : f.file;
      const by = entries.find((e) => entryHides(e, f, rel));
      if (by === undefined) continue;
      const reason = reasonOf(by);
      hidden.push({ ...f, suppression: { marker: `impeccable-config:${by.kind}`, ...(reason === undefined ? {} : { reason }) } });
    }
    const listed = entries.map((e) => entryFinding(e, p.root)).filter((f): f is ImpeccableFinding => f !== null);
    raw = [...raw, ...hidden, ...listed];
  }
  return { raw: await annotateInline(raw, p.root) };
}
