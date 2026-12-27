// The rendered stage (spec §7.1): which components each platform renders, which results the cache serves, and which
// spec states no unit covers. The render matrix per tier is the adapters' job (they receive `tier`); the tier is part
// of every cache key and digest, so matrices never mix.
//
// Per platform:
// - targets: every component on it at `nightly`, with `scope.all`, or on an unresolved platform (no import closures,
//   so nothing can narrow its work); otherwise the graph's affected components plus the scope's components that list
//   it;
// - the cache (resolved platforms only, read never on `nightly`, and only as far as cacheUse trusts it): a component's
//   entry is keyed by its name and holds its component units, digested over every input reachable from it;
//   '@platform' holds the platform-wide units (routes), digested over every input of the platform, every gallery file
//   included. A hit is a real result of identical inputs, tier, tool versions and compat.json, so it's reported
//   exactly as a fresh unit would be;
// - the adapter renders the rest: `{ all: true }` at nightly, on an unresolved platform, or when nothing is reused;
//   else the components left, with no files when '@platform' hit. Without that hit the platform-wide work is owed
//   (its last result may hold a failing route or screen no entry kept), so the call names the files that start it:
//   every source file when the change reaches every component (`scope.all`, or a scope file that is a global input
//   of the platform); otherwise the scope files matching the platform's globs, plus the source and spec-less gallery
//   files whose import closure holds a scope file; every source file when that leaves none; and `{ all: true }` when
//   the platform has no source file;
// - the '@platform' contract with the adapters (Plans 4-6): a call with `all` or non-empty `files` renders every route
//   (all platform-wide work), so its non-component units are the whole platform-wide result, and that is what
//   '@platform' stores; a call with empty `files` renders none;
// - no unit at all (an '@platform' hit with no platform-wide unit and every target served, or a files-only call where
//   the adapter found nothing platform-wide to render): the platform passes as `<p>:rendered:unaffected`, so a
//   narrowed run that doesn't reach it never reads as missing coverage. Components requested and none returned stays
//   `<p>:rendered:none`.
// Only pass and fail are ever stored: a component with any other unit, or with no unit, renders again next run. A
// platform-wide gap (a non-component unit that is neither, e.g. a Storybook a11y run that didn't start) stores nothing
// for the platform in that run: served from the cache, the components would pass while the gap disappeared. An
// entry is stored only when its inputs digest the same after the render as before it, so a file saved mid-render
// never leaves a result keyed to inputs it may not have seen.
import type { CheckScope, Spec } from '../core/seams.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';
import { cacheKey, dropCache, readCache, writeCache, type CacheUse } from './cache.js';
import { createDigester, type Digester } from './digest.js';
import { repoPaths } from '../core/glob.js';
import { galleryGlobs } from './files.js';
import {
  affectedComponents, componentDigest, globalInputPlatforms, platformDigest, type DependencyGraph, type DigestExtras,
} from './graph.js';
import type { PreparedAdapter } from './prepare.js';
import { parseRenderedUnitId } from './units.js';

export interface RenderedStageInput {
  root: string;
  tier: Tier;
  scope: CheckScope;
  graph: DependencyGraph;
  specs: Spec[];
  prepared: PreparedAdapter[]; // selected, on-host platforms that passed compat
  digester: Digester;
  // tools = the toolVersions result from runCheck's compat step; compat = sha256(canonicalJson(compat)). A platform
  // without extras never reads or writes the cache.
  extras: Partial<Record<Platform, DigestExtras>>;
  readOnly: boolean;
  // what cacheUse allows (cache.ts); absent: read and write. Nightly never reads, and readOnly never writes, either way.
  cache?: CacheUse;
}
export interface RenderedStageOutput {
  results: CheckUnitResult[];
  affected: 'all' | Partial<Record<Platform, string[]>>; // the targets per platform; 'all' at nightly or with scope.all
  cached: Partial<Record<Platform, string[]>>; // the components whose units came from the cache
}

/** The cache subject of a platform's non-component rendered units (routes, platform-wide checks). */
export const PLATFORM_SUBJECT = '@platform';

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (xs: Iterable<string>): string[] => [...new Set(xs)].sort(compare);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const ran = (r: CheckUnitResult): boolean => r.outcome === 'pass' || r.outcome === 'fail';

