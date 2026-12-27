// The one dependency graph (spec §7.1). It decides which components a change affects (selection) and which inputs a
// cached rendered result depends on (its digest), so both read the same rules: a file that reaches a component's
// digest also selects that component when it changes. A wrong digest means a stale pass.
//
// Nodes:
// - global inputs, each touching some built platforms:
//   - every platform: the registry, the config, every file under the tokens and the foundations specs, and (in a
//     consumer) everything else synced under HOME_DIR except component and pattern specs;
//   - platform p: its kit files `.izzy-ds/<p>/**` (never entering the build output under them), its translations, its
//     shared gallery files (gallery globs without the placeholder) and their import closure;
//   - web: the lockfiles, package.json and build configs directly in the repo root and in packageDir (each directory
//     listed once, not walked), the import closure of next/tailwind/postcss configs, and `<packageDir>/public/**`;
//   - globalStyles matches: the platforms whose source globs match the file, or every platform.
// - per component and platform it lists that's built here: its spec, its implementation file with its import closure,
//   and its gallery files with their import closure. Then its built-from children, transitively.
// - per platform: its source files and their import closure (`sourceClosures`), which the platform-wide work (routes)
//   renders, so `platformDigest` covers them (a page's data file is an input of its route); and every gallery file no
//   spec on it owns (a screen) with its import closure (`speclessGalleries`), platform-wide work too.
// Dot segments: Plan 0's matcher never lets `*` or `**` match one a glob doesn't name, so `tokens/**` leaves out
// `tokens/.x`, and a consumer's `.izzy-ds/home/**` leaves out the impeccable sidecar. Walk and classifier share the
// globs, so they agree.
import path from 'node:path';
import { CONFIG_PATH, type Config } from '../core/config.js';
import { HOME_DIR, homeLayout } from '../core/layout.js';
import { REGISTRY_PATH } from '../core/registry.js';
import { isRepoPath, sha256 } from '../core/safe-fs.js';
import type { Spec } from '../core/seams.js';
import type { CheckUnitResult, Platform, Tier } from '../core/types.js';
import { canonicalJson, type Digester } from './digest.js';
import { componentExcludes, filesInDir, galleryGlobs, matchesAny } from './files.js';
import { gapUnits } from './gaps.js';
import { repoPaths, walkRepo, type RepoGap, type RepoPaths } from '../core/glob.js';
import { builtPlatforms, PLATFORM_ORDER, type PreparedAdapter } from './prepare.js';

export interface ComponentInputs {
  spec: string;
  implementationFile?: string; // the spec's own implementation file (absent when it has none or an unsafe path)
  implementation: string[]; // the implementation file and its import closure (the file alone on an unresolved platform)
  galleries: string[]; // its gallery files and their import closure (the files alone on an unresolved platform)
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
  root: string; // of the repository its paths are in: a changed path is compared with them there (repoPaths)
  config: Config;
  platforms: Platform[]; // built here
  globals: GlobalInput[];
  sourceFiles: Partial<Record<Platform, string[]>>;
  // each source file's import closure, on resolved platforms (a file with no imports has no entry): the platform-wide
  // work's inputs beyond the source globs, and the source files a narrowed run's changed file reaches
  sourceClosures: Partial<Record<Platform, Record<string, string[]>>>;
  // each gallery file the gallery globs find that no spec listing the platform owns (a screen), with its import closure
  // ([] when it has none, or on an unresolved platform): platform-wide work, so `platformDigest` covers it
  speclessGalleries: Partial<Record<Platform, Record<string, string[]>>>;
  unresolved: Platform[]; // no closures (closureless), or a gap in its inputs: no digest covers it
  closureless: Platform[]; // dependencies() null, threw or unusable, no ready adapter, or adapter off-host
  // on an unresolved platform, the files its adapter said it couldn't follow, sorted; no entry when it named none
  unresolvedFiles: Partial<Record<Platform, string[]>>;
  components: Record<string, GraphComponent>;
  errors: CheckUnitResult[]; // the closures that failed
  gaps: GraphGap[]; // what no walk could look at, by platform and path (issue #121)
}
export interface GraphGap {
  platform: Platform;
  gap: RepoGap;
  unit: CheckUnitResult; // its `error` unit
}

