// The `freshness` core check (spec §9.3): every generated file must equal what a build would write now. It never
// writes anything (generateAll doesn't). The sidecar is compared by its generated part only, so the project-owned
// `components` and `narrative` keys (and formatting) can change freely.
import { isDeepStrictEqual } from 'node:util';
import { GitError, ignoredBy, type IgnoreRule } from '../check/git.js';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { readBytesSafe, UnsafePathError } from '../core/safe-fs.js';
import type { CoreCheck, GeneratedFile, Generator } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { SOURCE_INVALID } from '../tokens/check-support.js';
import { sidecarGeneratedPart } from '../tokens/design-md/files.js';
import { handEditedMirror, mirrorHomes, mirrorWritable } from '../tokens/design-md/mirror.js';
import { TokenSourceError } from '../tokens/errors.js';
import { BuildError } from './build-error.js';
import { assertPlainPath, generateAll, registryAsWritten, unownedOrphan } from './run-build.js';
import { generators } from './generators.js';
import { tokensGenerator } from '../tokens/generator.js';
import { cliCommand } from '../lifecycle/package.js';
import { ignoredOutput } from './ignored-output.js';

const UNIT = 'core:freshness';
const bytes = (c: string | Uint8Array) => (typeof c === 'string' ? Buffer.from(c, 'utf8') : Buffer.from(c));
const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

const unit = (id: string, findings: CheckUnitResult['findings'], outcome: CheckUnitResult['outcome']): CheckUnitResult => ({
  unit: id,
  scope: 'core',
  stage: 'freshness',
  outcome,
  findings,
});
const finding = (file: string, rule: string, message: string) => ({ rule, scope: 'core' as const, stage: 'freshness' as const, file, message });
const fail = (file: string, rule: string, message: string): CheckUnitResult => unit(`${UNIT}:${file}`, [finding(file, rule, message)], 'fail');

// 'same', 'stale' or 'missing' for one generated file against the disk.
async function compare(root: string, f: GeneratedFile, sidecar: string): Promise<'same' | 'stale' | 'missing' | 'not-plain'> {
  // A symlink anywhere on the path, or a leaf that isn't a regular file: runBuild refuses to write there.
  try {
    await assertPlainPath(root, f.path, 'write');
  } catch (err) {
    if (err instanceof BuildError) return 'not-plain';
    throw err;
  }
  let disk: Uint8Array;
  try {
    disk = await readBytesSafe(root, f.path);
  } catch (err) {
    if (isMissing(err)) return 'missing';
    if (err instanceof UnsafePathError) return 'stale';
    throw err;
  }
  const want = bytes(f.contents);
  if (Buffer.compare(Buffer.from(disk), want) === 0) return 'same';
  if (f.path !== sidecar) return 'stale';
  const onDisk = sidecarGeneratedPart(Buffer.from(disk).toString('utf8'));
  const generated = sidecarGeneratedPart(want.toString('utf8'));
  return onDisk !== null && generated !== null && isDeepStrictEqual(onDisk, generated) ? 'same' : 'stale';
}

// What a generated file that isn't `same` says: a stale mirror the build won't overwrite was edited by hand
// (design-md/mirror.ts); anything else is rebuilt.
async function staleMessage(
  root: string, f: GeneratedFile, state: 'stale' | 'missing' | 'not-plain', home: string | undefined, cli: () => Promise<string>,
): Promise<string> {
  if (state === 'stale' && home !== undefined && !(await mirrorWritable(root, f.path, home, f.contents))) return handEditedMirror(f.path, home, await cli());
  const what = state === 'missing' ? 'is missing' : state === 'not-plain' ? 'is not a plain file (a symlink or a directory)' : 'is out of date';
  return `${f.path} ${what}; run ${await cli()} build`;
}

