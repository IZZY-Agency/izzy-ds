// The `freshness` core check (spec §9.3): every generated file must equal what a build would write now. It never
// writes anything (generateAll doesn't). The sidecar is compared by its generated part only, so the project-owned
// `components` and `narrative` keys (and formatting) can change freely.
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { readBytesSafe, UnsafePathError } from '../core/safe-fs.js';
import type { CoreCheck, GeneratedFile, Generator } from '../core/seams.js';
import type { CheckUnitResult } from '../core/types.js';
import { SOURCE_INVALID } from '../tokens/check-support.js';
import { sidecarGeneratedPart } from '../tokens/design-md/files.js';
import { TokenSourceError } from '../tokens/errors.js';
import { BuildError } from './build-error.js';
import { assertPlainPath, findOrphans, generateAll, runsFor } from './run-build.js';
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

/**
 * One unit per generated file (`core:freshness:<path>`) and per orphan, for the generators of `config.role` that no
 * other check covers (`checkedElsewhere`). A generation failure is one `core:freshness` unit: `not-run` for an
 * invalid token source, `error` for anything else. Writes nothing.
 */
export async function checkFreshness(root: string, config: Config, gens: readonly Generator[] = generators): Promise<CheckUnitResult[]> {
  try {
    const files = await generateAll(root, config, gens.filter((g) => g.checkedElsewhere !== true));
    const sidecar = homeLayout(config).sidecar;
    const out: CheckUnitResult[] = [];
    for (const f of files) {
      const state = await compare(root, f, sidecar);
      if (state === 'same') out.push(unit(`${UNIT}:${f.path}`, [], 'pass'));
      else {
        const what = state === 'missing' ? 'is missing' : state === 'not-plain' ? 'is not a plain file (a symlink or a directory)' : 'is out of date';
        out.push(fail(f.path, 'core/stale-output', `${f.path} ${what}; run izzy-ds build`));
      }
    }
    // A consumer's only registry is the synced home's; runBuild removes no orphans there either.
    // A generator checked elsewhere is never run here, so its files can't be told from orphans in the registry.
    const skipped = gens.some((g) => g.checkedElsewhere === true && runsFor(g, config.role));
    if (skipped && config.role !== 'consumer')
      out.push({ ...unit(`${UNIT}:orphans`, [], 'not-run'), detail: 'orphans are checked once every generator runs here' });
    const orphans = config.role === 'consumer' || skipped ? [] : await findOrphans(root, files);
    for (const rel of orphans) out.push(fail(rel, 'core/orphaned-output', `${rel} is no longer generated; run izzy-ds build`));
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