export async function runRenderedStage(input: RenderedStageInput): Promise<RenderedStageOutput> {
  const everything = input.tier === 'nightly' || input.scope.all;
  const changed = input.scope.all ? {} : affectedComponents(input.graph, input.scope.files);
  const globalChange = input.scope.all ? [] : globalInputPlatforms(input.graph, input.scope.files);
  const results: CheckUnitResult[] = [];
  const affected: Partial<Record<Platform, string[]>> = {};
  const cached: Partial<Record<Platform, string[]>> = {};
  // One platform at a time: each render boots its own browser, simulator or emulator.
  for (const pa of input.prepared) {
    const out = await renderPlatform(input, pa, changed[pa.platform] ?? [], globalChange.includes(pa.platform));
    results.push(...out.results);
    affected[pa.platform] = out.targets;
    cached[pa.platform] = out.cached;
  }
  return { results, affected: everything ? 'all' : affected, cached };
}

interface PlatformOutput {
  results: CheckUnitResult[];
  targets: string[];
  cached: string[];
}

async function renderPlatform(input: RenderedStageInput, pa: PreparedAdapter, changed: string[], globalChange: boolean): Promise<PlatformOutput> {
  const { root, tier, scope, graph } = input;
  const p = pa.platform;
  const nightly = tier === 'nightly';
  // Resolved: its import closures are known. Without them nothing can narrow the platform's work (spec §7.1: run
  // everything when dependencies can't be resolved), so an unresolved platform renders everything in every scope.
  const resolved = graph.platforms.includes(p) && !graph.unresolved.includes(p);
  const onP = Object.values(graph.components).filter((c) => c.platforms.includes(p)).map((c) => c.name);
  const targets =
    nightly || scope.all || !resolved ? sortedUnique(onP) : sortedUnique([...changed, ...scope.components.filter((n) => onP.includes(n))]);

  // Digests, when the cache is in play: a resolved platform (a known closure) with digest extras, unless nothing
  // would read or write (nightly never reads; readOnly never writes; cacheUse may allow neither). A digest that
  // rejects (a path refused because it leads outside the repo, or a read failure) leaves no input the cache could
  // trust: the platform's error.
  const extras = input.extras[p];
  const reads = (input.cache?.read ?? true) && !nightly;
  const writes = (input.cache?.write ?? true) && !input.readOnly;
  let digests: { components: Map<string, string>; platform: string } | null = null;
  if (extras !== undefined && resolved && (reads || writes)) {
    try {
      const pairs = await Promise.all(targets.map(async (n) => [n, await componentDigest(graph, input.digester, p, n, extras)] as const));
      digests = { components: new Map(pairs), platform: await platformDigest(graph, input.digester, p, extras) };
    } catch (err) {
      return { results: [errorUnit(p, `can't digest the rendered inputs: ${messageOf(err)}`)], targets, cached: [] };
    }
  }

  // Hits. Never on nightly: its { all: true } results would otherwise mix with cached ones.
  const hits = new Map<string, CheckUnitResult[]>();
  let platformHit: CheckUnitResult[] | null = null;
  if (digests !== null && reads) {
    const d = digests;
    const entries = await Promise.all(targets.map((n) => readCache(root, cacheKey(p, n, tier), d.components.get(n)!)));
    targets.forEach((n, i) => {
      const got = entries[i];
      // an entry this stage could have written: at least one unit, every one this component's on this platform
      if (got && got.length > 0 && got.every((u) => isRenderedOn(u, p) && componentOf(u, p) === n)) hits.set(n, got);
    });
    const got = await readCache(root, cacheKey(p, PLATFORM_SUBJECT, tier), d.platform);
    // only non-component units: a call that rendered a spec-less gallery entry never writes '@platform' (see store)
    if (got && got.every((u) => isRenderedOn(u, p) && componentOf(u, p) === null)) platformHit = got;
  }
  const toRun = targets.filter((n) => !hits.has(n));

  // The adapter scope. Without an '@platform' hit the platform-wide work is owed, whatever the change: the last
  // result for it may hold a failing route or screen that no entry kept. So the call always starts it, with the files
  // the change reaches or else every source file, or `{ all: true }` when the platform has none. Only an '@platform'
  // hit with every target served leaves nothing to call.
  let call: CheckScope | null;
  if (nightly || !resolved || (scope.all && hits.size === 0 && platformHit === null)) call = { all: true };
  else if (platformHit !== null) call = toRun.length === 0 ? null : { all: false, files: [], components: toRun };
  else {
    const sources = graph.sourceFiles[p] ?? [];
    let files: string[];
    if (scope.all || globalChange) files = sources;
    else {
      // the source files and spec-less gallery files whose import closure holds a scope file
      const paths = repoPaths(root, graph);
      const closures = [...Object.entries(graph.sourceClosures[p] ?? {}), ...Object.entries(graph.speclessGalleries[p] ?? {})];
      const changedFiles = new Set(paths.named(closures.flatMap(([, deps]) => deps), scope.files));
      const importers = closures.filter(
        ([, deps]) => deps.some((d) => changedFiles.has(d)),
      );
      files = sortedUnique([...scope.files.filter((f) => paths.matches(f, platformGlobs(graph, p))), ...importers.map(([f]) => f)]);
    }
    if (files.length === 0) files = sources;
    call = files.length === 0 ? { all: true } : { all: false, files, components: toRun };
  }

  let fresh: CheckUnitResult[] = [];
  let failed: CheckUnitResult | null = null;
  if (call !== null) {
    try {
      fresh = [...(await pa.adapter.run({ ...pa.ctx, scope: call }, 'rendered'))];
      const requested = call.all || call.components.length > 0;
      if (fresh.length === 0 && requested) {
        failed = { unit: `${p}:rendered:none`, scope: p, stage: 'rendered', outcome: 'not-run', findings: [], detail: 'adapter returned no results' };
      }
    } catch (err) {
      failed = errorUnit(p, messageOf(err));
    }
  }

  if (call !== null && digests !== null && extras !== undefined && writes) {
    const stored = failed === null && (await store(input, p, call, toRun, new Set(onP), fresh, digests, extras));
    // a call that owed the platform-wide answer and didn't store one (no answer, a throw, a platform-wide gap, an input
    // that changed) drops the '@platform' entry it could not refresh, so no later run reuses it (PR #47 review W12)
    if (!stored && (call.all || call.files.length > 0)) await dropCache(root, cacheKey(p, PLATFORM_SUBJECT, tier));
  }

  // Fresh units win over cached ones with the same id (an adapter that rendered more than it was asked), so no unit id
  // is reported twice. Reported in unit-id order, so a cached run reads exactly like the fresh run it reuses.
  const freshIds = new Set(fresh.map((u) => u.unit));
  const reused = [...hits.values(), platformHit ?? []].flat().filter((u) => !freshIds.has(u.unit));
  const platformResults = [...reused, ...fresh, ...(failed ? [failed] : [])].sort((a, b) => compare(a.unit, b.unit));
  // No unit: nothing was requested (a request with no answer is `none` above, a throw an error), so nothing is affected.
  if (platformResults.length === 0) {
    const unaffected: CheckUnitResult = {
      unit: `${p}:rendered:unaffected`, scope: p, stage: 'rendered', outcome: 'pass', findings: [],
      detail: 'no component or route is affected by this change',
    };
    return { results: [unaffected], targets, cached: [] };
  }
  const servedFrom = sortedUnique(reused.flatMap((u) => componentOf(u, p) ?? []));
  // after a failed call (a throw, or none) the failed unit explains every requested component: coverage is the hits'
  const rendered = sortedUnique(failed !== null ? hits.keys() : [...toRun, ...hits.keys()]);
  return { results: [...platformResults, ...stateCoverage(input.specs, p, rendered, platformResults)], targets, cached: servedFrom };
}

