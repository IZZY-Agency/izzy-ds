import type { RepoGap } from './glob.js';
import type { ZodType } from 'zod';
import type { Config } from './config.js';
import type { Registry } from './registry.js';
import type { CheckScope, InstallContext, PlanStep, PlatformTokenOutput, ScanSection, Spec } from './seams.js';
import type { CheckUnitResult, Platform, Stage, Tier } from './types.js';

// One-way: seams.ts never imports adapter.ts.
export interface AdapterContext<O> {
  root: string;
  config: Config;
  options: O;
  registry: Registry;
  specs: Spec[];
  tier: Tier;
  scope: CheckScope;
  // RunCheckOptions.rejected: changed paths `scope` can't hold. A scoped source stage answers for them as for its files
  rejected?: readonly string[];
  // the check run this context belongs to (checkRun's own object): what one run verifies once is keyed on it, and a
  // context without it shares nothing (review codex-1 F01)
  run?: object;
  // the run writes nothing into the project (`doctor`, issue #172): the source stage starts no build there and keeps its
  // own files in the system temp folder; a unit that needs a build is `not-run` with `requires: 'build'`. The
  // engine never calls the rendered stage with it (that stage is a build). Absent: the run may write
  readOnly?: true;
  // no compatibility check of the platform's tools stands behind this source stage: none was asked for, as
  // `filesForTools` named no file, or it refused and the files it named were held back. The stage starts no tool then: a
  // file it would give to one is an error unit, never a checked file. Set only for an adapter with `filesForTools`
  noTools?: true;
}

/**
 * What looking for a platform's project answered. `gaps`: the folders it would have looked in and could not (issue #253),
 * and the project files it could not read (issue #307), so with `found` false the project may still be there; every
 * caller decides what that means for it. A folder the search never enters (node_modules, build outputs) is none, nor is one it did not need once it had its answer.
 */
export interface Detection {
  found: boolean;
  gaps: RepoGap[];
}

/** A changed file a source stage leaves out (Adapter.sourceLeavesOut). `why`: a clause of its own, about one file ("it is …"). */
export interface LeftOutFile {
  file: string; // as the scope spells it
  why: string;
}

