// The one baseline (spec §7.5): `.izzy-ds/baseline.json` is the only place a finding can be accepted.
//
// Identity, a contract for Plans 3-6:
// - A finding with `render` set on a platform scope is *rendered*: rule + platform + component + state + the five
//   RenderConfig fields + element (`''` when absent). Anything else is *source*: rule + file + symbol + the hash of
//   the normalised snippet (each `''` when absent) + its occurrence index within that group.
// - Line numbers are never part of an identity, so unrelated edits that move a finding keep its id. The occurrence
//   index keeps repeated identical violations apart. A group is ordered by `line ?? 0`, then `message`, then
//   `suppression?.marker`, then `suppression?.reason`, then a canonical serialisation of the whole finding, so the
//   numbering never depends on the order an adapter reported the findings in.
// - `id` = `sha256(JSON.stringify(tuple))`, where the source tuple is
//   `['source', rule, file, symbol, snippetHash, occurrence]` and the rendered tuple is
//   `['rendered', rule, platform, component, state, brand, appearance, direction, textSize, locale, element]`.
// - A rendered identity has no occurrence index, so only its element tells two findings at one state and config
//   apart. A rendered finding without an element is still reported (its element is `''`) but can never be
//   accepted: `withAccepted` refuses it and the file requires a non-empty element. It fails closed.
//
// The file is read and written only through Plan 0's contained `readTextSafe` / `writeFileSafe`, and written only
// after `parseBaseline` accepts the exact text, in one canonical form (entries sorted by id, keys in a fixed order).
import { z } from 'zod';
import { isRepoPath, readTextSafe, sha256, writeFileSafe } from '../core/safe-fs.js';
import type { CheckUnitResult, Finding, Platform, RenderConfig, Scope, Stage } from '../core/types.js';

export const BASELINE_PATH = '.izzy-ds/baseline.json';
// '<who decided>: <why>' on one line. No character anywhere may be a control character or a line separator
// (U+0000-U+001F, U+007F: the isRepoPath rule, plus U+2028 and U+2029), so a tab is refused too. After that
// lookahead, the who part is non-colon text with at least one non-space character, then the colon, optional spaces,
// and a why that starts with a non-space character. Every quantifier is followed by a disjoint class, so the match
// runs in linear time even on a long hostile reason in the baseline file.
export const REASON = /^(?![\s\S]*[\u0000-\u001f\u007f\u2028\u2029])\s*[^:\s][^:]*: *\S.*$/;

export type FindingIdentity =
  | { kind: 'source'; rule: string; file: string; symbol: string; snippetHash: string; occurrence: number }
  | { kind: 'rendered'; rule: string; platform: Platform; component: string; state: string; config: RenderConfig; element: string };

export interface BaselineEntry {
  id: string; // 'sha256:<64 hex>' of the identity
  scope: Scope;
  stage: Stage; // where it was found; decides when it may be pruned
  identity: FindingIdentity;
  message: string; // for reviewers; not part of the identity
  reason: string; // matches REASON
  added: string; // YYYY-MM-DD
}

export interface Baseline {
  version: 1;
  entries: BaselineEntry[];
}

export interface FingerprintedFinding extends Finding {
  id: string;
  identity: FindingIdentity;
  baselined: boolean;
}

export class BaselineError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = 'BaselineError';
    this.field = field;
  }
}

// The kit's findings about a spec's rendered exceptions (rendered-exceptions.ts): `<platform>/rendered-exception-*`.
// They are never accepted, and an entry for one is refused, so a stale or expired exception can't be waved through.
const EXCEPTION_RULE = /^(?:web|ios|android)\/rendered-exception-(?:unmatched|expired|rule|evidence)$/;
export const isExceptionRule = (rule: string): boolean => EXCEPTION_RULE.test(rule);

type SourceIdentity = Extract<FindingIdentity, { kind: 'source' }>;

const PLATFORMS: readonly Platform[] = ['web', 'ios', 'android'];
const isPlatform = (s: Scope): s is Platform => (PLATFORMS as readonly string[]).includes(s);

