// The kit integrity core check (spec §9.6: CI verifies the repo's kit-managed copies against the published digests; Plan 3
// Task 17). Each `.izzy-ds/manifest.json` file entry records `source`, the package file its copy came from (Task 3). When
// that source is a file the running izzy-ds package's native manifest lists, the repo copy must hold exactly the digest the
// package publishes. The digests come only from the package (loadNativeManifest), never from a file in the repository; an
// entry with no source, or one the native manifest doesn't list, isn't checked here (`doctor` reports it, Task 22).
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { packageRoot } from '../../core/package-root.js';
import { NATIVE_DIR, loadNativeManifest } from '../../core/native.js';
import { readBytesCapped, sha256 } from '../../core/safe-fs.js';
import type { CoreCheck } from '../../core/seams.js';
import type { CheckUnitResult } from '../../core/types.js';
import { isMissing } from '../errno.js';
import { kitVersion } from '../package.js';
import { loadManifest } from '../plan/manifest.js';

const UNIT = 'core:freshness:kit-integrity';
// A kit file past this can't be the package's copy (native kit files are source files of a few kilobytes).
const MAX_KIT_FILE = 64 * 1024 * 1024;

const unit = (problems: string[]): CheckUnitResult => ({
  unit: UNIT,
  scope: 'core',
  stage: 'freshness',
  outcome: problems.length === 0 ? 'pass' : 'error',
  findings: [],
  ...(problems.length === 0 ? {} : { detail: problems.join('; ') }),
});

// Whether the package has anything at its native manifest's path (a link or a folder there counts, and loadNativeManifest
// then refuses it).
const hasNativeManifest = (pkgRoot: string): Promise<boolean> =>
  lstat(path.join(pkgRoot, NATIVE_DIR, 'manifest.json')).then(
    () => true,
    (e: unknown) => {
      if (isMissing(e)) return false;
      throw e;
    },
  );

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The kit integrity check over the izzy-ds package at `pkgRoot` (default: the running one). One unit, `core:freshness:kit-integrity`. */
export function createKitIntegrityCheck(pkgRoot: string = packageRoot()): CoreCheck {
  return {
    name: 'kit-integrity',
    stage: 'freshness',
    async run({ root }) {
      let files;
      try {
        files = (await loadManifest(root)).files;
      } catch (e) {
        return [unit([message(e)])];
      }
      const sourced = Object.entries(files)
        .filter((e): e is [string, { digest: string; source: string }] => e[1].source !== null)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      if (sourced.length === 0) return [unit([])]; // nothing names a package file: the package isn't read
      // The native manifest is required only when a copy's source is a native file (under native-dist/): a web-only
      // checkout's copies (spec templates, skill files) need none, and a package without one passes them (review 1, T15).
      // When the package has a manifest, every sourced copy it publishes a digest for is verified, whatever its prefix
      // (review 2, X11).
      const needsNative = sourced.some(([, { source }]) => source.startsWith(`${NATIVE_DIR}/`));
      if (!needsNative && !(await hasNativeManifest(pkgRoot))) return [unit([])];
      let published: Record<string, string>;
      try {
        published = (await loadNativeManifest(pkgRoot)).files;
      } catch (e) {
        return [unit([message(e)])];
      }
      const problems: string[] = [];
      for (const [rel, { source }] of sourced) {
        if (!Object.hasOwn(published, source)) continue;
        try {
          const { bytes, tooLarge } = await readBytesCapped(root, rel, MAX_KIT_FILE);
          if (tooLarge || sha256(bytes) !== published[source]) {
            problems.push(`${rel} doesn't match ${source}, the copy izzy-ds ${kitVersion(pkgRoot)} publishes; restore it from the package`);
          }
        } catch (e) {
          problems.push(isMissing(e) ? `${rel} is missing; it is the kit's copy of ${source}` : `${rel} can't be read: ${message(e)}`);
        }
      }
      return [unit(problems)];
    },
  };
}

/** The registered one: the running izzy-ds package's native manifest. */
export const kitIntegrityCheck: CoreCheck = createKitIntegrityCheck();
