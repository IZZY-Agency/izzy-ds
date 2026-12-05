// `izzy-ds migrate` (spec §9, Plan 3 Task 15): plans moving the schema-bearing files (.izzy-ds/config.json's `version`
// and the repo's own specs' `spec: izzy-ds/<component|pattern>@<n>`) to the formats this kit reads. Each file's chain of
// migrations becomes one `integrate`; any change in a home or both repo adds `izzy-ds build`. Only specs under specs/ are
// read: a consumer's .izzy-ds/home/specs/ is the home's generated mirror, which the home migrates and sync copies.
// No format change exists yet (format 1 is the first of both files), so MIGRATIONS is empty and the real command plans
// nothing on today's files; a file at a newer format than this kit reads is refused, writing nothing.
import { YAMLParseError, parse as parseYaml } from 'yaml';
import { CONFIG_PATH, ConfigError, FILE_FIELD, parseConfig } from '../core/config.js';
import { expandRepoGlobs } from '../core/glob.js';
import { readTextSafe } from '../core/safe-fs.js';
import { setUpWithInit } from '../core/setup-guide.js';
import { SPEC_FORMATS } from '../spec/parse.js';
import { isMissing } from './errno.js';
import { kitVersion } from './package.js';
import { finalizePlan } from './plan/finalize.js';
import { PlanError, type ApplyStep, type Plan, type PlanDraft } from './plan/types.js';

export interface Migration {
  file: 'config' | 'spec';
  from: number;
  to: number;
  apply(text: string): string;
}
/** The format changes this kit migrates, oldest first. None exists yet: format 1 is the first of both files. */
export const MIGRATIONS: Migration[] = [];

const SPEC_FORMAT = /^izzy-ds\/(component|pattern)@(\d+)$/;
const formatNumber = (f: string): number => Number(SPEC_FORMAT.exec(f)?.[2] ?? NaN);
/** The formats this kit reads: config `version`, and the number after '@' in Plan 2's SPEC_FORMATS (never a second literal). */
export const CURRENT_FORMATS: { readonly config: 1; readonly spec: number } = { config: 1, spec: formatNumber(SPEC_FORMATS.component) };
if (formatNumber(SPEC_FORMATS.pattern) !== CURRENT_FORMATS.spec) throw new Error('SPEC_FORMATS.component and SPEC_FORMATS.pattern must share one format number');

export const SPEC_GLOB = 'specs/**/*.md';

export interface MigrateOptions {
  createdAt: string; // the planning run's time, a full UTC ISO 8601 string
  migrations?: Migration[]; // default MIGRATIONS; tests pass test-only ones
  current?: { config: number; spec: number }; // default CURRENT_FORMATS; tests pass the formats their migrations lead to
}

interface Found {
  path: string;
  file: Migration['file'];
  kind?: 'component' | 'pattern'; // a spec's
  version: number;
  text: string;
}

const formatName = (f: Pick<Found, 'file' | 'kind'>, n: number): string => (f.file === 'config' ? `version ${n}` : `izzy-ds/${f.kind}@${n}`);
const readsNow = (file: Migration['file'], current: { config: number; spec: number }): string =>
  file === 'config' ? `version ${current.config}` : `izzy-ds/component@${current.spec} and izzy-ds/pattern@${current.spec}`;

// The format a spec's frontmatter names, or null when it names none this kit can tell (no frontmatter, YAML that doesn't
// parse, no `spec` key): such a file isn't migrate's to judge, and `izzy-ds check` reports it.
function specFormatOf(text: string): { kind: 'component' | 'pattern'; version: number } | null {
  const lines = text.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '---') return null;
  const end = lines.indexOf('---', 1);
  if (end === -1) return null;
  let fm: unknown;
  try {
    fm = parseYaml(lines.slice(1, end).join('\n'), { maxAliasCount: 0, uniqueKeys: true });
  } catch (e) {
    if (e instanceof YAMLParseError) return null;
    throw e;
  }
  const spec = fm !== null && typeof fm === 'object' && !Array.isArray(fm) ? (fm as Record<string, unknown>).spec : undefined;
  const m = typeof spec === 'string' ? SPEC_FORMAT.exec(spec) : null;
  return m ? { kind: m[1] as 'component' | 'pattern', version: Number(m[2]) } : null;
}