// Component units under their component, for each component the call rendered, when it returned at least one unit
// and every one passed or failed. The rest under '@platform', when the call started the platform-wide work and
// returned at least one unit. A unit
// of a gallery entry with no spec on `p` (a screen) is platform-wide work that no digest covers: it's never stored,
// and a call that rendered one never writes '@platform', so the next run renders the routes and the screens again.
// Any platform-wide unit (non-component or spec-less) that isn't pass or fail stores nothing at all. Each entry is
// re-digested with a fresh digester (the run's own one remembers the first reads) and written only when nothing
// changed during the render.
async function store(
  input: RenderedStageInput,
  p: Platform,
  call: CheckScope,
  toRun: string[],
  specced: ReadonlySet<string>, // the components on `p` that have a spec
  fresh: CheckUnitResult[],
  digests: { components: Map<string, string>; platform: string },
  extras: DigestExtras,
): Promise<boolean> {
  const { root, tier, graph } = input;
  const specless = (u: CheckUnitResult) => {
    const name = componentOf(u, p);
    return name !== null && !specced.has(name);
  };
  // a platform-wide gap: this run's results aren't complete for the platform, so none of them is stored
  if (fresh.some((u) => (componentOf(u, p) === null || specless(u)) && !ran(u))) return false;
  const after = createDigester(root);
  // false when an input changed, or can no longer be read, since the digest before the render
  const unchanged = (digest: () => Promise<string>, before: string) => digest().then((d) => d === before, () => false);
  const byComponent = new Map<string, CheckUnitResult[]>();
  const platformWide: CheckUnitResult[] = [];
  for (const u of fresh) {
    const name = componentOf(u, p);
    if (name === null) platformWide.push(u);
    else byComponent.set(name, [...(byComponent.get(name) ?? []), u]);
  }
  const storable = (us: CheckUnitResult[]) => us.every((u) => isRenderedOn(u, p) && ran(u));
  const writes: Promise<boolean>[] = [];
  const write = async (subject: string, digest: () => Promise<string>, before: string, us: CheckUnitResult[]) =>
    (await unchanged(digest, before)) && writeCache(root, cacheKey(p, subject, tier), before, us);
  for (const n of toRun) {
    const us = byComponent.get(n);
    if (us && us.length > 0 && storable(us)) {
      writes.push(write(n, () => componentDigest(graph, after, p, n, extras), digests.components.get(n)!, us));
    }
  }
  // A call that answered nothing at all stores no '@platform' (issue #36): an adapter's [] to a files call may be one that
  // owed a platform-wide not-run. An adapter confirms that nothing platform-wide is owed with a unit (the web adapter's
  // `web:rendered:routes` pass, PR #47 review W12), which is stored like any other answer.
  let platform: Promise<boolean> = Promise.resolve(false);
  if ((call.all || call.files.length > 0) && fresh.length > 0 && storable(platformWide) && !fresh.some(specless)) {
    platform = write(PLATFORM_SUBJECT, () => platformDigest(graph, after, p, extras), digests.platform, platformWide);
  }
  await Promise.all(writes); // a failed write is a miss next run, never an error
  return platform; // whether '@platform' now holds this call's answer
}

