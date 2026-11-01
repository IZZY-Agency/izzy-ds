// The `freshness` core check (spec §9.3): every generated file must equal what a build would write now. It never
// writes anything (generateAll doesn't). The sidecar is compared by its generated part only, so the project-owned
// `components` and `narrative` keys (and formatting) can change freely.
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../core/config.js';
import { HOME_DIR, homeLayout } from '../core/layout.js';
import { readBytesSafe, UnsafePathError } from '../core/safe-fs.js';
import type { CoreCheck, GeneratedFile, Generator } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { SOURCE_INVALID } from '../tokens/check-support.js';
import { sidecarGeneratedPart } from '../tokens/design-md/files.js';
import { handEditedMirror, mirrorHomes, mirrorWritable } from '../tokens/design-md/mirror.js';
import { TokenSourceError } from '../tokens/errors.js';
import { BuildError } from './build-error.js';
import { assertPlainPath, findOrphans, generateAll, unownedOrphan, withRegistryOrphans } from './run-build.js';
import { generators } from './generators.js';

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
const fail = (file: string, rule: string, message: string): CheckUnitResult =>
  unit(`${UNIT}:${file}`, [{ rule, scope: 'core', stage: 'freshness', file, message }], 'fail');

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
 * (named, never a silent skip of the orphan check). A consumer's run also has `core:freshness:home-artifact`, an error
 * (unverifiedHome). Writes nothing.
 */
export async function checkFreshness(root: string, config: Config, gens: readonly Generator[] = generators): Promise<CheckUnitResult[]> {
  const units = await generatedUnits(root, config, gens);
  return config.role === 'consumer' ? [unverifiedHome(), ...units] : units;
}

/**
 * A consumer's mounted home (`.izzy-ds/home/**`: its registry, themes.json, CSS, specs and DESIGN.md) is verified by no
 * check yet: consumer freshness skips the home's generators, and `izzy-ds sync` and its artifact digest check come with
 * the lifecycle release. Until then every consumer run has this one error unit (PR #14 round 6 row 1), so a forged
 * mounted file can never give a passing run: an error is never baselineable and always fails CI. Plan 3 Task 8 ("The
 * home artifact and the consumer digest check", `homeArtifactCheck`, unit `core:freshness:home-artifact`) replaces it.
 */
const unverifiedHome = (): CheckUnitResult => ({
  ...unit(`${UNIT}:home-artifact`, [], 'error'),
  detail: `izzy-ds can't verify the home mounted in ${HOME_DIR} yet (izzy-ds sync's digest check comes with the lifecycle release); until it can, a consumer's check doesn't pass`,
});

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
    // keeps are listed in the registry it writes, so it is compared with them (run-build.ts withRegistryOrphans).
    const orphans = config.role === 'consumer' ? { deletable: [], unowned: [] } : await findOrphans(root, all);
    const files = withRegistryOrphans(all.filter((f) => !elsewhere.has(f.path)), orphans.unowned);
    const sidecar = homeLayout(config).sidecar;
    const mirrors = mirrorHomes(config); // a stale mirror the build won't overwrite was edited by hand (design-md/mirror.ts)
    const out: CheckUnitResult[] = [];
    for (const f of files) {
      const state = await compare(root, f, sidecar);
      const home = mirrors.get(f.path);
      if (state === 'same') out.push(unit(`${UNIT}:${f.path}`, [], 'pass'));
      else if (state === 'stale' && home !== undefined && !(await mirrorWritable(root, f.path, home, f.contents))) {
        out.push(fail(f.path, 'core/stale-output', handEditedMirror(f.path, home)));
      } else {
        const what = state === 'missing' ? 'is missing' : state === 'not-plain' ? 'is not a plain file (a symlink or a directory)' : 'is out of date';
        out.push(fail(f.path, 'core/stale-output', `${f.path} ${what}; run izzy-ds build`));
      }
    }
    // An orphan the build removes says to rebuild; one it can't tell it wrote (findOrphans) is a person's to delete.
    for (const rel of orphans.deletable) out.push(fail(rel, 'core/orphaned-output', `${rel} is no longer generated; run izzy-ds build`));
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
  run: (ctx) => checkFreshness(ctx.root, ctx.config),
};
