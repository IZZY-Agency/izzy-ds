// `izzy-ds init --scaffold` (and Task 13's `adopt` setup): the project setup plan, spec §9.1 step 4 and §9.2 (Plan 3
// Task 12). It plans, in order: the config (with a consumer's home pin), the token source (or a consumer's mirror),
// the spec templates and foundations, the adapters' install steps, the core workflow, the owners file, the izzy-ds hook
// configs, the product-facts block, a consumer's CODEOWNERS block and a home's first build. Nothing is written here.
import path from 'node:path';
import { GitError, ignoredBy } from '../check/git.js';
import { BuildError } from '../build/build-error.js';
import { generators } from '../build/generators.js';
import { withHint } from '../check/hints.js';
import { assertPlainPath, generateAll, isPackageFile, kitEvidence, loadOnDiskRegistry, madeByKit, notMadeByKit, registryAsWritten, runsFor } from '../build/run-build.js';
import { gapRemedy } from '../check/gaps.js';
import { gapProblem, walkRepo } from '../core/glob.js';
import { OUTPUT_DIR, homeLayout } from '../core/layout.js';
import { byCodePoint } from '../core/order.js';
import { REGISTRY_PATH, type Registry } from '../core/registry.js';
import { namesPackageDir, packageDirStep, packageDirWayOut } from './config-edit.js';
import type { GeneratedFile } from '../core/seams.js';
import { designMdMirror } from '../tokens/design-md/mirror.js';
import type { Adapter } from '../core/adapter.js';
import { CONFIG_PATH, ConfigError, parseConfig, type Config, type HomePin, type PlatformConfig } from '../core/config.js';
import { packageRoot } from '../core/package-root.js';
import { readTextCapped, readTextSafe } from '../core/safe-fs.js';
import type { InstallGap, PlanStep, UncoveredUnit } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { RESOLVER_PATH } from '../tokens/resolver.js';
import { loadExpectedCases } from '../tokens/expected-output.js';
import { loadTokenSource } from '../tokens/resolve.js';
import { CONTRAST_NOTE, EXPECTED_PATH, contrastFile, expectedTestFile, pinnedNames, writeTokenSource } from './adopt/dtcg.js';
import { CONTRAST_PATH } from '../tokens/contrast.js';
import { PROPOSAL_PATH, parseProposal } from './adopt/proposal.js';
import { ciWorkflowStep } from './ci/workflow.js';
import { OWNERS_PATH, OwnersError, codeownersFileFor, codeownersGenerator, parseOwners, readOwners } from './codeowners.js';
import { ArtifactError, homeArtifactGenerator } from './home/artifact.js';
import { tokensGenerator } from '../tokens/generator.js';
import { proposePlatformConfig } from './defaults.js';
import { assertLooked, assertPackageDir, detectPlatforms, planGapNotes } from './detect.js';
import { assertRepoTop } from './repo-top.js';
import { foundationSteps } from './foundations.js';
import { fetchHomeArtifact, parseHomeSpec, type GitRunner } from './home/git.js';
import { optionArg, proposalRoute, setupRetry, setupWord, withConfigured } from './adopt/phases.js';
import { checkOptionFlags, optionPath, parseOptionFlags, withOption, type OptionFlag } from './option-flags.js';
import { namesOption, type RefusedOption } from '../core/option-refusal.js';
import { unscannablePlatforms } from './adopt/scan.js';
import { syncSteps } from './home/sync.js';
import { assertPlanBudget } from './home/plan-budget.js';
import { cliCommand } from './package.js';
import { BlockError, upsertBlock } from './plan/blocks.js';
import { finalizePlan } from './plan/finalize.js';
import { blockKey } from './plan/manifest.js';
import { PlatformPatchError, excusePlatformUnits, mergePlatformPatch } from './plan/platform-patch.js';
import { PlanError, type AgentId, type ApplyStep, type Conflict, type DraftHook, type Plan } from './plan/types.js';
import { HOOK_HOST_MAX, TOO_LARGE, izzyHookListing, updateHookStep } from './wire/hooks.js';
import { defaultAgents, packageInfo } from './wire/wire.js';
import { SCAFFOLD_REQUIRED } from './scaffold-flags.js';
import { PRODUCT_FACTS_MARKER, PRODUCT_PATH, productFactsBlock, productFactsStep } from './wire/product-facts.js';
import { isMissing, pathExists, readTextOptional } from './errno.js';
import { PREFIX_CHOICE, PREFIX_FLAG, PREFIX_PLACEHOLDER, PREFIX_RETRY_HINT, needsPrefix, prefixOnRecord } from './prefix.js';
import { DIST_ALIAS_WHY, PM_COMMANDS, isDistCaseAlias, onlyDeleteArg, onlyWriteArg, onlyWriteProblem } from './plan/run.js';

export interface SetupOptions {
  createdAt: string; // the planning run's time, a full UTC ISO 8601 string (the CLI's planningTime): plan.createdAt
  mode: 'init' | 'adopt';
  role: Config['role'];
  locales: string[];
  sourceLocale: string;
  a11y: 'AA' | 'AAA';
  prefix?: string;
  owners?: string[];
  home?: string;
  outputs?: Platform[];
  agents?: AgentId[];
  platforms?: Platform[];
  packageDir?: string; // written to config.packageDir; default '.'
  options?: string[]; // each --option as given, <platform>.<key>=<value> (issue #143): checked, then written to the config a first setup creates
}
export interface SetupDeps {
  adapters: readonly Adapter[];
  git?: GitRunner;
  pkgRoot?: string;
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
}

const SPEC_TEMPLATES = ['component.md', 'pattern.md'] as const;
const TEMPLATES_AT = '.izzy-ds/templates/specs';
const HOOK_AGENTS = ['claude-code', 'codex'] as const;
const BUILD: readonly string[] = ['izzy-ds', 'build'];

const exists = (root: string, rel: string) => pathExists(path.join(root, ...rel.split('/')));

// A hook host's text, read never past HOOK_HOST_MAX (PR #21 review): TOO_LARGE past it, null when absent.
async function hookHostText(root: string, rel: string): Promise<string | null | typeof TOO_LARGE> {
  try {
    const read = await readTextCapped(root, rel, HOOK_HOST_MAX);
    return read.tooLarge ? TOO_LARGE : read.text;
  } catch (e) {
    if (isMissing(e)) return null;
    throw e;
  }
}

/**
 * The contents each path would have after `steps`, replayed in order: a `create` gives its contents, an `integrate` its
 * `after`, a `managed-block` the upsert of its block into the map's text for the path (else the disk's, else ''); a
 * `BlockError` leaves the path out, for finalizePlan to report. `delete`, `run` and `set-platform-config` add nothing.
 * Only a managed block's host is read from disk. It fills Plan 0's InstallContext.plannedFiles.
 */
