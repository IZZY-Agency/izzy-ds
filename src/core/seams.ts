// Seam types shared by tokens (Plan 1), specs/check (Plan 2), lifecycle (Plan 3) and adapters (Plans 4-6).
// Types only. One-way: this module never imports adapter.ts.
import type { Config, PlatformConfig } from './config.js';
import type { RepoGap } from './glob.js';
import type { DtcgType } from './names.js';
import type { Registry } from './registry.js';
import type { CheckUnitResult, Platform, Stage, Tier } from './types.js';

// Specs (Plan 2 parses and validates; everyone reads)
export interface Spec {
  kind: 'component' | 'pattern';
  name: string; // e.g. 'Button'
  status: 'draft' | 'stable' | 'deprecated';
  platforms: Platform[];
  builtFrom: string[]; // spec names
  tokens: Partial<Record<Platform, string[]>>; // per-platform allowlist (spec §6.4)
  states: string[];
  a11y?: { role?: string; minTarget?: Partial<Record<Platform, string>> };
  i18n?: { expansion?: string; rtl?: string };
  implementations: Partial<Record<Platform, string>>; // repo-relative POSIX
  fixtures: string[];
  file: string; // repo-relative path of the spec itself
  // reasoned exceptions for rendered findings (issue #160); present only when the spec writes the key
  renderedExceptions?: RenderedException[];
}

/**
 * One reasoned exception for rendered findings, from a spec's `rendered-exceptions` (issue #160). A finding of `rule`
 * on `platform`, at one of `states` of the spec's component, in a configuration that one of `configurations` selects
 * (`brand,appearance,direction,textSize,locale` as the check prints it, any field `*`; or every configuration, written
 * `all`) and on one of `elements` (or every element, written `all`) is reported as suppressed with `reason`.
 */
export interface RenderedException {
  platform: Platform;
  rule: string;
  states: string[];
  configurations: 'all' | string[];
  elements: 'all' | string[];
  reason: string; // '<who decided>: <why>' (the baseline's REASON)
  evidence: string[]; // each an https:// link or a repo-relative POSIX path
  reviewBy?: string; // YYYY-MM-DD; past it the exception no longer applies
}

// Tokens (Plan 1 resolves; adapters generate platform output)
export interface Permutation {
  brand: string;
  appearance: string;
}
export interface ResolvedToken {
  name: string;
  type: DtcgType;
  tier: 'primitive' | 'semantic' | 'component';
  value: unknown; // resolved DTCG $value
  aliasOf?: string; // the token this one referenced before resolution
}
export interface ResolvedSet {
  brands: string[];
  appearances: string[];
  defaultPermutation: Permutation;
  permutations: { input: Permutation; tokens: Map<string, ResolvedToken> }[];
}
export interface GeneratedFile {
  path: string; // repo-relative POSIX
  contents: string | Uint8Array;
}
export interface PlatformTokenOutput {
  platform: Platform;
  generate(set: ResolvedSet, config: Config): Promise<GeneratedFile[]>;
}

// Install plans (Plan 3 applies; adapters contribute steps)
export type Owner = 'project' | 'generated' | 'kit';
/**
 * A check unit the adapter finds, while it plans the install, that this project can't run (a web app with nothing to
 * render component states with). Setup owns the level: for a config it creates it gives the platform this gap (design
 * §7.1), so a check passes and says what is not covered: `init` sets it up at `baseline`, since `strict` refuses gaps, and
 * `adopt` keeps `observe`, whose gaps `adopt --baseline` keeps (issue #97 finding 4).
 * `unit` and `reason` become the gap in the config; `note` is the plan's text for the reader (what is and isn't checked,
 * and what to change in the config to cover it).
 */
export interface UncoveredUnit {
  unit: string;
  reason: string;
  note: string;
}
export type PlanStep =
  // source = package-relative path the contents were copied from (kit files), so integrity checks can compare
  | { kind: 'create'; path: string; contents: string; owner: Owner; source?: string }
  // journaled edit in a project-owned file
  | { kind: 'integrate'; path: string; before: string; after: string; description: string }
  // e.g. AGENTS.md, CODEOWNERS
  | { kind: 'managed-block'; path: string; marker: string; block: string }
  // e.g. ['npx','impeccable@4.7.0','install','-y','--providers=claude,codex','--scope=project']
  | {
      kind: 'run';
      command: string[];
      description: string;
      // review H19: set by an adapter's installSteps on a run that needs the home's build outputs (iOS's xcodebuild
      // -resolvePackageDependencies reads the generated tokens package). A planner consumes it and never writes it into
      // the plan: setup carries a marked run out right after a home's build run (the adapter's order, then the adapters'
      // order) and leaves it in place in a consumer, which plans no build; a planner with no build run only drops it.
      // An unmarked run (the web adapter's package-manager install) keeps its place in the adapter's list.
      afterBuild?: true;
    }
  // Plan 3 merges the patch into .izzy-ds/config.json platforms.<platform>, validating `options` with that adapter's optionsSchema
  | {
      kind: 'set-platform-config';
      platform: Platform;
      patch: Partial<Pick<PlatformConfig, 'source' | 'generated' | 'components' | 'galleries' | 'translations' | 'options'>>;
      // units this install can't cover (see UncoveredUnit); setup consumes it and never writes it into the plan
      uncovered?: UncoveredUnit[];
      // what the install could not look at, and what that means for what it planned: setup and update say each folder once, in
      // the plan's `notes`, before anything is written (issue #253)
      unread?: InstallGap[];
      // changes the developer makes by hand after the apply (one the install can't make safely); setup moves them into
      // the plan's `next` and never writes them into the plan's steps
      next?: string[];
    };