export interface Adapter<O = unknown> {
  platform: Platform;
  optionsSchema: ZodType<O>; // validates platforms.<p>.options (per-app settings)
  outputOptionsSchema: ZodType<unknown>; // validates outputOptions.<p> (token-generation settings, read in a home)
  // host OSes where its source/rendered stages can run (e.g. ['darwin'] for iOS);
  // elsewhere runCheck reports its units as not-run with requires 'ci-environment'
  hosts?: NodeJS.Platform[];
  // true when its source stage also reads the platform's `translations` (iOS: the copy units over String Catalogs), so a
  // scoped edit of a translation file runs that stage (review codex-1 R14); absent: only `source` files do
  sourceReadsTranslations?: true;
  // Those of `files` (changed paths, also ones no scope can hold) that its source stage reads besides `source` and
  // `translations`, by the name its options give them, as `files` spells them and whether or not one is there: web's
  // translation catalogs. A scoped edit of one runs that stage (issue #285). Absent: there are none
  sourceAlsoReads?(ctx: AdapterContext<O>, files: readonly string[]): string[];
  // Those of `ctx.scope`'s files that its source stage leaves out, each with the reason (issue #328): the check then says so, as
  // only the adapter can tell such a file from one its stage lost. Asked at the edit tier only, of changed paths that are
  // regular files with no link on the way, that a glob matches and that sourceAlsoReads doesn't name. It is the stage's own
  // selection (its walks' `takes`), and a reason states the rule that leaves the file out, no more: a file that nothing here
  // explains is not named, and no result for it is then a fault. Absent: no file is
  sourceLeavesOut?(ctx: AdapterContext<O>): Promise<LeftOutFile[]>;
  // What its source stage says of the symbolic links among the files of `ctx.scope`, found by that stage's own walk and
  // without a tool (all three): a scoped edit of a link runs the stage only where this names one (issue #252). Absent:
  // where a glob matches the link's own path, as for any file
  sourceLinkUnits?(ctx: AdapterContext<O>): Promise<CheckUnitResult[]>;
  // the files of `ctx.scope` that the source stage would give to a tool at the edit tier, spelled as the scope spells them. It
  // is the stage's own selection (the same walk, exclusions and scope, by the same code), never a second judgement of a
  // path. The check then asks for tool versions only when it names a file, and a refused tool holds back those files
  // alone (issue #145). All else in scope stays with the stage, which says of it what it always says: a file it checks by
  // itself, one that is gone, one its walk could not reach. Two things hold up the promise: the stage honours the scope
  // it gets, and it starts no tool under AdapterContext.noTools. Asked at no other tier and never of a whole project.
  // `ctx` is the context of the run it is asked for, as the stage will get it, but without `noTools`: that is what the
  // answer decides. Absent: every file needs the tools
  filesForTools?(ctx: AdapterContext<O>): Promise<string[]>;
  // those of filesForTools' answer that need a tool only because a stylesheet that is compiled may read them: nothing in
  // such a path (a README, a deleted partial) shows why a tool is asked for, so a refused tool's report names it and says
  // that. Asked only then, with the same `ctx`. Absent: there is none
  filesForCompile?(ctx: AdapterContext<O>): Promise<string[]>;
  // the rendered rules a spec's `rendered-exceptions` may cover on this platform (issue #160): a platform's own audit
  // that can be wrong on an element. Absent: none. Never a screenshot comparison, a crash or a missing render. A refused
  // rule says why, in words the `<p>/rendered-exception-rule` finding prints.
  renderedExceptionRules?: (rule: string) => RuleVerdict;
  tokenOutput: PlatformTokenOutput;
  detect(root: string): Promise<Detection>; // read-only
  // a key for EVERY tool it drives; null = not installed. `stages`: the adapter stages the run selects, so a tool only
  // one stage drives is asked for only when that stage runs; undefined = every stage (W1 Next.js run, L5). `tier`: the
  // run's tier, for an adapter whose tools are found differently at one (iOS's developer dir at edit); undefined = unknown
  toolVersions(root: string, stages?: readonly Stage[], tier?: Tier): Promise<Record<string, string | null>>;
  run(ctx: AdapterContext<O>, stage: 'source' | 'rendered'): Promise<CheckUnitResult[]>;
  // file -> registry token names referenced. `onUnread`: called for each of `files` it would have read and could not, as the
  // file lies in a folder its own walk could not list, so what that file uses is not known (issue #121)
  tokenUsage(ctx: AdapterContext<O>, files: string[], onUnread?: (file: string) => void): Promise<Record<string, string[]>>;
  // file -> import closure; null = can't resolve (spec §7.1). Before a null, `onUnresolved` is told each file whose
  // imports couldn't be followed (repo paths), so that a refusal can name them; an adapter that can't say tells none.
  // `onGap` is told what a walk of the adapter's own (an import glob's) could not look at.
  dependencies(ctx: AdapterContext<O>, files: string[], onUnresolved?: (file: string) => void, onGap?: (gap: RepoGap) => void): Promise<Record<string, string[]> | null>;
  // read-only, for `adopt`. `said`: what this adapter's detection could not read, which the report names already: not said
  // again where the scan could not read it for the same reason
  scan(root: string, said?: readonly RepoGap[]): Promise<ScanSection>;
  // what the project's own files lack for this platform's generated code or checks to work, for `doctor` (its `platforms`
  // area). It only reads files: it starts no process, runs no build and writes nothing. A `problem` is what those files
  // decide by themselves; what only a build can tell is an `info` that says what was read. Absent: the platform has no
  // such notes
  setupNotes?(root: string, config: Config): Promise<SetupNote[]>;
  readonly scanNotBuilt?: true; // set only while scan() isn't built (it then throws a NotBuiltError)
  installSteps(ctx: InstallContext): Promise<PlanStep[]>;
}

/** One line `doctor` prints for a platform (Adapter.setupNotes). */
export interface SetupNote {
  status: 'problem' | 'info';
  message: string;
}

// Identity helper for type inference.
export function defineAdapter<O>(a: Adapter<O>): Adapter<O> {
  return a;
}

/** Whether a spec's rendered exception may name `rule` on a platform (Adapter.renderedExceptionRules), and why not. */
export type RuleVerdict = { allowed: true } | { allowed: false; why: string };
