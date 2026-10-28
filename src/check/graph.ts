// The one dependency graph (spec §7.1). It decides which components a change affects (selection) and which inputs a
// cached rendered result depends on (its digest), so both read the same rules: a file that reaches a component's
// digest also selects that component when it changes. A wrong digest means a stale pass.
//
// Nodes:
// - global inputs: every file under the tokens, the registry, the config, the foundations specs and (in a consumer)
//   everything else synced under HOME_DIR except component and pattern specs: every built platform. globalStyles
//   matches: the platforms whose source globs match the file, or every platform. A platform's translations and
//   shared gallery files: that platform.
// - per component and platform it lists that's built here: its spec, its implementation file with the adapter's
//   import closure, its gallery files. Then its built-from children, transitively.
import path from 'node:path';
import { CONFIG_PATH, type Config } from '../core/config.js';
import { HOME_DIR, homeLayout } from '../core/layout.js';
import { REGISTRY_PATH } from '../core/registry.js';
import { isRepoPath, sha256 } from '../core/safe-fs.js';
import type { Spec } from '../core/seams.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';
import { canonicalJson, type Digester } from './digest.js';
import { expandGlobs, galleryGlobs, matchesAny } from './files.js';
import { builtPlatforms, PLATFORM_ORDER, type PreparedAdapter } from './prepare.js';

export interface ComponentInputs {
  spec: string;
  implementation: string[]; // the implementation file and its import closure (the file alone on an unresolved platform)
  galleries: string[];
}
export interface GraphComponent {
  name: string;
  platforms: Platform[]; // the platforms its spec lists that are built here
  inputs: Partial<Record<Platform, ComponentInputs>>;
  builtFrom: string[]; // as the spec lists them, dangling names included
  usedBy: string[]; // specs that list it in builtFrom
}
export interface GlobalInput {
  file: string;
  platforms: Platform[];
}
export interface DependencyGraph {
  config: Config;
  platforms: Platform[]; // built here
  globals: GlobalInput[];
  sourceFiles: Partial<Record<Platform, string[]>>;
  unresolved: Platform[]; // dependencies() null or threw, no ready adapter, or adapter off-host
  components: Record<string, GraphComponent>;
  errors: CheckUnitResult[];
}

const sortedUnique = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// The global-input rules for one config: the globs that find the global files, and the platforms any path touches.
// Classification is by path and glob, so a deleted file classifies like an existing one.
function globalRules(config: Config) {
  const platforms = builtPlatforms(config);
  const layout = homeLayout(config);
  const consumer = config.role === 'consumer';
  const fixed = [path.posix.join(layout.registryRoot, REGISTRY_PATH), CONFIG_PATH];
  const everyGlobs = [`${layout.tokens}/**`, `${layout.foundations}/**`, ...(consumer ? [`${HOME_DIR}/**`] : [])];
  // in a consumer, the synced specs follow the spec rule, not the global one
  const everyExclude = consumer ? [`${layout.specs}/components/**`, `${layout.specs}/patterns/**`] : [];
  const perPlatform = platforms.map((p) => {
    const pc = config.platforms[p]!;
    return { p, source: pc.source, globs: [...pc.translations, ...galleryGlobs(pc.galleries, null)] };
  });
  const touch = (file: string): Platform[] => {
    if (fixed.includes(file) || (matchesAny(file, everyGlobs) && !matchesAny(file, everyExclude))) return platforms;
    const hit = new Set<Platform>();
    if (matchesAny(file, config.globalStyles)) {
      const bySource = perPlatform.filter((x) => matchesAny(file, x.source)).map((x) => x.p);
      for (const p of bySource.length > 0 ? bySource : platforms) hit.add(p);
    }
    for (const x of perPlatform) if (matchesAny(file, x.globs)) hit.add(x.p);
    return platforms.filter((p) => hit.has(p));
  };
  return { fixed, everyGlobs, everyExclude, configuredGlobs: [...config.globalStyles, ...perPlatform.flatMap((x) => x.globs)], touch };
}

// One graph per Config object (runCheck loads a fresh Config each run) and per set of on-host prepared platforms, so a
// --platform run's narrowed graph and the attestation check's full graph never share an entry.
const memo = new WeakMap<Config, Map<string, Promise<DependencyGraph>>>();

export function getGraph(input: { root: string; config: Config; specs: Spec[]; prepared: PreparedAdapter[] }): Promise<DependencyGraph> {
  const key = sortedUnique(input.prepared.filter((pa) => pa.onHost).map((pa) => pa.platform)).join(',');
  const entries = memo.get(input.config) ?? new Map<string, Promise<DependencyGraph>>();
  memo.set(input.config, entries);
  const cached = entries.get(key);
  if (cached) return cached;
  const graph = buildGraph(input);
  entries.set(key, graph);
  graph.catch(() => {
    if (entries.get(key) === graph) entries.delete(key); // a failed build isn't remembered
  });
  return graph;
}