// A checked-elsewhere generator that couldn't produce its paths: the orphan check can't run without them.
class ElsewhereFailure extends Error {
  constructor(name: string, cause: unknown) {
    super(`generator "${name}": ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'ElsewhereFailure';
  }
}

/**
 * One unit per generated file (`core:freshness:<path>`) and per orphan. Every generator of `config.role` runs (each
 * `generate()` is pure and writes nothing), but bytes are compared only for those no other check covers: a
 * `checkedElsewhere` generator's staleness is that check's to report. The orphan check takes every produced path, so
 * a file a checked-elsewhere generator produces is never an orphan. A generation failure is one `core:freshness` unit:
 * `not-run` for an invalid token source, `error` for anything else, a checked-elsewhere generator's failure included
 * (named, never a silent skip of the orphan check). A consumer's mounted home (`.izzy-ds/home/**` and the root copies)
 * is verified by the `home-artifact` check (lifecycle/home/artifact.ts), not here. An output git ignores, a
 * checked-elsewhere generator's included, fails with `core/ignored-output` (ignoredBy: the rule's file, line and pattern),
 * on its own unit or beside its staleness; when git can't say which it ignores, one `error` unit says so. Writes nothing.
 */
export function checkFreshness(root: string, config: Config, gens: readonly Generator[] = generators): Promise<CheckUnitResult[]> {
  return generatedUnits(root, config, gens);
}

async function generatedUnits(root: string, config: Config, gens: readonly Generator[]): Promise<CheckUnitResult[]> {
  try {
    const elsewhere = new Set<string>(); // the paths checked-elsewhere generators produce
    const run = gens.map((g): Generator => g.checkedElsewhere !== true ? g : {
      ...g,
      async generate(r, c) {
        let produced: GeneratedFile[];
        try {
          produced = await g.generate(r, c);
        } catch (err) {
          throw new ElsewhereFailure(g.name, err);
        }
        for (const f of produced) elsewhere.add(f.path);
        return produced;
      },
    });
    const all = await generateAll(root, config, run);
    // A consumer's only registry is the synced home's; runBuild removes no orphans there either. The orphans the build
    // keeps are listed in the registry it writes, so it is compared with them (run-build.ts registryAsWritten).
    const written = await registryAsWritten(root, config, all);
    const orphans = written.orphans;
    const files = written.files.filter((f) => !elsewhere.has(f.path));
    const sidecar = homeLayout(config).sidecar;
    const mirrors = mirrorHomes(config); // a stale mirror the build won't overwrite was edited by hand (design-md/mirror.ts)
    // the izzy-ds a message names: cliCommand's form, stored in the report as plans store it (no checkout path); check's
    // terminal output rewrites it for the reader (printedTexts). Worked out once, and only when a message needs it.
    let cliOnce: Promise<string> | undefined;
    const cli = (): Promise<string> => (cliOnce ??= cliCommand(root, config.packageDir));
    const out: CheckUnitResult[] = [];
    let ignored: Map<string, IgnoreRule> | null = null;
    try {
      ignored = await ignoredBy(root, written.files.map((f) => f.path));
    } catch (err) {
      if (!(err instanceof GitError)) throw err;
      out.push({ ...unit(UNIT, [], 'error'), detail: `git can't say which outputs it ignores: ${err.message}` });
    }
    for (const f of files) {
      const state = await compare(root, f, sidecar);
      const home = mirrors.get(f.path);
      const findings: CheckUnitResult['findings'] = [];
      if (state !== 'same') findings.push(finding(f.path, 'core/stale-output', await staleMessage(root, f, state, home, cli)));
      const rule = ignored?.get(f.path);
      if (rule !== undefined) findings.push(ignoredOutput(f.path, rule));
      // The package mirror is generated output the web check vouches for (review codex-1 F04): an edited, missing or
      // linked mirror is an error, never a finding a baseline could record.
      const stale = findings.find((x) => x.rule === 'core/stale-output');
      if (home !== undefined && stale !== undefined) {
        out.push({ ...unit(`${UNIT}:${f.path}`, findings.filter((x) => x !== stale), 'error'), detail: stale.message });
        continue;
      }
      out.push(unit(`${UNIT}:${f.path}`, findings, findings.length === 0 ? 'pass' : 'fail'));
    }
    // a checked-elsewhere generator's output: its staleness is that check's, whether git ignores it is this one's
    for (const rel of elsewhere) {
      const rule = ignored?.get(rel);
      if (rule !== undefined) out.push(unit(`${UNIT}:${rel}`, [ignoredOutput(rel, rule)], 'fail'));
    }
    // An orphan the build removes says to rebuild; one it can't tell it wrote (run-build.ts findOrphans) is a person's to delete.
    for (const rel of orphans.deletable) out.push(fail(rel, 'core/orphaned-output', `${rel} is no longer generated; run ${await cli()} build`));
    for (const rel of orphans.unowned) out.push(fail(rel, 'core/orphaned-output', unownedOrphan(rel)));
    return out;
  } catch (err) {
    if (err instanceof TokenSourceError) return [{ ...unit(UNIT, [], 'not-run'), detail: SOURCE_INVALID }];
    return [{ ...unit(UNIT, [], 'error'), detail: err instanceof Error ? err.message : String(err) }];
  }
}

export const freshnessCheck: CoreCheck = {
  name: 'freshness',
  stage: 'freshness',
  run: (ctx) => {
    if (ctx.run !== undefined) mirrorRun(ctx.run).reported = true; // its units include the package mirror's
    return checkFreshness(ctx.root, ctx.config);
  },
};

/**
 * A home's package mirror (design-md/mirror.ts), judged by the comparison above (review codex-2 H03): `vouched` holds
 * the mirror files whose generated content matches, and `units` one error unit per other one, the very unit (id and
 * detail) this check gives it; `judged` is every mirror path, so the web stage never also reports one as a stray copy.
 * Only the tokens generator runs (it writes the mirror). A generation failure is the unit this check gives it, and
 * vouches for nothing.
 */
export interface MirrorJudgement {
  units: CheckUnitResult[];
  vouched: Set<string>;
  judged: Set<string>;
}

async function judgeMirrors(root: string, config: Config): Promise<MirrorJudgement> {
  const homes = mirrorHomes(config);
  const judged = new Set(homes.keys());
  const vouched = new Set<string>();
  if (homes.size === 0) return { units: [], vouched, judged };
  let files: GeneratedFile[];
  try {
    files = (await tokensGenerator.generate(root, config)).filter((f) => homes.has(f.path));
  } catch (err) {
    if (err instanceof TokenSourceError) return { units: [{ ...unit(UNIT, [], 'not-run'), detail: SOURCE_INVALID }], vouched, judged };
    return { units: [{ ...unit(UNIT, [], 'error'), detail: err instanceof Error ? err.message : String(err) }], vouched, judged };
  }
  let cliOnce: Promise<string> | undefined;
  const cli = (): Promise<string> => (cliOnce ??= cliCommand(root, config.packageDir));
  const sidecar = homeLayout(config).sidecar;
  const units: CheckUnitResult[] = [];
  for (const f of files) {
    const state = await compare(root, f, sidecar);
    if (state === 'same') vouched.add(f.path);
    else units.push({ ...unit(`${UNIT}:${f.path}`, [], 'error'), detail: await staleMessage(root, f, state, homes.get(f.path), cli) });
  }
  return { units, vouched, judged };
}

// One judgement per check run (the context's run object, as consumerCopyIntegrity keys its verdicts), and whether a
// unit of this run already reports the mirror: this check, or the copy-integrity step (check/copy-integrity.ts).
const MIRRORS = new WeakMap<object, { judgement?: Promise<MirrorJudgement>; reported: boolean }>();
function mirrorRun(run: object) {
  let entry = MIRRORS.get(run);
  if (entry === undefined) {
    entry = { reported: false };
    MIRRORS.set(run, entry);
  }
  return entry;
}

/** The package mirror's judgement for this run (`report`: the caller reports its units, so the web stage won't). */
export function mirrorJudgement(root: string, config: Config, run: object | undefined, report: boolean): Promise<MirrorJudgement> {
  if (run === undefined) return judgeMirrors(root, config);
  const entry = mirrorRun(run);
  if (report) entry.reported = true;
  return (entry.judgement ??= judgeMirrors(root, config));
}

/** True when a unit of this run already reports the package mirror. */
export function mirrorsReported(run: object | undefined): boolean {
  return run === undefined ? false : (MIRRORS.get(run)?.reported ?? false);
}
