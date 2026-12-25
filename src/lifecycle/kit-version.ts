// How a repo's recorded kit version compares with the running one. A file of its own: finalizePlan asks it too, and update.ts
// imports finalizePlan.
import semver from 'semver';
import { isStrictSemver } from './package.js';
import { MANIFEST_PATH } from './plan/paths.js';

/**
 * How the kit version a manifest records compares with the running izzy-ds, as update decides whether it can run (the one
 * check planUpdate, doctor and remove's conflict share, review 1 D14/D20):
 * - `invalid`: not an exact semver version, or one with a number too large to compare exactly (update refuses);
 * - `newer`: the recorded version is newer than the running one (update refuses: it never moves the kit back);
 * - `same`: the very version running (identical text, build metadata included);
 * - `older`: older, or equal in precedence but not identical (build metadata only): update brings the kit's files to it.
 */
export type KitVersionVerdict = { kind: 'same' | 'older' } | { kind: 'invalid' | 'newer'; why: string };
export function kitVersionVerdict(recorded: string, running: string): KitVersionVerdict {
  // review 1 U08: the recorded version is compared only once it is one (semver.lt throws on anything else)
  if (!isStrictSemver(recorded)) {
    return { kind: 'invalid', why: `${MANIFEST_PATH}: kit ${JSON.stringify(recorded)} is not an exact semver version; it records the izzy-ds that set up this repo, so restore it from version control` };
  }
  // semver compares numeric identifiers as doubles: past MAX_SAFE_INTEGER it throws (the core) or calls two equal
  if (!comparable(recorded)) {
    return { kind: 'invalid', why: `${MANIFEST_PATH}: kit ${JSON.stringify(recorded)} holds a number too large to compare exactly; it records the izzy-ds that set up this repo, so restore it from version control` };
  }
  if (semver.lt(running, recorded)) return { kind: 'newer', why: `installed izzy-ds ${running} is older than the one that set up this repo (${recorded})` };
  return { kind: recorded === running ? 'same' : 'older' };
}

// Every numeric identifier of an exact version (the core's and the prerelease's) is one a double holds exactly.
function comparable(version: string): boolean {
  const [main = ''] = version.split('+');
  const dash = main.indexOf('-');
  const ids = dash === -1 ? main.split('.') : [...main.slice(0, dash).split('.'), ...main.slice(dash + 1).split('.')];
  return ids.every((id) => !/^\d+$/.test(id) || Number.isSafeInteger(Number(id)));
}