async function buildGraph({ root, config, specs, prepared }: { root: string; config: Config; specs: Spec[]; prepared: PreparedAdapter[] }): Promise<DependencyGraph> {
  const platforms = builtPlatforms(config);
  const rules = globalRules(config);
  const byName = new Map<string, Spec>();
  for (const s of specs) if (!byName.has(s.name)) byName.set(s.name, s);
  const list = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const listedOn = (s: Spec) => platforms.filter((p) => s.platforms.includes(p));
  const implOf = (s: Spec, p: Platform): string | undefined => {
    const impl = s.implementations[p];
    return impl !== undefined && isRepoPath(impl) ? impl : undefined;
  };

  // One dependencies() call per ready, on-host platform; every other built platform is unresolved.
  const onHost = new Map(prepared.filter((pa) => pa.onHost).map((pa) => [pa.platform, pa]));
  const closureOf = async (p: Platform): Promise<{ deps: Record<string, string[]> | null; error?: CheckUnitResult }> => {
    const pa = onHost.get(p);
    if (!pa) return { deps: null };
    const files = sortedUnique(list.filter((s) => listedOn(s).includes(p)).flatMap((s) => implOf(s, p) ?? []));
    try {
      const deps: unknown = await pa.adapter.dependencies(pa.ctx, files);
      // Anything but a record (an adapter bug) is no closure to trust: unresolved, like null. Read as "no imports",
      // it would let a cached result outlive a change to a file the closure should have listed.
      const isRecord = typeof deps === 'object' && deps !== null && !Array.isArray(deps);
      return { deps: isRecord ? (deps as Record<string, string[]>) : null };
    } catch (err) {
      return { deps: null, error: { unit: `${p}:dependencies`, scope: p, stage: 'spec', outcome: 'error', findings: [], detail: messageOf(err) } };
    }
  };

  const [every, configured, perPlatform] = await Promise.all([
    expandGlobs(root, rules.everyGlobs, rules.everyExclude),
    expandGlobs(root, rules.configuredGlobs),
    Promise.all(
      platforms.map(async (p) => {
        const pc = config.platforms[p]!;
        // every component's gallery files in one walk, with the placeholder as '*'; each component then filters them
        const [source, galleries, closure] = await Promise.all([
          expandGlobs(root, pc.source, pc.generated),
          expandGlobs(root, galleryGlobs(pc.galleries, '*')),
          closureOf(p),
        ]);
        return { p, source, galleries, closure };
      }),
    ),
  ]);

  const globals: GlobalInput[] = [];
  for (const file of sortedUnique([...rules.fixed, ...every, ...configured])) {
    const touched = rules.touch(file);
    if (touched.length > 0) globals.push({ file, platforms: touched });
  }

  const sourceFiles: Partial<Record<Platform, string[]>> = {};
  const unresolved: Platform[] = [];
  const errors: CheckUnitResult[] = [];
  const closures = new Map<Platform, Record<string, string[]>>();
  const galleryFiles = new Map<Platform, string[]>();
  for (const { p, source, galleries, closure } of perPlatform) {
    sourceFiles[p] = source;
    galleryFiles.set(p, galleries);
    if (closure.error) errors.push(closure.error);
    if (closure.deps === null) unresolved.push(p);
    else closures.set(p, closure.deps);
  }

  const components: Record<string, GraphComponent> = {};
  for (const s of list) {
    const inputs: Partial<Record<Platform, ComponentInputs>> = {};
    for (const p of listedOn(s)) {
      const impl = implOf(s, p);
      const deps = closures.get(p);
      const imported = impl !== undefined && deps && Object.hasOwn(deps, impl) && Array.isArray(deps[impl]) ? deps[impl] : [];
      const ownGlobs = galleryGlobs(config.platforms[p]!.galleries, s.name);
      inputs[p] = {
        spec: s.file,
        implementation: impl === undefined ? [] : sortedUnique([impl, ...imported.filter(isRepoPath)]),
        galleries: galleryFiles.get(p)!.filter((f) => matchesAny(f, ownGlobs)),
      };
    }
    components[s.name] = { name: s.name, platforms: listedOn(s), inputs, builtFrom: [...new Set(s.builtFrom)], usedBy: [] };
  }
  for (const parent of Object.values(components)) {
    for (const child of parent.builtFrom) own(components, child)?.usedBy.push(parent.name);
  }
  for (const c of Object.values(components)) c.usedBy = sortedUnique(c.usedBy);

  return { config, platforms, globals, sourceFiles, unresolved, components, errors };
}