// The config's raw fields migrate needs, read without the schema (which reads only the current version).
function rawConfig(text: string): { version: number | null; role: unknown; packageDir: string } {
  let obj: unknown;
  try {
    obj = JSON.parse(text);
  } catch {
    parseConfig(text); // throws its ConfigError for text that isn't JSON
    throw new ConfigError('(root)', 'not valid JSON');
  }
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    parseConfig(text);
    throw new ConfigError('(root)', 'must be an object');
  }
  const o = obj as Record<string, unknown>;
  const v = o.version;
  return { version: Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null, role: o.role, packageDir: typeof o.packageDir === 'string' ? o.packageDir : '.' };
}

// The format `text` names for a file of `f`'s type, or null when it names none izzy-ds can read.
function formatAfter(f: Found, text: string): { kind?: Found['kind']; version: number } | null {
  if (f.file === 'config') {
    const v = rawConfig(text).version;
    return v === null ? null : { version: v };
  }
  return specFormatOf(text);
}

// Review 1 M05: one migration per file type and format; two are a kit bug, refused before any callback runs.
function assertOneWayForward(migrations: readonly Migration[], version: string): void {
  for (const m of migrations) {
    const n = migrations.filter((o) => o.file === m.file && o.from === m.from).length;
    if (n > 1) throw new PlanError('invalid', `izzy-ds ${version} lists ${n} migrations of the ${m.file} format from ${m.from}; each format has one way forward`);
  }
}