// Code-unit order, so the result never depends on the host's locale.
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// JSON with every object's keys sorted, so two findings with equal content always serialise equally.
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => compare(a, b)))
      : v,
  );

// The occurrence order within a source group (see the header): never the input order.
const byOccurrence = (a: Finding, b: Finding): number =>
  (a.line ?? 0) - (b.line ?? 0) ||
  compare(a.message, b.message) ||
  compare(a.suppression?.marker ?? '', b.suppression?.marker ?? '') ||
  compare(a.suppression?.reason ?? '', b.suppression?.reason ?? '') ||
  compare(canonicalJson(a), canonicalJson(b));

export function normaliseSnippet(s: string): string {
  return s.normalize('NFC').replace(/\r\n/g, '\n').replace(/\s+/g, ' ').trim();
}

function idOf(identity: FindingIdentity): string {
  const tuple =
    identity.kind === 'source'
      ? ['source', identity.rule, identity.file, identity.symbol, identity.snippetHash, identity.occurrence]
      : [
          'rendered',
          identity.rule,
          identity.platform,
          identity.component,
          identity.state,
          identity.config.brand,
          identity.config.appearance,
          identity.config.direction,
          identity.config.textSize,
          identity.config.locale,
          identity.element,
        ];
  return sha256(JSON.stringify(tuple));
}

/**
 * A fresh identity with its keys (and the config's) in the one canonical order. Something that is not an identity
 * at run time (only reachable past the types) is returned as it is, for `parseBaseline` to name the field.
 */
function canonicalIdentity(identity: FindingIdentity): FindingIdentity {
  if (typeof identity !== 'object' || identity === null) return identity;
  if (identity.kind === 'source') {
    const { rule, file, symbol, snippetHash, occurrence } = identity;
    return { kind: 'source', rule, file, symbol, snippetHash, occurrence };
  }
  if (identity.kind !== 'rendered' || typeof identity.config !== 'object' || identity.config === null) return identity;
  const { rule, platform, component, state, config, element } = identity;
  const { brand, appearance, direction, textSize, locale } = config;
  return { kind: 'rendered', rule, platform, component, state, config: { brand, appearance, direction, textSize, locale }, element };
}

export function fingerprintAll(findings: readonly Finding[]): Map<Finding, { id: string; identity: FindingIdentity }> {
  const out = new Map<Finding, { id: string; identity: FindingIdentity }>();
  // Source findings by (rule, file, symbol, snippetHash); the occurrence index is assigned per group below.
  const groups = new Map<string, { finding: Finding; base: Omit<SourceIdentity, 'occurrence'> }[]>();
  // Each Finding object is fingerprinted once, even if it is passed twice: the map holds one value per object.
  for (const f of new Set(findings)) {
    if (f.render !== undefined && isPlatform(f.scope)) {
      const { component, state, config, element } = f.render;
      const identity = canonicalIdentity({
        kind: 'rendered',
        rule: f.rule,
        platform: f.scope,
        component,
        state,
        config,
        element: element ?? '',
      });
      out.set(f, { id: idOf(identity), identity });
      continue;
    }
    const base = {
      kind: 'source' as const,
      rule: f.rule,
      file: f.file ?? '',
      symbol: f.symbol ?? '',
      snippetHash: sha256(normaliseSnippet(f.snippet ?? '')),
    };
    const key = JSON.stringify([base.rule, base.file, base.symbol, base.snippetHash]);
    const group = groups.get(key);
    if (group) group.push({ finding: f, base });
    else groups.set(key, [{ finding: f, base }]);
  }
  for (const group of groups.values()) {
    // Only findings equal in content still tie here; they are interchangeable, so which gets which index is moot.
    group.sort((a, b) => byOccurrence(a.finding, b.finding));
    group.forEach(({ finding, base }, occurrence) => {
      const identity: FindingIdentity = { ...base, occurrence };
      out.set(finding, { id: idOf(identity), identity });
    });
  }
  return out;
}