export async function plannedContents(root: string, steps: readonly ApplyStep[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const s of steps) {
    if (s.kind === 'create') map.set(s.path, s.contents);
    else if (s.kind === 'integrate') map.set(s.path, s.after);
    else if (s.kind === 'managed-block') {
      const current = map.has(s.path) ? map.get(s.path)! : ((await readTextOptional(root, s.path)) ?? '');
      try {
        map.set(s.path, upsertBlock(current, s.path, s.marker, s.block));
      } catch (e) {
        if (!(e instanceof BlockError)) throw e;
        map.delete(s.path);
      }
    }
  }
  return map;
}

// The prefix of a first config with no --prefix (example finding 3): an existing token source keeps the prefix its names
// were generated with, which only the token registry records; setup never derives another for it, since every
// generated name (a web custom property above all) would change under the team's aliases. Only a project with no
// tokens yet gets `<packageDir>/package.json`'s name without its scope, lowercased, with every non-alphanumeric removed.
export async function defaultPrefix(root: string, packageDir: string): Promise<string> {
  const recorded = await prefixOnRecord(root);
  if (recorded === 'unrecorded') {
    throw new PlanError(
      'invalid',
      withHint(
        `${RESOLVER_PATH} already holds a token source, and no prefix is recorded for it (${REGISTRY_PATH} names none), so init won't derive one: a new prefix renames every generated token name`,
        `pass ${PREFIX_FLAG}: ${PREFIX_CHOICE}`,
      ),
    );
  }
  if (recorded !== 'no-source') return recorded.prefix;
  const rel = packageDir === '.' ? 'package.json' : `${packageDir}/package.json`;
  let name: unknown;
  try {
    name = (JSON.parse((await readTextOptional(root, rel)) ?? 'null') as { name?: unknown } | null)?.name;
  } catch {
    name = undefined;
  }
  const prefix = typeof name === 'string' ? name.replace(/^@[^/]*\//, '').toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  if (!/^[a-z][a-z0-9]*$/.test(prefix)) {
    throw new PlanError('invalid', `can't derive a token prefix from the name in ${rel}; pass --prefix <a lowercase letter, then letters and digits>`);
  }
  return prefix;
}

const configText = (c: Config): string => JSON.stringify(c, null, 2) + '\n';

function parsedConfig(text: string): Config {
  try {
    return parseConfig(text);
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `the config init would write isn't valid: ${e.message}`);
    throw e;
  }
}

// tokens/tests/core.json and tokens/contrast.json for an existing token source, where they are absent.
async function existingSourceSteps(root: string, notes: string[]): Promise<ApplyStep[]> {
  const needTests = !(await exists(root, EXPECTED_PATH));
  const needContrast = !(await exists(root, CONTRAST_PATH));
  if (!needTests && !needContrast) return [];
  let source;
  try {
    source = await loadTokenSource(root);
  } catch (e) {
    throw new PlanError('invalid', `the token source in tokens/ doesn't load: ${(e as Error).message}`);
  }
  const first = source.set.permutations[0];
  const semanticColors = first === undefined ? [] : [...first.tokens.values()].filter((t) => t.tier === 'semantic' && t.type === 'color').map((t) => t.name).sort();
  const pinned = pinnedNames(semanticColors); // the roles writeTokenSource pins (Task 11), one rule for both
  const steps: ApplyStep[] = [];
  if (needTests) {
    // a name another tokens/tests file already pins for that brand and appearance is left out: pinned twice, the strict
    // check would fail right after init (compareExpected)
    let existing;
    try {
      existing = await loadExpectedCases(root);
    } catch (e) {
      throw new PlanError('invalid', `the token tests in tokens/tests/ don't load: ${(e as Error).message}`);
    }
    const key = (brand: string, appearance: string) => `${brand}\u0000${appearance}`;
    const taken = new Map<string, Set<string>>();
    for (const c of existing) {
      const k = key(c.brand, c.appearance);
      if (!taken.has(k)) taken.set(k, new Set());
      for (const n of Object.keys(c.tokens)) taken.get(k)!.add(n);
    }
    const cases = source.set.permutations
      .map(({ input, tokens }) => {
        const skip = taken.get(key(input.brand, input.appearance));
        return {
          brand: input.brand,
          appearance: input.appearance,
          tokens: Object.fromEntries(pinned.flatMap((n) => (tokens.has(n) && !skip?.has(n) ? [[n, tokens.get(n)!.value]] : []))),
        };
      })
      .filter((c) => Object.keys(c.tokens).length > 0);
    if (cases.length > 0) {
      const file = expectedTestFile(cases);
      steps.push({ kind: 'create', path: file.path, contents: String(file.contents), owner: 'project' });
    }
  }
  if (needContrast) {
    const file = contrastFile(semanticColors);
    if (file === null) notes.push(CONTRAST_NOTE);
    else steps.push({ kind: 'create', path: file.path, contents: String(file.contents), owner: 'project' });
  }
  return steps;
}

async function tokenSourceSteps(root: string, config: Config, cli: string, notes: string[], opts: SetupOptions, adapters: readonly Adapter[]): Promise<ApplyStep[]> {
  if (await exists(root, RESOLVER_PATH)) return existingSourceSteps(root, notes);
  const text = await readTextOptional(root, PROPOSAL_PATH);
  if (text === null) {
    throw new PlanError(
      'invalid',
      opts.mode === 'adopt' // review D07: a route that works today, then the run again with every flag it was given
        ? `no token source: keep an existing tokens/ source (${RESOLVER_PATH}), or ${proposalRoute(cli, await unscannablePlatforms(root, adapters))}; then run ${setupRetry(cli, 'adopt', opts)}`
        : `no token source: keep an existing tokens/ source (${RESOLVER_PATH}), or write ${PROPOSAL_PATH}, run ${cli} init --page for the developer to approve it, then run ${setupRetry(cli, 'init', opts)}`,
    );
  }
  const written = writeTokenSource(parseProposal(text), { prefix: config.prefix });
  notes.push(...written.notes);
  return written.files.map((f): ApplyStep => ({ kind: 'create', path: f.path, contents: String(f.contents), owner: 'project' }));
}

/**
 * What the home's first `izzy-ds build` writes, named in its run step so the plan's diff shows it (Task 12 fix round 1:
 * build outputs are generated, not journaled; Task 16 detaches them). The paths come from the generators themselves,
 * run in memory on the planned config, and the orphans the build deletes are named after them. CODEOWNERS is checked as
 * the build checks it (a refusal is a conflict) with the owners the build will read: the ones this plan writes to
 * OWNERS_PATH, else the ones already there (PR #21 re-check R4-6), whether or not the token source exists yet. Every
 * destination the description names, and every file it deletes, passes the build's own plain-path check here (R3-8: a
 * symlinked CODEOWNERS refused by the build only after apply had begun). When the token source is only planned (an
 * approved proposal), the generators can't run yet: the description names them and every output the registry lists
 * that the build could delete, so no deletion the build makes is one the plan didn't name (R4-5). An output folder git
 * ignores is a conflict (ignoredFolder): the build would write outputs no commit can carry to CI's freshness check.
 */