// `text` taken from `f.version` to `to` along `migrations`, or a PlanError naming the file and the format when no chain
// leads there. Review 1 M06: every leg must leave exactly the format it claims, of the file's own kind; a leg that throws
// or leaves another format is refused, naming the file and the leg.
function migrated(f: Found, to: number, migrations: readonly Migration[], version: string): string {
  let text = f.text;
  let at = f.version;
  while (at !== to) {
    const step = migrations.find((m) => m.file === f.file && m.from === at);
    if (step === undefined || step.to <= step.from || step.to > to) {
      throw new PlanError('invalid', `${f.path} is ${formatName(f, f.version)}, and izzy-ds ${version} has no migration from it to ${formatName(f, to)}`);
    }
    const leg = `${f.path}: izzy-ds ${version}'s migration from ${formatName(f, step.from)} to ${formatName(f, step.to)}`;
    try {
      text = step.apply(text);
    } catch (e) {
      throw new PlanError('invalid', `${leg} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    let left: ReturnType<typeof formatAfter>;
    try {
      left = formatAfter(f, text);
    } catch {
      left = null;
    }
    if (left === null || left.version !== step.to || left.kind !== f.kind) {
      throw new PlanError('invalid', `${leg} left ${left === null ? 'no format izzy-ds can read' : formatName({ file: f.file, ...(left.kind ? { kind: left.kind } : {}) }, left.version)}`);
    }
    at = step.to;
  }
  return text;
}

/**
 * The plan draft migrating every schema-bearing file to `opts.current` (CURRENT_FORMATS), before finalizePlan: one
 * `integrate` per file whose format is older (config first, then specs in path order), plus `izzy-ds build` when any
 * file changes outside a consumer. Throws PlanError('invalid') for a file made by a newer izzy-ds (every one named,
 * `made by a newer izzy-ds (<file>@<n>)`) or an older format no migration leads from, and ConfigError for a missing or
 * non-JSON config. Reads only; writes nothing.
 */
export async function draftMigrate(root: string, opts: MigrateOptions, deps: { pkgRoot?: string } = {}): Promise<PlanDraft> {
  const version = kitVersion(deps.pkgRoot);
  const current = opts.current ?? CURRENT_FORMATS;
  const migrations = opts.migrations ?? MIGRATIONS;
  assertOneWayForward(migrations, version);

  let configText: string;
  try {
    configText = await readTextSafe(root, CONFIG_PATH);
  } catch (e) {
    if (isMissing(e)) throw new ConfigError(FILE_FIELD, `${CONFIG_PATH} not found; ${await setUpWithInit(root)}`);
    throw e;
  }
  const config = rawConfig(configText);
  const found: Found[] = [];
  if (config.version !== null) found.push({ path: CONFIG_PATH, file: 'config', version: config.version, text: configText });
  for (const p of (await expandRepoGlobs(root, [SPEC_GLOB])).sort()) {
    const text = await readTextSafe(root, p);
    const format = specFormatOf(text);
    if (format !== null) found.push({ path: p, file: 'spec', kind: format.kind, version: format.version, text });
  }

  const newer = found.filter((f) => f.version > current[f.file]);
  if (newer.length > 0) {
    const files = newer.map((f) => `${f.path}@${f.version}`).join(', ');
    const kinds = [...new Set(newer.map((f) => f.file))];
    const reads = kinds.map((k) => (k === 'config' && kinds.length > 1 ? `config ${readsNow(k, current)}` : readsNow(k, current))).join(', ');
    const subject = newer.length === 1 ? `${newer[0]!.path} was` : `${newer.length} files were`;
    throw new PlanError('invalid', `${subject} made by a newer izzy-ds (${files}); izzy-ds ${version} reads ${reads}, so install a newer izzy-ds to migrate ${newer.length === 1 ? 'it' : 'them'}`);
  }

  const steps: ApplyStep[] = [];
  for (const f of found) {
    const to = current[f.file];
    if (f.version === to) continue;
    const after = migrated(f, to, migrations, version);
    steps.push({ kind: 'integrate', path: f.path, before: f.text, after, description: `migrate ${f.path} from ${formatName(f, f.version)} to ${formatName(f, to)}` });
  }
  if (steps.length > 0 && config.role !== 'consumer') {
    steps.push({ kind: 'run', command: ['izzy-ds', 'build'], description: 'rebuild the outputs from the migrated files' });
  }
  return {
    command: 'migrate',
    phase: 'migrate',
    createdAt: opts.createdAt,
    packageDir: config.packageDir,
    steps,
    notes: [],
    next: [],
    runsNeedFileSteps: true, // a build alone, once every integrate dropped, has nothing to rebuild
    reads: [CONFIG_PATH], // the role that decided the build
  };
}

/**
 * draftMigrate, finalized (finalizePlan: the planning gates, the ownership table's `migrate` rows, `base`, the digest).
 * Known limit (Task 15): finalizePlan parses the config on disk and the config each step leaves with this kit's config
 * loader, which reads only the current version; a config migration it can't check is refused in plain words first.
 */
export async function planMigrate(root: string, opts: MigrateOptions, deps: { pkgRoot?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Plan> {
  const draft = await draftMigrate(root, opts, deps);
  for (const s of draft.steps ?? []) {
    if (s.kind !== 'integrate' || s.path !== CONFIG_PATH) continue;
    const [from, to] = [rawConfig(s.before).version, rawConfig(s.after).version];
    for (const [text, v] of [[s.before, from], [s.after, to]] as const) {
      try {
        parseConfig(text);
      } catch (e) {
        if (!(e instanceof ConfigError) || e.field !== 'version') continue; // finalizePlan names any other config problem
        throw new PlanError('invalid', `izzy-ds ${kitVersion(deps.pkgRoot)} can't plan migrating ${CONFIG_PATH} from version ${from} to version ${to}: its config loader doesn't read version ${v}, so the plan can't be checked`);
      }
    }
  }
  return finalizePlan(root, draft, deps.pkgRoot, deps.env);
}