/**
 * Moves every finding whose suppression has a non-blank reason out of the units, into `suppressed`. A `fail` unit
 * whose findings all moved becomes `pass`; no other outcome changes. A suppression without a reason stays a failing
 * finding. Every Finding returned is the same object as in the input (nothing is copied or changed), so lookups in
 * a `fingerprintAll` map still hit; the input units are not modified.
 *
 * The rule for every adapter: a unit that had a reason not to pass, apart from its findings, never becomes `pass` when
 * they are suppressed or baselined. A `not-run` or `error` outcome is that reason, so it is never overwritten here, and
 * evaluate() judges it beside the findings such a unit carries. A `fail` unit says it fails by its findings alone: an
 * adapter that adds findings to a not-run or error unit keeps the outcome (the web adapter's mergeStorybookA11y), or gives
 * what didn't run a unit of its own (its resultsOf). It never reports `fail` for both, which the core couldn't tell.
 */
export function splitSuppressions(results: CheckUnitResult[]): { results: CheckUnitResult[]; suppressed: Finding[] } {
  const suppressed: Finding[] = [];
  const out = results.map((r) => {
    const kept: Finding[] = [];
    let moved = 0;
    for (const f of r.findings) {
      if ((f.suppression?.reason?.trim() ?? '') !== '') {
        suppressed.push(f);
        moved++;
      } else kept.push(f);
    }
    if (moved === 0) return r;
    return { ...r, findings: kept, outcome: r.outcome === 'fail' && kept.length === 0 ? 'pass' : r.outcome };
  });
  return { results: out, suppressed };
}

// --- the file ---

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const platformEnum = z.enum(['web', 'ios', 'android']);

const identitySchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('source'),
    rule: z.string(),
    file: z.string().refine((f) => f === '' || isRepoPath(f), 'must be empty or a repo-relative POSIX path'),
    symbol: z.string(),
    snippetHash: z.string().regex(SHA256, 'must be sha256:<64 lower-case hex>'),
    occurrence: z.int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('rendered'),
    rule: z.string(),
    platform: platformEnum,
    component: z.string(),
    state: z.string(),
    config: z.strictObject({
      brand: z.string(),
      appearance: z.string(),
      direction: z.enum(['ltr', 'rtl']),
      textSize: z.enum(['default', 'largest']),
      locale: z.string(),
    }),
    element: z.string().min(1, 'a rendered identity needs an element; one without it can never be accepted'),
  }),
]);

const entrySchema = z.strictObject({
  id: z.string().regex(SHA256, 'must be sha256:<64 lower-case hex>'),
  scope: z.enum(['core', 'web', 'ios', 'android']),
  stage: z.enum(['freshness', 'spec', 'source', 'rendered']),
  identity: identitySchema,
  message: z.string(),
  reason: z.string().regex(REASON, 'must be "<who decided>: <why>" on one line'),
  added: z.iso.date('must be a YYYY-MM-DD date'),
}).superRefine((e, ctx) => {
  if (isExceptionRule(e.identity.rule)) {
    ctx.addIssue({ code: 'custom', path: ['identity', 'rule'], message: `${e.identity.rule} is about a spec's rendered exception and can never be accepted` });
  }
  // A rendered identity is found only in its platform's rendered stage; pruning trusts scope and stage.
  if (e.identity.kind !== 'rendered') return;
  if (e.stage !== 'rendered') {
    ctx.addIssue({ code: 'custom', path: ['stage'], message: `must be "rendered" for a rendered identity, not "${e.stage}"` });
  }
  if (e.scope !== e.identity.platform) {
    ctx.addIssue({ code: 'custom', path: ['scope'], message: `must be "${e.identity.platform}", the platform of its rendered identity, not "${e.scope}"` });
  }
});

const baselineSchema = z.strictObject({
  version: z.literal(1),
  entries: z.array(entrySchema).superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((e, i) => {
      if (e.id !== idOf(e.identity)) {
        ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `${e.id} does not match its identity (edited by hand?)` });
      } else if (seen.has(e.id)) {
        ctx.addIssue({ code: 'custom', path: [i, 'id'], message: `duplicate id ${e.id}` });
      }
      seen.add(e.id);
    });
  }),
});