export type PackageManager = 'npm' | 'pnpm' | 'yarn-classic' | 'yarn-berry'; // Plan 3 detects it
/** A place an install could not look in. In words: `<the gap>, so <so>; <what to do>` (check/gaps.ts, gapNote). */
export interface InstallGap {
  gap: RepoGap;
  so: string; // what follows for the plan: `izzy-ds took android as the Gradle root, and another may be in that folder`
  soOfSeveral?: string; // `so` where one line says it of several places alike; absent: the same words
  if?: { there: string; then: string }; // the way on: `if <there> is there, <make it readable> and <then>`
  tells?: string; // what says more once it is readable: `the next check names any tool that is missing`
  again?: string; // what to run again; absent: `plan again`
}
export interface InstallContext {
  root: string;
  config: Config;
  // config.packageDir is the default of a setup nobody named it to, not a decision (--package-dir, or the key of the config
  // on disk); absent: a decision, as in an update
  packageDirDefaulted?: boolean;
  mode: 'init' | 'adopt';
  // the paths of the plan's steps the caller keeps; absent: all of them. An adapter may leave out checks that only the
  // other steps need.
  only?: readonly string[];
  packageManager: PackageManager;
  // repo-relative path -> contents of every file earlier steps of the SAME plan will create or replace (Plan 3 fills it);
  // installers read a planned file here before disk, e.g. a consumer's synced .izzy-ds/home/** or a home's freshly
  // imported tokens/izzy-ds.resolver.json
  plannedFiles: ReadonlyMap<string, string>;
}

// Adoption scan (adapters report; Plan 3 renders the report)
export interface ImportedValue {
  type: DtcgType;
  value: string;
  name?: string; // when the project already named it (CSS var, colorset, Kotlin val)
  file: string;
  line?: number;
}
export interface ScanSection {
  platform: Platform;
  markdown: string;
  values: ImportedValue[];
  // what izzy-ds doesn't check there: the name of a styling package (no space in it), or a sentence that says it whole
  unsupported: string[];
}

// Generated files (Plan 1 owns `izzy-ds build`, which runs every registered generator;
// Plan 1 registers tokens/registry/DESIGN.md, Plan 2 the spec index, Plan 3 CODEOWNERS and the home artifact)
export interface Generator {
  name: string;
  // default ['home']; a consumer's `build` runs only those listing 'consumer' (e.g. the web pseudo-locale)
  roles?: Array<'home' | 'consumer'>;
  // true when another check already reports this generator's staleness (Plan 2's spec index, Plan 4's pseudo-locale);
  // Plan 1's freshness check skips it, so a stale file is reported once
  checkedElsewhere?: boolean;
  // what has to hold of the files on disk before any generator reads them: run for every generator first (generateAll), so its
  // refusal, which says what to do, comes before another one's raw error for the same files (issue #121)
  preflight?(root: string, config: Config): Promise<void>;
  // `preflighted`: the caller ran every preflight already; a generator with one, called without it, runs its own
  generate(root: string, config: Config, ran?: { preflighted: boolean }): Promise<GeneratedFile[]>;
}

// Which files and components a check run covers (adapter.ts imports it from here)
export type CheckScope = { all: true } | { all: false; files: string[]; components: string[] };

// Core checks (Plan 2's orchestrator runs every registered core check;
// Plan 1 registers tokens-source, freshness, tokens-expected-output, tokens-contrast and tokens-design-md;
// Plan 2 registers spec integrity + attestations)
export interface CoreCheckContext {
  root: string;
  config: Config;
  registry: Registry | null;
  specs: Spec[];
  tier: Tier;
  scope: CheckScope;
  // the check run this context belongs to (checkRun's own object): what one run verifies once is keyed on it, and a
  // context without it shares nothing (review codex-1 F01)
  run?: object;
  // the run writes nothing into the project (AdapterContext.readOnly): a check that prepares adapters hands it on
  readOnly?: true;
}
export interface CoreCheck {
  name: string;
  stage: 'freshness' | 'spec';
  run(ctx: CoreCheckContext): Promise<CheckUnitResult[]>;
}

// Running a check programmatically (Plan 2 implements runCheck; Plan 3's hook and doctor call it)
export interface RunCheckOptions {
  root: string;
  tier: Tier;
  scope: CheckScope;
  // the changed paths git listed that no repo path can hold (a control character, a backslash, a Windows drive prefix), so
  // `scope` leaves them out: at `edit`, one that a source stage would check is an error there (issue #121)
  rejected?: readonly string[];
  stages?: Stage[];
  // omitted = every configured platform; [] = core only. Filters adapters, compat checks,
  // per-platform spec units and active policy scopes (CLI: --platform <p...> / --core-only)
  platforms?: Platform[];
}

// Prebuilt native executables (Plans 5-6 build them in this repo's CI; Plan 3's trust store verifies them)
export interface NativeManifest {
  version: 1;
  files: Record<string, string>; // package-relative path -> 'sha256:<hex>'
}
