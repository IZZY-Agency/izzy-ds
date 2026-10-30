// The impeccable source runner (Plan 4 Task 7): `impeccable detect --json` with its own inline ignores off, design-system
// drift promoted to failures, and impeccable's config ignores reported as suppressions, never honoured.
//
// `--no-config` also turns off DESIGN.md (verified on 4.7.0, 2026-10-28), so the second pass can't recover a
// `design-system-*` finding. A config ignore that hides one is reported as the ignore entry itself, located in the
// config file. Every other finding a config ignore hides is recovered by the second pass at its real source line.
import { spawn } from 'node:child_process';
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

const DEFAULT_TIMEOUT_MS = 120_000;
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
  const reason = reasonOf(e);
  const fix = reason !== undefined ? ''
    : e.kind === 'ignoreValues'
      ? '; add a reason to the entry (impeccable ignores add-value --reason), or remove it and use an izzy-ds suppression'
      : '; impeccable cannot store a reason here; remove the ignore and use an izzy-ds inline marker with a reason, or izzy-ds check --accept <id> --reason "<who: why>"';
  const message = `impeccable config hides ${rule}${detail}; izzy-ds reports the ignore as a suppression${fix}`;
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

// `detector.designSystem.enabled: false` in a config file: DESIGN.md drift is hidden wholesale, and impeccable has no
// reason form for it, so the finding carries no reason and always fails.
async function designSystemDisabled(root: string): Promise<ImpeccableFinding[]> {
  const out: ImpeccableFinding[] = [];
  for (const file of CONFIG_FILES) {
    let text: string;
    let parsed: unknown;
    try {
      text = await readTextSafe(root, file);
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const detector = isObject(parsed) ? parsed.detector : undefined;
    const ds = isObject(detector) ? detector.designSystem : undefined;
    if (!isObject(ds) || ds.enabled !== false) continue;
    const at = /"enabled"\s*:\s*false/.exec(text.slice(Math.max(text.indexOf('"designSystem"'), 0)));
    const line = at === null ? 0 : text.slice(0, Math.max(text.indexOf('"designSystem"'), 0) + at.index).split('\n').length;
    const message = 'impeccable config turns off design-system checks; remove detector.designSystem.enabled: false — izzy-ds checks DESIGN.md drift on every run';
    out.push({
      antipattern: 'design-system-disabled', name: message, description: message, severity: 'warning', category: CONFIG_CATEGORY,
      file: path.join(root, file), line, snippet: '{"enabled":false}', selector: 'detector.designSystem.enabled',
      suppression: { marker: 'impeccable-config:designSystem' },
    });
  }
  return out;
}

// ---- running ----

interface Spawned {
  code: number;
  stdout: string;
  stderr: string;
}

// spawn with an argv array and no shell, in its own process group (execFile drops `detached`): the npm shim spawns the
// native engine, so a timeout kills the whole group. The process is gone when this resolves.
function spawnDetect(bin: string, args: string[], cwd: string, timeoutMs: number): Promise<Spawned & { timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...args], { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ timedOut, code: 1, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ timedOut, code: code ?? 1, stdout, stderr });
    });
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

/**
 * How many targets one impeccable run takes: at most `files`, and at most `chars` of argv (each target's length plus a
 * separator), well under ARG_MAX on macOS (1 MiB, environment included) and Linux, so a large repo never hits E2BIG.
 */
export const IMPECCABLE_BATCH = { files: 200, chars: 96 * 1024 } as const;

/** `targets` in order, cut into batches within `limit`; a target longer than `chars` runs alone. */
export function targetBatches(targets: readonly string[], limit: { files: number; chars: number }): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let chars = 0;
  for (const t of targets) {
    const cost = t.length + 1;
    if (batch.length > 0 && (batch.length >= limit.files || chars + cost > limit.chars)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(t);
    chars += cost;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

// One detect pass over every target, one impeccable run per batch; the first batch that fails fails the pass.
async function pass(
  bin: string, p: WebProject, targets: string[], extra: string[], timeoutMs: number, limit: { files: number; chars: number },
): Promise<{ raw: ImpeccableFinding[]; error?: string }> {
  const raw: ImpeccableFinding[] = [];
  for (const batch of targetBatches(targets, limit)) {
    const out = await spawnDetect(bin, ['detect', '--json', '--no-inline-ignores', ...extra, ...batch], p.root, timeoutMs);
    if (out.timedOut) return { raw: [], error: `impeccable timed out after ${timeoutMs / 1000} s` };
    if (out.code !== 0 && out.code !== 2) return { raw: [], error: tail(out.stderr, 20) || `impeccable exited with ${out.code}` };
    const found = parseFindings(out.stdout);
    if (found === null) return { raw: [], error: `impeccable printed no JSON: ${tail(out.stdout + out.stderr, 20)}` };
    raw.push(...found);
  }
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

/**
 * Runs `impeccable detect` on files (absolute) or URLs, with cwd = the repo root, in batches of `opts.batch`
 * (IMPECCABLE_BATCH by default). The timeout applies to each run.
 */
export async function runImpeccable(
  p: WebProject, targets: string[], opts: { timeoutMs?: number; batch?: { files: number; chars: number } } = {},
): Promise<{ raw: ImpeccableFinding[]; error?: string }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const limit = opts.batch ?? IMPECCABLE_BATCH;
  const bin = await binOf(p.dir, 'impeccable');
  const entries = await readConfigEntries(p.root);

  const first = await pass(bin, p, targets, [], timeoutMs, limit);
  if (first.error !== undefined) return { raw: [], error: first.error };
  let raw = first.raw;

  raw = [...raw, ...(await designSystemDisabled(p.root))];
  if (entries.length > 0) {
    const second = await pass(bin, p, targets, ['--no-config'], timeoutMs, limit);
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