const componentsOn = (g: DependencyGraph, p: Platform): string[] =>
  Object.values(g.components).filter((c) => c.platforms.includes(p)).map((c) => c.name);

/**
 * The components each changed path affects, per platform, each list sorted. Classification is by glob and by list
 * membership, so a deleted path classifies too. Affected components then pull in their `usedBy` ancestors that list
 * the same platform (walking through every spec that lists the component in built-from, transitively).
 */
export function affectedComponents(g: DependencyGraph, changed: string[]): Partial<Record<Platform, string[]>> {
  const { touch } = globalRules(g.config);
  const hit = new Map<Platform, Set<string>>(g.platforms.map((p) => [p, new Set<string>()]));
  const add = (p: Platform, name: string) => hit.get(p)?.add(name);
  const all = (p: Platform) => componentsOn(g, p).forEach((name) => add(p, name));

  // file -> the (platform, component) pairs whose spec, implementation closure or gallery lists it
  const listed = new Map<string, [Platform, string][]>();
  for (const c of Object.values(g.components)) {
    for (const p of c.platforms) {
      const i = c.inputs[p];
      if (!i) continue;
      for (const f of new Set([i.spec, ...i.implementation, ...i.galleries])) {
        const at = listed.get(f) ?? [];
        at.push([p, c.name]);
        listed.set(f, at);
      }
    }
  }
  const galleries = g.platforms.map((p) => ({ p, globs: g.config.platforms[p]!.galleries }));

  for (const f of changed) {
    for (const p of touch(f)) all(p);
    for (const [p, name] of listed.get(f) ?? []) add(p, name);
    for (const { p, globs } of galleries) {
      if (!matchesAny(f, galleryGlobs(globs, '*'))) continue;
      for (const name of componentsOn(g, p)) if (matchesAny(f, galleryGlobs(globs, name))) add(p, name);
    }
    for (const p of g.unresolved) if (matchesAny(f, g.config.platforms[p]!.source)) all(p);
  }

  const out: Partial<Record<Platform, string[]>> = {};
  for (const p of PLATFORM_ORDER) {
    const names = hit.get(p);
    if (!names || names.size === 0) continue;
    const seen = new Set<string>();
    const queue = [...names];
    while (queue.length > 0) {
      const name = queue.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      const c = own(g.components, name);
      if (!c) continue;
      if (c.platforms.includes(p)) names.add(name);
      queue.push(...c.usedBy);
    }
    out[p] = [...names].sort();
  }
  return out;
}

const globalsOn = (g: DependencyGraph, p: Platform): string[] => g.globals.filter((x) => x.platforms.includes(p)).map((x) => x.file);
const filesOf = (i: ComponentInputs | undefined): string[] => (i ? [i.spec, ...i.implementation, ...i.galleries] : []);

/**
 * The globals touching `platform`, plus the spec, implementation and gallery files of `component` and of every spec
 * it's built from, transitively (each on `platform`), sorted and unique.
 */
export function reachableInputs(g: DependencyGraph, platform: Platform, component: string): string[] {
  const files = globalsOn(g, platform);
  const seen = new Set<string>();
  const queue = [component];
  while (queue.length > 0) {
    const name = queue.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    const c = own(g.components, name);
    if (!c) continue; // a dangling built-from name
    files.push(...filesOf(c.inputs[platform]));
    queue.push(...c.builtFrom);
  }
  return sortedUnique(files);
}

export interface DigestExtras {
  tier: Tier;
  tools: Record<string, string | null>; // the adapter's toolVersions result
  compat: string; // sha256(canonicalJson(compat.json))
}

async function digestOver(files: string[], d: Digester, x: DigestExtras): Promise<string> {
  const inputs = await Promise.all(files.map(async (f) => [f, await d(f)]));
  return sha256(canonicalJson({ v: 1, inputs, tier: x.tier, tools: x.tools, compat: x.compat }));
}

/** The digest of every input reachable from `component` on `platform`, with the tier, tool versions and compat digest. */
export function componentDigest(g: DependencyGraph, d: Digester, platform: Platform, component: string, x: DigestExtras): Promise<string> {
  return digestOver(reachableInputs(g, platform, component), d, x);
}

/** The digest of every global touching `platform`, its source files and every component's inputs on it. */
export function platformDigest(g: DependencyGraph, d: Digester, platform: Platform, x: DigestExtras): Promise<string> {
  const files = [...globalsOn(g, platform), ...(g.sourceFiles[platform] ?? [])];
  for (const c of Object.values(g.components)) files.push(...filesOf(c.inputs[platform]));
  return digestOver(sortedUnique(files), d, x);
}