// `deletes` gets every file the build may delete, the set its run step names (`--only-delete=`, cross item c/1): left
// empty where it can't be known (the plan then has a conflict, or the build may delete nothing)
// `writesOut` gets every destination outside tokens-dist/ the description names, the set its run step names (`--only-write=`,
// Codex re-check 4 T3-6, T4-2): the build refuses any other before its first write
async function buildDescription(
  root: string,
  config: Config,
  buildOwners: readonly string[],
  conflicts: Conflict[],
  deletesOut: string[],
  writesOut: string[],
): Promise<string> {
  const named = `Build; it writes the files of the ${generators.filter((g) => runsFor(g, config.role)).map((g) => g.name).join(', ')} generators`;
  const ignoredAlready = await ignoredFolder(root, conflicts);
  const refused = (e: BuildError | ArtifactError, at: string) => conflicts.push({ path: e.path ?? at, reason: `${e.message} (the setup plan's build step would fail)` });
  // each destination and each deletion as runBuild checks it before its first write (assertPlainPath); false once one is refused
  const plain = async (rels: readonly string[], action: 'write' | 'remove'): Promise<boolean> => {
    for (const rel of rels) {
      try {
        await assertPlainPath(root, rel, action);
      } catch (e) {
        if (!(e instanceof BuildError)) throw e;
        refused(e, rel);
        return false;
      }
    }
    return true;
  };
  // before the first reader of the specs, the CODEOWNERS preview below (issue #121)
  try {
    await homeArtifactGenerator.preflight?.(root, config);
  } catch (e) {
    if (!(e instanceof ArtifactError)) throw e;
    refused(e, e.path);
    return named;
  }
  // The owners turn the CODEOWNERS generator on, so it runs here with them and every check it makes, token source or
  // not (PR #21 review: a block the build refuses was found only by apply, which rolled back).
  let owned: string[] = [];
  try {
    owned = (await codeownersFileFor(root, config, buildOwners)).map((f) => f.path);
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    refused(e, OWNERS_PATH);
  }
  if (!(await plain(owned, 'write'))) owned = [];
  let paths: string[];
  let deletes: string[];
  let replaced: GeneratedFile[];
  let registry: Registry | null;
  try {
    // what runBuild writes and removes, by the same step (PR #21 review: the orphans it deletes were not named)
    registry = await loadOnDiskRegistry(root);
    const asWritten = await registryAsWritten(root, config, await generateAll(root, config), registry);
    replaced = asWritten.files;
    paths = asWritten.files.map((f) => f.path);
    deletes = asWritten.orphans.deletable;
  } catch (e) {
    if (!(await exists(root, RESOLVER_PATH))) return plannedSourceDescription(root, config, named, conflicts, plain, deletesOut, writesOut, owned);
    // the token source is on disk, so the build fails for a real reason, which planning reports before apply (PR #21
    // review): a BuildError is a conflict on its path, anything else a refusal of the plan
    if (e instanceof BuildError) {
      refused(e, RESOLVER_PATH);
      return named;
    }
    // issue #39: outputs git ignores, and nothing else the build refuses, are the conflict on their folder, not a refusal
    // of the plan. An ignored input (a token file, a spec) is no output of the build: the refusal below names it.
    const ignored = e instanceof ArtifactError ? e.ignored : undefined;
    if (ignored?.every((p) => p.startsWith(`${OUTPUT_DIR}/`)) && (ignoredAlready || (await ignoredFolder(root, conflicts, ignored)))) return named;
    throw new PlanError('invalid', `the first build would fail: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const p of owned) if (!paths.includes(p)) paths.push(p);
  // issue #39: the outputs the build is planned to write, each as git sees it (the folder's own rule is named above)
  if (!ignoredAlready) await ignoredFolder(root, conflicts, paths);
  if (!(await plain(paths, 'write')) || !(await plain(deletes, 'remove'))) return named;
  // S3-4/S4-2: the build replaces no file in tokens-dist/ it can't tell it made (runBuild asks the same before its first write)
  if (!(await madeByKitAll(root, replaced.map((f) => ({ rel: f.path, contents: f.contents })), registry, conflicts))) return named;
  if (!nameableWrites(paths.filter((p) => !p.startsWith(`${OUTPUT_DIR}/`)), conflicts, writesOut)) return named;
  deletesOut.push(...deletes);
  return ['Build', `it writes ${paths.join(', ')}`, ...(deletes.length === 0 ? [] : [`it deletes ${deletes.join(', ')}`])].join('; ');
}

// The output folder (OUTPUT_DIR, at the root of a home) as git sees it at planning time: when git ignores the folder, or
// the registry the build always writes in it (a rule like `*-dist`, `tokens-dist/*.json`), the outputs can't be
// committed, and the freshness check in CI fails without them: a conflict naming the rule and the way out. Outside a git
// work tree nothing is ignored; when git can't say (ignoredBy's GitError), that is the conflict, never a silent pass.
// Issue #39 (item 1): git answers for untracked paths only, and a rule may ignore only part of the folder
// (`tokens-dist/css/`), so `outputs`, the files the build is planned to write, are asked too: one that is ignored and not
// yet tracked would never be committed. True when it added a conflict.
export async function ignoredFolder(root: string, conflicts: Conflict[], outputs: readonly string[] = []): Promise<boolean> {
  const probes = [`${OUTPUT_DIR}/`, REGISTRY_PATH];
  for (const p of [...outputs].sort(byCodePoint)) if (p.startsWith(`${OUTPUT_DIR}/`) && !probes.includes(p)) probes.push(p);
  let ignored: Awaited<ReturnType<typeof ignoredBy>>;
  try {
    ignored = await ignoredBy(root, probes);
  } catch (e) {
    if (!(e instanceof GitError)) throw e;
    conflicts.push({ path: OUTPUT_DIR, reason: `git can't say whether it ignores ${OUTPUT_DIR}/ (${e.message}); fix that, then plan the setup again` });
    return true;
  }
  const hit = probes.find((p) => ignored?.get(p) !== undefined);
  if (hit === undefined) return false;
  const r = ignored!.get(hit)!;
  const what = hit === REGISTRY_PATH ? `${OUTPUT_DIR}/` : hit;
  conflicts.push({
    path: OUTPUT_DIR,
    reason: `git ignores ${what} (${r.source}:${r.line}: ${r.pattern}), so the outputs the setup plan's build writes there can't be committed and CI's freshness check fails without them; change that rule so git no longer ignores ${what}, then plan the setup again`,
  });
  return true;
}

// A destination outside tokens-dist/ the build step's `--only-write=` can't carry (the run allowlist's characters, no ',') is a
// conflict naming it: planning never emits a step the allowlist refuses. True, with `writesOut` filled, when all fit.
const ONE_ARG_PATH = /^[A-Za-z0-9@._/:=+-]+$/;
// Codex pass 5 U4-2, review 1 H01: tokens-dist spelled another way (isDistCaseAlias) is tokens-dist/ on some checkout, a conflict too.
function nameableWrites(rels: readonly string[], conflicts: Conflict[], writesOut: string[]): boolean {
  // issue #26 (U3-8): the allowlist's own rule for each path (onlyWriteProblem), besides its character set, so a path it
  // refuses (one starting with '-', read as a flag elsewhere) is a conflict here, never a step finalizePlan refuses
  const bad = rels.filter((rel) => !ONE_ARG_PATH.test(rel) || isDistCaseAlias(rel) || onlyWriteProblem(rel) !== null);
  for (const rel of bad) {
    conflicts.push({
      path: rel,
      reason: isDistCaseAlias(rel)
        ? `${JSON.stringify(rel)} has as its first folder ${DIST_ALIAS_WHY}, which a case-insensitive or Windows checkout takes for ${OUTPUT_DIR}/, so the setup plan's build can't name it as a destination outside ${OUTPUT_DIR}/; spell that folder ${OUTPUT_DIR}, or move the destination out of it`
        : `${JSON.stringify(rel)} can't be named in the setup plan's build step (only the characters [A-Za-z0-9@._/:=+-] fit one, and never a leading '-'); a destination the build writes outside ${OUTPUT_DIR}/ must use only these characters and must not start with '-'`,
    });
  }
  if (bad.length > 0) return false;
  writesOut.push(...rels);
  return true;
}

// Whether each file is one the build may replace (madeByKit); a conflict on each one it may not, naming its way out.
async function madeByKitAll(
  root: string,
  files: readonly { rel: string; contents?: string | Uint8Array }[],
  registry: Registry | null,
  conflicts: Conflict[],
): Promise<boolean> {
  let all = true;
  const evidence = await kitEvidence(root, registry); // once for every file (re-check 4 T1-11, T3-13, T4-8)
  for (const f of files) {
    if (await madeByKit(root, f.rel, evidence, f.contents)) continue;
    conflicts.push({ path: f.rel, reason: `${notMadeByKit(f.rel).message} (the setup plan's build step would refuse it)` });
    all = false;
  }
  return all;
}

// The generators whose outputs need the token source: the tokens generator and the home artifact that hashes them. Both
// write only in tokens-dist/ (platform outputs, the registry, aliases.css, tokens-dist/artifact.json), apart from the tokens
// generator's DESIGN.md, its sidecar and their mirrors (homeLayout, designMdMirror).
// codeowners runs apart, with the owners this plan writes (`owned`)
const NEEDS_SOURCE = new Set([tokensGenerator.name, homeArtifactGenerator.name, codeownersGenerator.name]);

// The description of a first build whose token source this plan only writes (R4-5): the generators that need the source
// can't run yet. Codex re-check 3 S3-4/S4-2, the invariant: every file the build may replace is named here or is one it
// can tell it made. Every destination outside tokens-dist/ is named: the other generators run on disk as they are, and the
// tokens generator's DESIGN.md, sidecar and mirrors are fixed by the config. In tokens-dist/, whose paths the new source decides,
// every file already there must be one the build can tell it made (madeByKit), as runBuild checks again before its first
// write. The files the build may delete are every output the registry on disk lists that it would delete with nothing
// generated, each checked as the build checks it; it deletes a subset of them: those the new source no longer generates.
async function plannedSourceDescription(
  root: string,
  config: Config,
  named: string,
  conflicts: Conflict[],
  plain: (rels: readonly string[], action: 'write' | 'remove') => Promise<boolean>,
  deletesOut: string[],
  writesOut: string[],
  owned: readonly string[],
): Promise<string> {
  let deletable: string[];
  let known: string[];
  let registry: Registry | null;
  try {
    registry = await loadOnDiskRegistry(root);
    deletable = (await registryAsWritten(root, config, [], registry)).orphans.deletable;
    known = (await generateAll(root, config, generators.filter((g) => !NEEDS_SOURCE.has(g.name)))).map((f) => f.path);
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    conflicts.push({ path: e.path ?? REGISTRY_PATH, reason: `${e.message} (the setup plan's build step would fail)` });
    return named;
  }
  const layout = homeLayout(config);
  const mirror = designMdMirror(config);
  for (const p of [layout.design, layout.sidecar, ...(mirror === null ? [] : [mirror.design, mirror.sidecar]), ...owned]) if (!known.includes(p)) known.push(p);
  if (!(await plain(known, 'write'))) return named;
  if (!nameableWrites(known.filter((p) => !p.startsWith(`${OUTPUT_DIR}/`)), conflicts, writesOut)) return named;
  // T4-10: the package's own files are never build destinations (generateAll refuses them), so they aren't asked about
  const { files: dist, gaps } = await walkRepo(root, [`${OUTPUT_DIR}/**`]);
  // a name no path can hold is no conflict: the build never writes one (issue #121)
  const unread = gaps.filter((g) => g.why === 'unreadable');
  for (const g of unread) {
    conflicts.push({ path: g.path, reason: withHint(`${gapProblem(g)}, so izzy-ds can't tell whether it made the files in it`, `${gapRemedy(g)}, then plan the setup again`) });
  }
  if (unread.length > 0) return named;
  const inDist = dist.filter((rel) => !isPackageFile(config, rel));
  if (!(await madeByKitAll(root, inDist.map((rel) => ({ rel })), registry, conflicts))) return named;
  const paths = `${named}; it writes ${known.join(', ')}, and the files in ${OUTPUT_DIR}/ the planned token source decides`;
  if (deletable.length === 0 || !(await plain(deletable, 'remove'))) return paths;
  deletesOut.push(...deletable);
  return `${paths}; it deletes each of ${deletable.join(', ')} that the new token source no longer generates`;
}

// The config already on disk, when it exists and parses: a re-run plans from it (Task 12 fix round 1). A config that
// doesn't parse is left to finalizePlan, which reports the create over it as a conflict.
async function configOnDisk(root: string): Promise<Config | null> {
  const text = await readTextOptional(root, CONFIG_PATH);
  if (text === null) return null;
  try {
    return parseConfig(text);
  } catch (e) {
    if (e instanceof ConfigError) return null;
    throw e;
  }
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

// A re-run's explicit options must agree with the config on disk: init never edits a config it didn't just create, so
// a different value is the config's to change, through `update`.
const REQUIRED_FLAGS = new Set(SCAFFOLD_REQUIRED.map((f) => f.flag));
function assertAgrees(onDisk: Config, opts: SetupOptions, cli: string): void {
  const differs: [flag: string, given: string, current: string][] = [];
  const check = (flag: string, given: string | undefined, current: string, same = given === current) => {
    if (given !== undefined && !same) differs.push([flag, given, current]);
  };
  check('--role', opts.role, onDisk.role);
  check('--locales', opts.locales.join(','), onDisk.locales.join(','));
  check('--source-locale', opts.sourceLocale, onDisk.sourceLocale);
  check('--a11y', opts.a11y, onDisk.a11yLevel);
  check('--package-dir', opts.packageDir, onDisk.packageDir);
  check('--prefix', opts.prefix, onDisk.prefix);
  const configured = Object.keys(onDisk.platforms);
  check('--platforms', opts.platforms?.join(','), configured.join(','), opts.platforms === undefined || sameSet(opts.platforms, configured));
  check('--outputs', opts.outputs?.join(','), onDisk.outputs.join(','), (opts.outputs ?? []).every((o) => onDisk.outputs.includes(o)));
  const home = onDisk.home === undefined ? '' : `${onDisk.home.url}#${onDisk.home.ref}`;
  check('--home', opts.home, home);
  if (differs.length === 0) return;
  const [flag, given, current] = differs[0]!;
  // the pin moves only through sync --ref; the other values have no command that changes them in this version
  // init --scaffold requires --role, --locales, --source-locale and --a11y, so dropping one fails at once (PR #21
  // review): for those the way out is the configured value
  const wayOut =
    flag === '--home'
      ? `keep the pin (to move it, run ${cli} sync --ref <tag>)`
      : flag === '--package-dir'
        ? packageDirWayOut(given)
        : flag === '--role' && current === 'consumer'
          ? consumerWayOut(opts, home)
          : REQUIRED_FLAGS.has(flag)
          ? `pass ${flag} ${setupWord(current)}${flag === '--role' && current !== 'consumer' && opts.home !== undefined ? ' and drop --home' : ''}`
          : `drop ${flag}`;
  throw new PlanError(
    'invalid',
    `${flag} ${JSON.stringify(given)} contradicts ${JSON.stringify(current)} in ${CONFIG_PATH}; ${opts.mode} plans from the config it finds, so ${wayOut}, then run ${setupRetry(cli, opts.mode, withConfigured(opts, flag, current, home === '' ? undefined : home))}`, // D07: the whole retry
  );
}

// Issue #143: a re-run's --option must agree with the config on disk, by assertAgrees' rule and wording: a key the config
// doesn't set, or sets to another value, is the config's to change (by hand: no command sets a platform option).
function assertOptionsAgree(onDisk: Config, flags: readonly OptionFlag[], given: ReadonlyMap<Platform, Record<string, unknown>>, opts: SetupOptions, cli: string): void {
  for (const f of flags) {
    const p = f.platform as Platform; // checkOptionFlags took only the platforms of this run
    const value = given.get(p)![f.key];
    const options = onDisk.platforms[p]?.options;
    const set = typeof options === 'object' && options !== null && Object.hasOwn(options, f.key);
    const current: unknown = set ? (options as Record<string, unknown>)[f.key] : undefined;
    if (set && current === value) continue;
    const against = set ? `${JSON.stringify(current)} in ${CONFIG_PATH}` : `${CONFIG_PATH}, which does not set ${optionPath(p, f.key)}`;
    const retry = setupRetry(cli, opts.mode, { ...opts, options: (opts.options ?? []).filter((t) => t !== f.text) });
    throw new PlanError('invalid', `--option ${f.platform}.${f.key} ${JSON.stringify(value)} contradicts ${against}; ${opts.mode} plans from the config it finds, so drop ${optionArg(f.text)}, then run ${retry}`);
  }
}

// The way back to a consumer's configured role (review codex-2 H13): its pin, never --import or --outputs.
function consumerWayOut(opts: SetupOptions, pin: string): string {
  const outputs = opts.outputs !== undefined ? ' and drop --outputs' : '';
  return opts.mode === 'adopt'
    ? `set it up as the consumer it is, with --home ${pin} in place of --import and --role${outputs}`
    : `pass --role consumer --home ${pin}${outputs}`;
}

// The config a first setup creates (a re-run plans from the one on disk and builds none): the chosen platforms' proposed
// config, the prefix from --prefix or package.json's name, and a consumer's pin.
async function draftConfigOf(
  root: string,
  opts: SetupOptions,
  at: { chosen: readonly Platform[]; level: 'strict' | 'observe'; packageDir: string; consumer: boolean; home: HomePin | undefined; options: ReadonlyMap<Platform, Record<string, unknown>> },
): Promise<Config> {
  const platforms: Partial<Record<Platform, PlatformConfig>> = {};
  for (const p of at.chosen) {
    const options = at.options.get(p); // --option (issue #143): the install reads them as if the developer had written them
    platforms[p] = { ...(await proposePlatformConfig(root, p, at.level, at.packageDir)), ...(options === undefined ? {} : { options }) };
  }
  return {
    version: 1,
    role: opts.role,
    prefix: opts.prefix ?? (await defaultPrefix(root, at.packageDir)),
    sourceLocale: opts.sourceLocale,
    locales: opts.locales,
    a11yLevel: opts.a11y,
    core: { level: at.level, gaps: [] },
    platforms,
    outputs: at.consumer ? [] : [...new Set([...at.chosen, ...(opts.outputs ?? [])])],
    outputOptions: {},
    packageDir: at.packageDir,
    globalStyles: [],
    ...(at.home ? { home: at.home } : {}),
    levelChanges: [],
  };
}

/**
 * The plan's note for a platform whose install can't run some unit, which a config this plan creates lists as a gap
 * (excusePlatformUnits): one function for `init` and `adopt` (issue #97 finding 4). A platform at strict, which refuses
 * gaps and would block the first check, is set up at the level it can meet (design §7.1): init's at baseline; adopt's
 * stays at observe, and `adopt --baseline` keeps the gap. The note names the command that sets the project up again and
 * the raise that removes the gap.
 */
function uncoveredNote(platform: Platform, uncovered: readonly UncoveredUnit[], opts: SetupOptions, cli: string): string {
  const { mode } = opts;
  // the setup command again with the real options, as given (review codex-1 F10)
  const retry = setupRetry(cli, mode, opts);
  const units = uncovered.map((u) => u.unit).join(', ');
  const notes = uncovered.map((u) => u.note).join(' ');
  const raise = `run ${cli} adopt --level ${platform}=strict --reason "<who>: <why>" to plan the raise; applying that plan removes the gap from platforms.${platform}.gaps and sets platforms.${platform}.level to "strict".`;
  if (mode === 'init') {
    return `${platform} is set up at level baseline, not strict, with a gap for ${units}. ${notes} Then run ${retry} again and apply its plan. Then run ${cli} check over the whole repository, and ${raise}`;
  }
  return (
    `${platform} is set up at level observe with a gap for ${units}, which ${cli} adopt --baseline --reason "<who>: <why>" keeps. ${notes} ` +
    `Then run ${retry} again and apply its plan. ` +
    `Once ${platform} is at level baseline, run ${cli} check over the whole repository, and ${raise}`
  );
}

/**
 * The refusal of a home or `both` setup without PRODUCT.md (design §9.1 step 3: impeccable's init writes it before the
 * scaffold). Example finding 7: true for an agent and for a person at a terminal alike, as /impeccable init is a skill
 * typed in the agent's chat, which the wire's apply installed, never a shell command. `retry` is the command the reader
 * ran, with its flags (setupRetry: `init --scaffold …` or `adopt --import …`; issue #97 finding 2).
 */
export const productMissing = (retry: string): string =>
  `${PRODUCT_PATH} is missing. impeccable writes it: type /impeccable init in your AI agent's chat (not in a terminal), ` +
  `answer its questions about the product, its platforms, locales and accessibility level, then run ${retry} again`;

/** The setup plan (see the header). */
export async function planSetup(root: string, opts: SetupOptions, deps: SetupDeps): Promise<Plan> {
  await assertRepoTop(root); // 0.1: the root at the git top, a package below it named by packageDir (ruling 1)
  const optionFlags = parseOptionFlags(opts.options ?? []); // issue #143: the form first, before any other refusal
  const pkgRoot = deps.pkgRoot ?? packageRoot();
  const consumer = opts.role === 'consumer';
  // D09: --home is refused for itself (parseHomeSpec never quotes a refused value) and for its role before any message quotes
  // it, so the retry below never echoes a URL's credentials nor recommends a combination setup refuses (review codex-1 F08)
  if (opts.home !== undefined) parseHomeSpec(opts.home);
  if (!consumer && opts.home !== undefined) throw new PlanError('invalid', `--home is for a consumer; a ${opts.role} repository has no home`);
  if (!consumer && !(await exists(root, PRODUCT_PATH))) {
    // issue #140: the retry names --prefix where the next refusal would ask for it
    const unrecorded = opts.prefix === undefined && (await needsPrefix(root));
    const retry = setupRetry(await cliCommand(root, opts.packageDir ?? '.', pkgRoot), opts.mode, unrecorded ? { ...opts, prefix: PREFIX_PLACEHOLDER } : opts);
    throw new PlanError('invalid', withHint(productMissing(retry), unrecorded ? PREFIX_RETRY_HINT : ''));
  }
  // a re-run plans from the config on disk: no config create, and its options must agree with that config
  let onDisk = await configOnDisk(root);
  // example finding 2: a config with no packageDir key holds the default, not a decision, so --package-dir plans the
  // edit that sets the key (a surgical edit of the config, journaled and shown in the diff like any other)
  const packageDirEdit = onDisk === null ? null : await packageDirStep(root, opts.packageDir);
  if (onDisk !== null && packageDirEdit !== null) onDisk = { ...onDisk, packageDir: opts.packageDir! };
  if (onDisk !== null) assertPackageDir(onDisk.packageDir, CONFIG_PATH); // detect's gate, before its first use
  if (onDisk !== null) assertAgrees(onDisk, opts, await cliCommand(root, onDisk.packageDir, pkgRoot));
  // the chosen platforms: the config's on a re-run, else --platforms, else the ones an adapter detects (none: a config
  // with no platform yet). Known here so that each --option is checked against them before anything is planned
  const detected = onDisk === null && opts.platforms === undefined ? await detectPlatforms(root, deps.adapters) : null;
  if (detected !== null) assertLooked(detected, 'or, to go on without looking there, name the platforms with --platforms');
  const chosen = onDisk !== null ? (Object.keys(onDisk.platforms) as Platform[]) : [...new Set(opts.platforms ?? detected!.platforms)];
  // the package folder and a consumer's --home before an option's meaning (review codex-1 #9; its form is checked first)
  const packageDir = onDisk?.packageDir ?? opts.packageDir ?? '.';
  const packageDirDefaulted = opts.packageDir === undefined && (onDisk === null || !(await namesPackageDir(root)));
  const { pm, lockfile, conflict: lockConflict } = await packageInfo(root, packageDir);
  const homeOption = opts.home ?? (onDisk?.home === undefined ? undefined : `${onDisk.home.url}#${onDisk.home.ref}`);
  if (consumer && homeOption === undefined) throw new PlanError('invalid', 'a consumer needs --home <url>#<ref>');
  const givenOptions = checkOptionFlags(optionFlags, chosen, deps.adapters);
  if (onDisk !== null) assertOptionsAgree(onDisk, optionFlags, givenOptions, opts, await cliCommand(root, onDisk.packageDir, pkgRoot));
  let owners: string[] | undefined;
  if (opts.owners !== undefined) {
    try {
      owners = parseOwners(opts.owners.join('\n'));
    } catch (e) {
      if (e instanceof OwnersError) throw new PlanError('invalid', `--owners: ${e.message}`);
      throw e;
    }
    // Codex re-check 3 S4-11. Invariant: `owners` is what this plan writes to OWNERS_PATH, or undefined (the file on disk
    // then decides, for the build preview and the consumer's block alike). An explicit list naming no owner writes
    // nothing, so it is refused rather than read as "no owners" by one step and as the file on disk by another.
    if (owners.length === 0) throw new PlanError('invalid', `--owners names no owner; give at least one (@user, @org/team or an email), or leave --owners out to keep ${OWNERS_PATH} as it is`);
  }
  const homeSpec = consumer ? parseHomeSpec(homeOption!) : null;
  const cli = await cliCommand(root, packageDir, pkgRoot);
  // a re-run mirrors the home the config pins, as sync does (PR #21 review): the pinned commit, and the pinned artifact;
  // moving the pin is sync --ref's
  const pinned = onDisk?.home;
  const movePin = `init plans from the pin in ${CONFIG_PATH}: to move it, run ${cli} sync --ref <tag>`;
  const fetched =
    homeSpec === null
      ? null
      : await fetchHomeArtifact(root, homeSpec, { ...(pinned === undefined ? {} : { expectCommit: pinned.commit }), ...(deps.git ? { git: deps.git } : {}) }).catch((e: unknown) => {
          if (pinned !== undefined && e instanceof PlanError && e.message.startsWith(`tag ${homeSpec.ref} moved: `)) throw new PlanError(e.code, withHint(e.message, movePin));
          throw e;
        });
  if (pinned !== undefined && fetched !== null && fetched.digest !== pinned.digest) {
    throw new PlanError('invalid', withHint(`the home ${pinned.url}#${pinned.ref} (commit ${fetched.commit}) publishes artifact ${fetched.digest}, not the pinned ${pinned.digest}; nothing was planned or written`, movePin));
  }

  // 1. the config, parsed at every step: a consumer's pin is in it from the start
  const level = opts.mode === 'init' ? 'strict' : 'observe';
  // Plan 5 Task 11 ruling: a platform only detected, whose install refuses, is never left out silently; while another
  // detected platform remains, its refusal says how to go on without it (review codex-1 R19: with none, the refusal alone)
  const detectedOnly = detected !== null;
  const refusalText = (p: Platform, message: string): string => {
    const others = chosen.filter((o) => o !== p);
    return detectedOnly && others.length > 0
      ? withHint(message, `${p} was set up because it was detected: to set up izzy-ds without it, run this again with --platforms ${others.join(',')}`)
      : message;
  };
  // a re-run builds no draft (PR #21 review): the config on disk wins, so neither its platforms are proposed again nor its
  // prefix derived again (a package.json with no usable name would refuse a prefix the config already holds)
  let config: Config;
  let configStep: { kind: 'create'; path: string; contents: string; owner: 'project' } | null = null;
  if (onDisk !== null) config = onDisk;
  else {
    const home: HomePin | undefined = fetched === null ? undefined : { url: homeSpec!.url, ref: homeSpec!.ref, commit: fetched.commit, digest: fetched.digest };
    configStep = { kind: 'create', path: CONFIG_PATH, contents: configText(await draftConfigOf(root, opts, { chosen, level, packageDir, consumer, home, options: givenOptions })), owner: 'project' };
    config = parsedConfig(configStep.contents);
  }
  const steps: ApplyStep[] = configStep === null ? (packageDirEdit === null ? [] : [packageDirEdit]) : [configStep];
  const notes: string[] = [];
  const conflicts: Conflict[] = [];
  const hooks: DraftHook[] = [];
  const kitBlocks: Record<string, string> = {};

  // 2. the token source, or a consumer's mirror and root copies (before the adapters, so they see them planned)
  let codeownersBlock: ApplyStep[] = [];
  if (fetched !== null) {
    // with no --owners, the owners file's, as sync plans them (PR #21 review)
    const sync = await syncSteps(root, fetched, config, owners ?? (await readOwners(root, 'init')), opts.mode);
    // a first mirror only creates: what syncSteps would delete (a file an earlier mirror left) is sync's to remove
    steps.push(...sync.steps.filter((s) => s.kind === 'create'));
    for (const s of sync.steps) if (s.kind === 'delete') notes.push(`${s.path} is not in the home's artifact; init leaves it, and ${cli} sync deletes it`);
    codeownersBlock = sync.steps.filter((s) => s.kind === 'managed-block');
    conflicts.push(...sync.conflicts); // A3-7: a CODEOWNERS the block would push to GitHub's limit
    notes.push(...sync.notes);
    notes.push(...(fetched.warnings ?? [])); // a scratch folder the fetch couldn't remove: named, as sync names it
    Object.assign(kitBlocks, sync.kitBlocks);
  } else {
    steps.push(...(await tokenSourceSteps(root, config, cli, notes, opts, deps.adapters)));
  }

  // 3. the spec templates, and a home's foundations scaffold
  for (const file of SPEC_TEMPLATES) {
    const source = `templates/specs/${file}`;
    steps.push({ kind: 'create', path: `${TEMPLATES_AT}/${file}`, contents: await readTextSafe(pkgRoot, source), owner: 'kit', source });
  }
  if (!consumer) steps.push(...(await foundationSteps(root, config, pkgRoot)));

  // 4. the adapters' install steps; their config patches are folded into step 1's config (a re-run's into `config` alone)
  const installNext: string[] = [];
  const installGaps = new Map<Platform, InstallGap[]>();
  // review H19: the adapters' runs marked afterBuild, in the adapter's order and the adapters' order, for step 10
  const afterBuild: PlanStep[] = [];
  let rerunText = configStep === null ? await readTextOptional(root, CONFIG_PATH) : null;
  for (const p of chosen) {
    const adapter = deps.adapters.find((a) => a.platform === p);
    if (adapter === undefined) throw new PlanError('invalid', `${p}: izzy-ds has no adapter for this platform`);
    let planned: PlanStep[];
    try {
      planned = await adapter.installSteps({ root, config, packageDirDefaulted, mode: opts.mode, packageManager: pm, plannedFiles: await plannedContents(root, steps) });
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      // issue #143: a refusal that an option settles, on a setup that creates the config, has no file to point at: it is
      // worded for that state and prints the command again with the option added; a placeholder's retry says first what
      // goes in its place (review codex-1 #4), as the value is the developer's
      const retry = (o: RefusedOption) => setupRetry(cli, opts.mode, { ...opts, options: withOption(opts.options, p, o.key, 'example' in o ? o.example : o.placeholder) });
      const said =
        configStep !== null && namesOption(e)
          ? withHint(
              e.firstSetup,
              `this setup creates ${CONFIG_PATH}, so give the option to the setup: ${'example' in e.option ? `run ${retry(e.option)}` : `replace ${e.option.placeholder} by ${e.option.means} in ${retry(e.option)}, then run it`}`,
            )
          : e.message;
      throw new PlanError('invalid', `${p}: ${refusalText(p, said)}`);
    }
    for (const s of planned) {
      if (s.kind === 'run' && s.afterBuild !== undefined) {
        // the mark is the planner's to read: the plan holds the run without it (its schema is strict). A consumer plans no
        // build, so its marked run keeps its place
        const { afterBuild: _mark, ...run } = s;
        if (consumer) steps.push(run);
        else afterBuild.push(run);
        continue;
      }
      if (s.kind !== 'set-platform-config') {
        steps.push(s);
        continue;
      }
      if (s.patch.options !== undefined) {
        const target = deps.adapters.find((a) => a.platform === s.platform);
        const checked = target?.optionsSchema.safeParse(s.patch.options);
        if (checked === undefined || !checked.success) throw new PlanError('invalid', `${s.platform}: the installer's options aren't valid for the ${s.platform} adapter`);
      }
      const { uncovered, unread, next: manual, ...step } = s; // the reports are setup's to read: they never reach the plan's steps
      installGaps.set(s.platform, [...(installGaps.get(s.platform) ?? []), ...(unread ?? [])]);
      installNext.push(...(manual ?? [])); // changes the developer makes by hand after the apply (F06, F08)
      if (configStep === null) {
        // a re-run: the patch is a step on the config on disk, which finalizePlan drops when it changes nothing, and an
        // on-disk config's level is the project's: a re-run never lowers it. PR #29 review F09: every later step (the next
        // adapter, the product facts, the build's --only-write) plans from the config this apply leaves, so the patch is
        // folded into `config` as apply folds it into the file, level and gaps as they are.
        steps.push(step);
        try {
          rerunText = mergePlatformPatch(rerunText ?? `${JSON.stringify(config)}\n`, s.platform, s.patch);
        } catch (e) {
          if (e instanceof PlatformPatchError) throw new PlanError('invalid', `${p}: ${e.message}`);
          throw e;
        }
        config = parsedConfig(rerunText);
        continue;
      }
      try {
        configStep.contents = mergePlatformPatch(configStep.contents, s.platform, s.patch);
        if (uncovered !== undefined && uncovered.length > 0) {
          configStep.contents = excusePlatformUnits(configStep.contents, s.platform, uncovered);
          notes.push(uncoveredNote(s.platform, uncovered, opts, cli));
        }
      } catch (e) {
        if (e instanceof PlatformPatchError) throw new PlanError('invalid', `${p}: ${e.message}`);
        throw e;
      }
      config = parsedConfig(configStep.contents);
    }
  }

  // 5. the core workflow; 6. the owners file
  steps.push(ciWorkflowStep(pm, packageDir));
  if (owners !== undefined) {
    steps.push({ kind: 'create', path: OWNERS_PATH, contents: owners.map((o) => `${o}\n`).join(''), owner: 'project' });
  }

  // 7. the izzy-ds hook configs (Cursor has no izzy-ds hook, spec §8); on a re-run what the team set in a group already
  // there stays, by update's own rule (issue #75)
  const agents = opts.agents ?? (await defaultAgents(root)); // the wire's rule: the skill folders it installed
  for (const agent of HOOK_AGENTS) {
    if (!agents.includes(agent)) continue;
    const host = agent === 'claude-code' ? '.claude/settings.json' : '.codex/hooks.json';
    const { made, note, removal } = updateHookStep(agent, await hookHostText(root, host), packageDir, opts.mode);
    if (note !== undefined) notes.push(note);
    if (made === undefined) continue;
    if ('kind' in made) steps.push(made);
    else conflicts.push(made);
    if (removal !== true) hooks.push({ ...izzyHookListing(agent, packageDir), installedBy: host }); // listed only while the plan keeps that step
  }

  // 8. a home's product facts; 9. a consumer's CODEOWNERS block; 10. a home's first build
  if (!consumer) {
    steps.push(productFactsStep(config));
    kitBlocks[blockKey(PRODUCT_PATH, PRODUCT_FACTS_MARKER)] = productFactsBlock(config);
  }
  steps.push(...codeownersBlock);
  // the owners the build reads: the ones this plan writes, else the owners file already there (R4-6)
  if (!consumer) {
    const deletes: string[] = [];
    const writes: string[] = [];
    const description = await buildDescription(root, config, owners ?? (await readOwners(root, 'init')), conflicts, deletes, writes);
    // the build the apply runs deletes only what this plan names (Codex re-check R4-5, cross item c/1) and writes outside
    // tokens-dist/ only what it names (Codex re-check 4 T3-6, T4-2)
    steps.push({ kind: 'run', command: [...BUILD, onlyDeleteArg(deletes), onlyWriteArg(writes)], description });
    // review H19: an adapter's run that reads the build's outputs (iOS resolves the generated tokens package) comes after it
    steps.push(...afterBuild);
  }

  const next = [
    ...(consumer
      ? []
      : [
          'Draft the decisions in specs/foundations/*.md (color, typography, spacing, motion, elevation, accessibility, i18n) with the developer. Each file names the standard tokens it covers; their values are designed with the developer, never filled in by izzy-ds.',
        ]),
    // the izzy-ds hook runs only in a repository the developer trusted in a terminal (Task 17), so a plan that installs one
    // names trust; Cursor has no izzy-ds hook. A next step names only agents this plan sets up (example finding 6)
    ...(HOOK_AGENTS.some((a) => agents.includes(a)) ? [`Ask the developer to run ${cli} trust in a terminal.`] : []),
    ...(agents.includes('codex') ? ['In Codex, open /hooks and approve the izzy-ds and impeccable hooks.'] : []),
    'Turn on "Require review from Code Owners" in branch protection, so CODEOWNERS can block a merge (otherwise it only requests reviewers).',
    // what the adapter's install leaves to do by hand (the Storybook decorator's registration) comes before Button, whose
    // rendered checks need it (PR #96 review P07)
    ...installNext,
    // only what exists (guide finding 3): the template is the kit copy step 3 writes, and the skill's new-component playbook
    // (Task 18) takes the component through the loop; this version builds the web only
    // a consumer's checks read specs from its mirror of the home (homeLayout), never its own specs/ (PR #29 review F12); a
    // home that builds web checks a draft spec's implementation (src/spec/integrity.ts), and the consumer builds Button only
    // after the sync plan is approved and applied (PR #96 review P10)
    // an adopted project drafts specs for the components it already has (design §9.2 step 4; issue #97 finding 6), a new
    // one starts from Button; a consumer's order is the one Button's line gives (PR #96 review P10). The new-component
    // playbook has steps for the web only, so a plan that doesn't set up web has no Button line (Plan 5 Task 11 ruling 3)
    ...(opts.mode === 'adopt'
      ? [consumer
        ? `Draft a spec for each component this project already has, from its code, and review it with the developer. The specs live in the home repository: there, copy ${TEMPLATES_AT}/component.md to specs/components/<component>.md for each one and ` +
          'fill it in; if the home builds web itself, its check also needs each component at the path its spec names. ' +
          'Then rebuild and check the home with its own izzy-ds (its build, then its check), commit, and have the developer tag the release izzy-ds-home@<version> and push the tag. ' +
          `Then, here, run ${cli} sync --ref izzy-ds-home@<version>, and after the developer approves its plan diff, run the apply line it prints: this repository's checks read specs from ${homeLayout(config).specs}, the mirror sync updates.`
        : `Draft a spec for each component this project already has, from its code, and review it with the developer: copy ${TEMPLATES_AT}/component.md to specs/components/<component>.md for each one and fill it in.`]
      : !chosen.includes('web')
        ? []
        : [consumer
        ? `Build Button by following the izzy-ds skill's playbooks/new-component.md (new-component playbook) on the web, starting from its spec, which lives in the home repository: there, copy ${TEMPLATES_AT}/component.md to specs/components/button.md and ` +
          'fill it in with the developer; if the home builds web itself, its check also needs the component at the path the spec names, so write it there first. ' +
          'Then rebuild and check the home with its own izzy-ds (its build, then its check), commit, and have the developer tag the release izzy-ds-home@<version> and push the tag. ' +
          `Then, here, run ${cli} sync --ref izzy-ds-home@<version>, and after the developer approves its plan diff, run the apply line it prints; build Button here only after that apply: this repository's checks read specs from ${homeLayout(config).specs}, the mirror sync updates.`
        : `Build Button by following the izzy-ds skill's playbooks/new-component.md (new-component playbook) on the web, starting from its spec: copy ${TEMPLATES_AT}/component.md to specs/components/button.md and fill it in with the developer.`]),
  ];
  // the whole plan and its diff fit in one string each (R4-10): a consumer's mirror, the files it replaces, every other step
  await assertPlanBudget(root, steps);
  return finalizePlan(
    root,
    // a re-run where every file step dropped: nothing changed, so there is nothing to build either. finalizePlan leaves
    // the run steps out before it digests the plan, so plan.json holds the steps its digest covers.
    // the lockfile the adapters' installs rewrite, its digest in `base` (Codex re-check round 2 ruling, as the wire's)
    {
      command: opts.mode,
      phase: 'setup',
      createdAt: opts.createdAt,
      packageManager: pm,
      packageDir,
      steps,
      conflicts: lockConflict === undefined || !steps.some((st) => st.kind === 'run' && st.command[0] === PM_COMMANDS[pm].install[0]) ? conflicts : [...conflicts, { path: lockfile, reason: lockConflict }],
      hooks,
      notes: [...planGapNotes(detected?.gaps ?? [], installGaps).map((n) => n.line), ...notes],
      next,
      kitBlocks,
      runsNeedFileSteps: true,
      reads: onDisk === null ? [lockfile] : [lockfile, CONFIG_PATH], // D10: the config a re-run planned from (its pin, its platforms)
    },
    pkgRoot,
    deps.env,
  );
}