// The cross-plan zod field rule (Task 1): an unknown key names the key itself; an empty path is '(root)'.
function fieldOf(issue: z.core.$ZodIssue): string {
  const path = issue.code === 'unrecognized_keys' ? [...issue.path, issue.keys[0] ?? ''] : issue.path;
  const field = path.map(String).join('.');
  return field === '' ? '(root)' : field;
}

export function parseBaseline(json: string): Baseline {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new BaselineError('(root)', `not valid JSON: ${(err as Error).message}`);
  }
  const parsed = baselineSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0] as z.core.$ZodIssue;
    throw new BaselineError(fieldOf(first), first.message);
  }
  const baseline: Baseline = parsed.data;
  return baseline;
}

export async function loadBaseline(root: string): Promise<Baseline> {
  let text: string;
  try {
    text = await readTextSafe(root, BASELINE_PATH);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, entries: [] };
    throw err;
  }
  return parseBaseline(text);
}

/** Entries sorted by id, every object's keys in one fixed order, two-space indent, one trailing newline. */
export function serializeBaseline(b: Baseline): string {
  const entries = [...b.entries]
    .sort((x, y) => compare(x.id, y.id))
    .map(({ id, scope, stage, identity, message, reason, added }) => ({
      id,
      scope,
      stage,
      identity: canonicalIdentity(identity),
      message,
      reason,
      added,
    }));
  return `${JSON.stringify({ version: b.version, entries }, null, 2)}\n`;
}

/**
 * Adds an entry per finding whose id is not yet in `b`; never removes one. Throws for a reason that fails REASON,
 * and (field `element`) for a rendered finding without `render.element`: its id would cover every other
 * element-less finding of that rule at that state and config. So does one whose element is not known (`render.unplaced`).
 */
export function withAccepted(b: Baseline, findings: readonly FingerprintedFinding[], reason: string, date: string): Baseline {
  if (!REASON.test(reason)) {
    throw new BaselineError('reason', `${JSON.stringify(reason)} must be "<who decided>: <why>" on one line`);
  }
  for (const f of findings) {
    if (isExceptionRule(f.rule)) {
      throw new BaselineError('rule', `${f.rule} is about a spec's rendered exception and can never be accepted: change the exception in the spec`);
    }
    if (f.identity.kind === 'rendered' && (!f.render?.element || f.identity.element === '')) {
      const { component, state } = f.identity;
      throw new BaselineError(
        'element',
        `${f.rule} at ${component}/${state} names no element, so it can't be accepted: its id would also cover every other element-less ${f.rule} finding there`,
      );
    }
    if (f.render?.unplaced !== undefined) throw new BaselineError('element', `${f.rule} at ${f.render.component}/${f.render.state} can't be accepted: ${f.render.unplaced}`);
  }
  const ids = new Set(b.entries.map((e) => e.id));
  const added: BaselineEntry[] = [];
  for (const f of findings) {
    if (ids.has(f.id)) continue;
    ids.add(f.id);
    added.push({
      id: f.id,
      scope: f.scope,
      stage: f.stage,
      identity: canonicalIdentity(f.identity),
      message: f.message,
      reason,
      added: date,
    });
  }
  return { version: b.version, entries: [...b.entries, ...added] };
}

/** Removes the entries not `seen` in this run whose scope `ranSuccessfully`; never adds one. */
export function pruned(
  b: Baseline,
  seen: ReadonlySet<string>,
  ranSuccessfully: (e: BaselineEntry) => boolean,
): { baseline: Baseline; removed: BaselineEntry[] } {
  const kept: BaselineEntry[] = [];
  const removed: BaselineEntry[] = [];
  for (const e of b.entries) {
    if (!seen.has(e.id) && ranSuccessfully(e)) removed.push(e);
    else kept.push(e);
  }
  return { baseline: { version: b.version, entries: kept }, removed };
}

/** Writes exactly `serializeBaseline(b)`, and only after `parseBaseline` accepts that text. */
export async function saveBaseline(root: string, b: Baseline): Promise<void> {
  const text = serializeBaseline(b);
  parseBaseline(text);
  await writeFileSafe(root, BASELINE_PATH, text);
}