const sortedUnique = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
const own = <T>(rec: Record<string, T>, key: string): T | undefined => (Object.hasOwn(rec, key) ? rec[key] : undefined);
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// A dependency or build-config bump changes what renders, so these invalidate every web result. They're read at the
// repo root and in packageDir (the same directory when it's '.'): a workspace keeps its lockfile and base tsconfig at
// the root. Each directory is listed once, never walked: as globs they would start at the root and walk the whole
// tree (`.next/`, build output) on every graph build.
// The build configs whose own imports shape the build (a Tailwind preset, a PostCSS plugin file, an Astro config's
// locales module): they go to the web adapter's dependencies() with the gallery files, and their closure is a web global.
const WEB_CONFIGS_WITH_IMPORTS = [
  'next.config.*', 'tailwind.config.*', 'postcss.config.*', 'vite.config.*', 'vitest.config.*', 'astro.config.*', 'svelte.config.*',
  'nuxt.config.*', 'vue.config.*',
];
// `.env*` is the build-time environment: only a hash of its content ever enters a digest, never the content.
const WEB_BUILD_NAMES = [
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', // lockfiles
  'package.json', // browserslist, and the postcss and babel keys
  ...WEB_CONFIGS_WITH_IMPORTS,
  'tsconfig*.json', 'babel.config.*', '.babelrc', '.babelrc.json', '.postcssrc*', '.browserslistrc', '.env*',
];
const webBuildDirs = (packageDir: string): string[] => [...new Set(['.', packageDir])];

/**
 * The platforms whose adapters resolve import closures (v1: web). On these, `unresolved` means the closure is missing
 * this run, so runCheck keeps `<p>:spec` out of `complete` and --update-baseline doesn't prune its spec-stage findings
 * (Plan 2 Task 10). Elsewhere `unresolved` is the platform's normal state and pruning proceeds. Plans 5 and 6 add
 * 'ios' and 'android' here when their adapters' dependencies() gain closures.
 */
export const CLOSURE_PLATFORMS: readonly Platform[] = ['web'];

// Files that match `globs` and no `exclude` touch `platforms`.
interface GlobRule {
  globs: string[];
  exclude: string[];
  platforms: Platform[];
  key?: string; // the config key that holds the globs, for the message of a gap of their walk
}