/**
 * A not-run unit `<p>:coverage:<Name>/<state>` for each spec state of each rendered component that no unit covers.
 * Any unit `parseRenderedUnitId` reads as that component and state covers it, whatever its check, outcome or
 * `requires`: its existence proves the gallery entry exists. The platform is skipped only when it has no component
 * unit at all in this run (fresh or cached) and one of its rendered units that isn't a component unit is not-run or an
 * error without `requires: 'ci-environment'`: that unit (no gallery, a setup failure, a crashed adapter) explains the
 * gap. Beside any component unit, a missing state is a real gap. Coverage units themselves count for neither.
 */
export function stateCoverage(specs: Spec[], platform: Platform, components: string[], results: CheckUnitResult[]): CheckUnitResult[] {
  const coveragePrefix = `${platform}:coverage:`;
  const mine = results.filter((r) => r.scope === platform && r.stage === 'rendered' && !r.unit.startsWith(coveragePrefix));
  const isComponentUnit = (r: CheckUnitResult) => parseRenderedUnitId(r.unit)?.platform === platform;
  const explained =
    !mine.some(isComponentUnit) &&
    mine.some((r) => parseRenderedUnitId(r.unit) === null && (r.outcome === 'not-run' || r.outcome === 'error') && r.requires !== 'ci-environment');
  if (explained) return [];
  const covered = new Set<string>();
  for (const r of mine) {
    const u = parseRenderedUnitId(r.unit);
    if (u !== null && u.platform === platform) covered.add(JSON.stringify([u.component, u.state]));
  }
  const out: CheckUnitResult[] = [];
  for (const name of sortedUnique(components)) {
    const spec = specs.find((s) => s.name === name); // the first, as the graph takes it
    if (!spec) continue;
    for (const state of spec.states) {
      if (covered.has(JSON.stringify([name, state]))) continue;
      out.push({
        unit: `${coveragePrefix}${name}/${state}`, scope: platform, stage: 'rendered', outcome: 'not-run', findings: [],
        detail: 'no rendered unit for this state',
      });
    }
  }
  return out;
}

function errorUnit(p: Platform, detail: string): CheckUnitResult {
  return { unit: `${p}:rendered`, scope: p, stage: 'rendered', outcome: 'error', findings: [], detail };
}

const isRenderedOn = (u: CheckUnitResult, p: Platform): boolean => u.scope === p && u.stage === 'rendered';

/** The component a rendered unit of platform `p` belongs to, or null for a unit that isn't a component unit. */
function componentOf(u: CheckUnitResult, p: Platform): string | null {
  const parsed = parseRenderedUnitId(u.unit);
  return parsed !== null && parsed.platform === p ? parsed.component : null;
}

// Every glob of the platform's config: a scope file matching one starts the platform-wide work.
function platformGlobs(graph: DependencyGraph, p: Platform): string[] {
  const pc = graph.config.platforms[p];
  if (!pc) return [];
  return [...pc.source, ...pc.generated, ...pc.components, ...galleryGlobs(pc.galleries, '*'), ...galleryGlobs(pc.galleries, null), ...pc.translations];
}