// The global-input rules for one config: the globs that find the global files, and the platforms any path touches.
// Classification is by path and glob, so a deleted file classifies like an existing one. (Gallery closures are
// global inputs too; they come from the adapter, so they classify by list membership, in affectedComponents.)
function globalRules(config: Config, paths: RepoPaths) {
  const platforms = builtPlatforms(config);
  const layout = homeLayout(config);
  const consumer = config.role === 'consumer';
  const fixed = [path.posix.join(layout.registryRoot, REGISTRY_PATH), CONFIG_PATH];
  const every: GlobRule = {
    globs: [`${layout.tokens}/**`, `${layout.foundations}/**`, ...(consumer ? [`${HOME_DIR}/**`] : [])],
    // in a consumer, the synced specs follow the spec rule, not the global one
    exclude: consumer ? [`${layout.specs}/components/**`, `${layout.specs}/patterns/**`] : [],
    platforms,
  };
  // .izzy-ds/cache/ is never an input: the cache can't invalidate itself. The excludes are pruned `<literal>/**`
  // directories, so the walk never enters the SwiftPM and Gradle build output under the kit dirs.
  const kitBuildOutput: Partial<Record<Platform, string[]>> = {
    ios: ['.izzy-ds/ios/tools/.build/**', '.izzy-ds/ios/IzzyDSTestKit/.build/**'],
    android: ['.izzy-ds/android/build/**', '.izzy-ds/android/.gradle/**'],
  };
  const kit: GlobRule[] = platforms.map((p) => ({ globs: [`.izzy-ds/${p}/**`], exclude: kitBuildOutput[p] ?? [], platforms: [p] }));
  const web = platforms.includes('web');
  const walked: GlobRule[] = [
    ...platforms.map((p) => ({ globs: config.platforms[p]!.translations, exclude: [], platforms: [p], key: `platforms.${p}.translations` })),
    // fonts and images reached through url(), next/font/local and Storybook staticDirs
    ...(web ? [{ globs: [path.posix.join(config.packageDir, 'public/**')], exclude: [], platforms: ['web' as const] }] : []),
  ];
  // classified by glob like every rule, but found elsewhere: shared gallery files by each platform's gallery walk, and
  // the web build files by listing (webBuildDirs), never by a walk
  const sharedGalleries: GlobRule[] = platforms.map((p) => ({ globs: galleryGlobs(config.platforms[p]!.galleries, null), exclude: [], platforms: [p] }));
  const webBuild: GlobRule[] = web
    ? [{ globs: webBuildDirs(config.packageDir).flatMap((dir) => WEB_BUILD_NAMES.map((n) => path.posix.join(dir, n))), exclude: [], platforms: ['web'] }]
    : [];
  const rules = [every, ...kit, ...walked, ...sharedGalleries, ...webBuild];
  const touch = (file: string): Platform[] => {
    if (fixed.includes(file)) return platforms;
    const hit = new Set<Platform>();
    for (const r of rules) if (paths.matches(file, r.globs) && !paths.leavesOut(file, r.exclude)) for (const p of r.platforms) hit.add(p);
    if (paths.matches(file, config.globalStyles)) {
      const bySource = platforms.filter((p) => paths.matches(file, config.platforms[p]!.source));
      for (const p of bySource.length > 0 ? bySource : platforms) hit.add(p);
    }
    return platforms.filter((p) => hit.has(p));
  };
  // The rules a gap of a walk belongs to, as `touch` reads a file: an unread folder may hold a file of any rule that
  // reaches below it (issue #121).
  const gapRules = (gap: RepoGap): { platforms: Platform[]; key?: string }[] => {
    const dir = gap.path === '.' ? '' : gap.path;
    const hit = ({ globs, exclude }: { globs: string[]; exclude: string[] }) =>
      gap.kind === 'file' ? paths.matches(gap.path, globs) && !paths.leavesOut(gap.path, exclude) : paths.reaches(dir, globs, exclude);
    // a global stylesheet touches the platforms whose source it is, or every one, as in `touch`. One an unread folder may
    // hold is known to be some platform's source only where that source repeats the glob word for word: it then touches the
    // platforms whose source could be there, and any other glob counts for every one
    const sourceOf = (p: Platform) => config.platforms[p]!.source;
    const styles = config.globalStyles.map((glob) => {
      const owned = gap.kind === 'file' || platforms.some((p) => sourceOf(p).includes(glob));
      const bySource = owned ? platforms.filter((p) => hit({ globs: sourceOf(p), exclude: [] })) : [];
      return { globs: [glob], exclude: [], platforms: bySource.length > 0 ? bySource : platforms, key: 'globalStyles' };
    });
    return [...rules, ...styles].filter(hit);
  };
  // Three walks and the web build listings find the candidates; `touch` decides. The shared gallery files come only from
  // each platform's gallery walk, so they're walked once.
  const listings = web ? webBuildDirs(config.packageDir) : [];
  const walks = [
    { globs: every.globs, exclude: every.exclude },
    { globs: kit.flatMap((r) => r.globs), exclude: kit.flatMap((r) => r.exclude) },
    { globs: [...config.globalStyles, ...walked.flatMap((r) => r.globs)], exclude: [] },
  ];
  return { fixed, walks, listings, touch, gapRules };
}

// The adapter's answer, kept only when every requested file it answers for maps to an array of repo paths. Anything
// else (a Map, a Set, a string, null, an absolute or `./` or `\` path) is an adapter bug or a closure reaching outside
// the repo: no closure to trust, so the platform is unresolved like null, its entries are never read, and its cache
// is never used. Treating it as "no imports" would let a cached result outlive a change the closure should have listed.
function usableClosure(deps: unknown, files: string[]): Record<string, string[]> | null {
  if (typeof deps !== 'object' || deps === null) return null;
  const proto: unknown = Object.getPrototypeOf(deps);
  if (proto !== Object.prototype && proto !== null) return null;
  const out: Record<string, string[]> = {};
  for (const f of files) {
    if (!Object.hasOwn(deps, f)) continue; // no key: no imports (the adapter contract)
    const v: unknown = (deps as Record<string, unknown>)[f];
    if (!Array.isArray(v) || !v.every(isRepoPath)) return null;
    out[f] = v as string[];
  }
  return out;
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
  const run = {}; // what the file system says of a name is asked once for the whole graph
  const paths = repoPaths(root, run);
  const rules = globalRules(config, paths);
  const byName = new Map<string, Spec>();
  for (const s of specs) if (!byName.has(s.name)) byName.set(s.name, s);
  const list = [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const listedOn = (s: Spec) => platforms.filter((p) => s.platforms.includes(p));
  const implOf = (s: Spec, p: Platform): string | undefined => {
    const impl = s.implementations[p];
    return impl !== undefined && isRepoPath(impl) ? impl : undefined;
  };

  // One dependencies() call per ready, on-host platform, for its implementation and gallery files; every other built
  // platform is unresolved.
  const onHost = new Map(prepared.filter((pa) => pa.onHost).map((pa) => [pa.platform, pa]));
  const closureOf = async (p: Platform, files: string[]): Promise<{ deps: Record<string, string[]> | null; unknown: string[]; gaps?: RepoGap[]; error?: CheckUnitResult }> => {
    const pa = onHost.get(p);
    if (!pa) return { deps: null, unknown: [] };
    const unknown: string[] = [];
    const gaps: RepoGap[] = [];
    try {
      const deps = usableClosure(await pa.adapter.dependencies(pa.ctx, files, (file) => unknown.push(file), (gap) => gaps.push(gap)), files);
      return { deps, unknown: sortedUnique(unknown.filter(isRepoPath)), gaps };
    } catch (err) {
      // the files it named before the failure are kept beside it (PR #56 review round 2, Y10)
      return { deps: null, unknown: sortedUnique(unknown.filter(isRepoPath)), gaps, error: { unit: `${p}:dependencies`, scope: p, stage: 'spec', outcome: 'error', findings: [], detail: messageOf(err) } };
    }
  };

  // the web build files, listed once each in the root and packageDir
  const listedP = Promise.all(rules.listings.map((dir) => filesInDir(root, dir, WEB_BUILD_NAMES))).then((xs) => xs.flat());

  // What the walks could not look at, by platform and path, with the config keys that reached it. Its files are inputs
  // nobody read, so no digest covers the platform: it is unresolved, and nothing stored is reused (issue #121).
  interface Unread { gap: RepoGap; keys: Set<string> }
  const unread = new Map<Platform, Map<string, Unread>>();
  const addGap = (p: Platform, gap: RepoGap, key?: string) => {
    const of = unread.get(p) ?? new Map<string, Unread>();
    unread.set(p, of);
    const at = of.get(gap.path) ?? { gap, keys: new Set<string>() };
    of.set(gap.path, at);
    if (key !== undefined) at.keys.add(key);
  };
  const walked = async (p: Platform, key: string, globs: string[], exclude: string[] = []): Promise<string[]> => {
    const { files, gaps } = await walkRepo(root, globs, exclude, { run });
    for (const gap of gaps) addGap(p, gap, key);
    return files;
  };
  const walkedGlobals = async (globs: string[], exclude: string[]): Promise<string[]> => {
    const { files, gaps } = await walkRepo(root, globs, exclude, { run });
    for (const gap of gaps) for (const r of rules.gapRules(gap)) for (const p of r.platforms) addGap(p, gap, r.key);
    return files;
  };

  const perPlatform = async (p: Platform) => {
    const pc = config.platforms[p]!;
    const on = list.filter((s) => listedOn(s).includes(p));
    const sharedGlobs = galleryGlobs(pc.galleries, null);
    const componentGlobs = galleryGlobs(pc.galleries, '*');
    // every gallery file in one walk, with the placeholder as '*'; each component then filters them
    const [source, found, listed] = await Promise.all([
      walked(p, `platforms.${p}.source`, pc.source, pc.generated),
      walked(p, `platforms.${p}.galleries`, [...componentGlobs, ...sharedGlobs]),
      p === 'web' ? listedP : Promise.resolve<string[]>([]),
    ]);
    const shared = found.filter((f) => paths.matches(f, sharedGlobs));
    const candidates = found.filter((f) => paths.matches(f, componentGlobs));
    const galleriesOf = new Map(on.map((s) => [s.name, candidates.filter((f) => paths.matches(f, galleryGlobs(pc.galleries, s.name)))]));
    const owned = new Set([...galleriesOf.values()].flat());
    const specless = candidates.filter((f) => !owned.has(f));
    const configs = listed.filter((f) => matchesAny(path.posix.basename(f), WEB_CONFIGS_WITH_IMPORTS));
    // the source files and spec-less gallery files too: their closure (a page's data file) is an input of the
    // platform-wide work
    const requested = sortedUnique([...on.flatMap((s) => implOf(s, p) ?? []), ...candidates, ...shared, ...configs, ...source]);
    // the shared gallery files and the build configs render every component on p: their closure is global
    return { p, source, shared, specless, galleriesOf, platformWide: [...shared, ...configs], closure: await closureOf(p, requested) };
  };

  const [globalFiles, listed, platformData] = await Promise.all([
    Promise.all(rules.walks.map((w) => walkedGlobals(w.globs, w.exclude))),
    listedP,
    Promise.all(platforms.map(perPlatform)),
  ]);

  const sourceFiles: Partial<Record<Platform, string[]>> = {};
  const sourceClosures: Partial<Record<Platform, Record<string, string[]>>> = {};
  const speclessGalleries: Partial<Record<Platform, Record<string, string[]>>> = {};
  const unresolved: Platform[] = [];
  const unresolvedFiles: Partial<Record<Platform, string[]>> = {};
  const errors: CheckUnitResult[] = [];
  const closureless: Platform[] = [];
  const graphGaps: GraphGap[] = [];
  const closures = new Map<Platform, Record<string, string[]>>();
  const galleryFiles = new Map<Platform, Map<string, string[]>>();
  const globalTouch = new Map<string, Set<Platform>>();
  const touchGlobal = (file: string, ps: Iterable<Platform>) => {
    const at = globalTouch.get(file) ?? new Set<Platform>();
    for (const p of ps) at.add(p);
    globalTouch.set(file, at);
  };
  for (const file of sortedUnique([...rules.fixed, ...globalFiles.flat(), ...listed, ...platformData.flatMap((x) => x.shared)])) {
    touchGlobal(file, rules.touch(file));
  }
  for (const { p, source, specless, platformWide, galleriesOf, closure } of platformData) {
    sourceFiles[p] = source;
    galleryFiles.set(p, galleriesOf);
    if (closure.error) errors.push(closure.error);
    for (const gap of closure.gaps ?? []) addGap(p, gap);
    const gaps = [...(unread.get(p)?.values() ?? [])].sort((a, b) => (a.gap.path < b.gap.path ? -1 : 1));
    // on every platform, prepared here or not: an attestation covers them all (runCheck leaves out what it wasn't asked)
    const pc = config.platforms[p]!;
    for (const { gap, keys } of gaps) {
      // the coverage walk of the spec stage meets it too: runCheck says it once, here, so with that key too
      const covers = gap.kind === 'file' ? paths.matches(gap.path, pc.components) && !paths.leavesOut(gap.path, componentExcludes(pc)) : paths.reaches(gap.path === '.' ? '' : gap.path, pc.components, componentExcludes(pc));
      if (covers) keys.add(`platforms.${p}.components`);
      const [unit] = gapUnits([gap], { prefix: `${p}:dependencies`, scope: p, stage: 'spec', ...(keys.size > 0 ? { globs: [...keys].sort().join(' and ') } : {}) });
      graphGaps.push({ platform: p, gap, unit: unit! });
    }
    if (gaps.length > 0 || closure.deps === null) unresolved.push(p);
    // fromEntries defines own properties, so a path such as `__proto__` is a key like any other
    speclessGalleries[p] = Object.fromEntries(specless.map((f) => [f, sortedUnique((closure.deps && own(closure.deps, f)) ?? [])]));
    if (closure.deps === null) {
      closureless.push(p);
      if (closure.unknown.length > 0) unresolvedFiles[p] = closure.unknown;
      continue;
    }
    const deps = closure.deps;
    closures.set(p, deps);
    for (const f of platformWide) for (const dep of own(deps, f) ?? []) touchGlobal(dep, [p]);
    sourceClosures[p] = Object.fromEntries(source.flatMap((f) => (own(deps, f)?.length ? [[f, sortedUnique(own(deps, f)!)]] : [])));
  }
  const globals: GlobalInput[] = [];
  for (const file of sortedUnique(globalTouch.keys())) {
    const touched = platforms.filter((p) => globalTouch.get(file)!.has(p));
    if (touched.length > 0) globals.push({ file, platforms: touched });
  }

  const components: Record<string, GraphComponent> = {};
  for (const s of list) {
    const inputs: Partial<Record<Platform, ComponentInputs>> = {};
    for (const p of listedOn(s)) {
      const impl = implOf(s, p);
      const deps = closures.get(p) ?? {};
      const closureOfFiles = (files: string[]) => files.flatMap((f) => own(deps, f) ?? []);
      const galleries = galleryFiles.get(p)!.get(s.name)!;
      inputs[p] = {
        spec: s.file,
        ...(impl !== undefined ? { implementationFile: impl } : {}),
        implementation: impl === undefined ? [] : sortedUnique([impl, ...closureOfFiles([impl])]),
        galleries: sortedUnique([...galleries, ...closureOfFiles(galleries)]),
      };
    }
    components[s.name] = { name: s.name, platforms: listedOn(s), inputs, builtFrom: [...new Set(s.builtFrom)], usedBy: [] };
  }
  for (const parent of Object.values(components)) {
    for (const child of parent.builtFrom) own(components, child)?.usedBy.push(parent.name);
  }
  for (const c of Object.values(components)) c.usedBy = sortedUnique(c.usedBy);

  return { root, config, platforms, globals, sourceFiles, sourceClosures, speclessGalleries, unresolved, closureless, unresolvedFiles, components, errors, gaps: graphGaps };
}

const componentsOn = (g: DependencyGraph, p: Platform): string[] =>
  Object.values(g.components).filter((c) => c.platforms.includes(p)).map((c) => c.name);

/**
 * The built platforms on which some of `files` is a global input (one that affects every component there), in order: by
 * glob, so a deleted path classifies too, and by list membership for the globals the adapter found (a shared gallery
 * file's closure).
 */
export function globalInputPlatforms(g: DependencyGraph, files: string[]): Platform[] {
  const paths = repoPaths(g.root, g);
  const { touch } = globalRules(g.config, paths);
  const listed = new Map(g.globals.map((x) => [x.file, x.platforms]));
  const hit = new Set([...files.flatMap(touch), ...paths.named([...listed.keys()], files).flatMap((f) => listed.get(f)!)]);
  return g.platforms.filter((p) => hit.has(p));
}

/**
 * The components each changed path affects, per platform, each list sorted. Classification is by glob and by list
 * membership, so a deleted path classifies too. Affected components then pull in their `usedBy` ancestors that list
 * the same platform (walking through every spec that lists the component in built-from, transitively).
 */
export function affectedComponents(g: DependencyGraph, changed: string[]): Partial<Record<Platform, string[]>> {
  const paths = repoPaths(g.root, g);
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

  for (const p of globalInputPlatforms(g, changed)) all(p);
  for (const f of paths.named([...listed.keys()], changed)) for (const [p, name] of listed.get(f)!) add(p, name);
  for (const f of changed) {
    for (const { p, globs } of galleries) {
      if (!paths.matches(f, galleryGlobs(globs, '*'))) continue;
      for (const name of componentsOn(g, p)) if (paths.matches(f, galleryGlobs(globs, name))) add(p, name);
    }
    for (const p of g.unresolved) if (paths.matches(f, g.config.platforms[p]!.source)) all(p);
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
  // The rendering host: renders differ by OS and architecture (fonts, rasterising), so the rendered cache gives it.
  // Left out, it changes nothing: canonicalJson drops an undefined value, so the digest is the one without the field.
  host?: { platform: string; arch: string };
}

async function digestOver(files: string[], d: Digester, x: DigestExtras): Promise<string> {
  const inputs = await Promise.all(files.map(async (f) => [f, await d(f)]));
  return sha256(canonicalJson({ v: 1, inputs, tier: x.tier, tools: x.tools, compat: x.compat, host: x.host }));
}

// An unresolved platform's inputs are unknown (no import closure), so no digest can cover them: refused, never cached.
function assertDigestible(g: DependencyGraph, platform: Platform): void {
  if (!g.platforms.includes(platform)) throw new Error(`${platform} is not built here`);
  if (g.unresolved.includes(platform)) throw new Error(`${platform} is unresolved: its import closures are unknown, so no digest covers its inputs`);
}

/**
 * The digest of every input reachable from `component` on `platform`, with the tier, tool versions and compat digest.
 * Rejects for a platform that is unresolved or not built here.
 */
export async function componentDigest(g: DependencyGraph, d: Digester, platform: Platform, component: string, x: DigestExtras): Promise<string> {
  assertDigestible(g, platform);
  return digestOver(reachableInputs(g, platform, component), d, x);
}

/**
 * The digest of every global touching `platform`, its source files and their import closure, its spec-less gallery
 * files and their import closure, and every component's inputs on it: every gallery file, with or without a spec.
 * Rejects as componentDigest does.
 */
export async function platformDigest(g: DependencyGraph, d: Digester, platform: Platform, x: DigestExtras): Promise<string> {
  assertDigestible(g, platform);
  const screens = Object.entries(g.speclessGalleries[platform] ?? {});
  const files = [
    ...globalsOn(g, platform), ...(g.sourceFiles[platform] ?? []), ...Object.values(g.sourceClosures[platform] ?? {}).flat(),
    ...screens.flatMap(([f, deps]) => [f, ...deps]),
  ];
  for (const c of Object.values(g.components)) files.push(...filesOf(c.inputs[platform]));
  return digestOver(sortedUnique(files), d, x);
}
