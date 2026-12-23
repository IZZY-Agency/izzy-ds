// Decides which of ci.yml's Mac jobs a pull request starts (its mac-jobs job runs this, on Ubuntu): a job whose files the
// pull request doesn't touch asks for no Mac. GitHub's Macs are scarce: on 2026-12-23 it never started 23 of 35 of them.
//
// It writes `<job>=true` or `<job>=false` to GITHUB_OUTPUT for every job of LISTS. On anything but a pull request, and
// whenever it cannot tell what changed, every answer is true. It fails open twice: ci.yml skips a job only on a plain
// `false` of a mac-jobs that ended well, so a decision that never came starts the job as well.
//
// macos-suites has no list, and so always runs: its tests import most of src/. test/repo/ios-ci.test.ts holds the lists
// to what the jobs name.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// What each job reads: a folder (it ends in `/`, everything under it) or one file. The build copies the test kit and the
// rules, so all of native/ios counts for both.
const SHARED = ['.github/workflows/', 'native/ios/', 'package.json', 'package-lock.json', '.nvmrc', 'scripts/mac-jobs.mjs'];
/** @type {Record<string, string[]>} */
export const LISTS = {
  'ios-checker': [
    ...SHARED,
    'scripts/build-native-ios.sh', 'scripts/check-native-ios.mjs', 'scripts/unpack-native.mjs', 'scripts/write-native-manifest.mjs',
    // the smoke test of the packed kit: how it is packed, how the test runs, and all that the reader of the installed
    // checker loads. test/repo/ios-ci.test.ts holds the src/ and test/ names to the import graph.
    'tsdown.config.ts', 'vitest.config.ts', 'tsconfig.json',
    'src/core/native.ts', 'src/core/package-root.ts', 'src/core/process-guard.ts', 'src/core/safe-fs.ts',
    'test/repo/installed-package.test.ts',
    'test/helpers/limits.ts', 'test/helpers/release-scratch.ts', 'test/helpers/temp-setup.ts', 'test/helpers/temp.ts',
  ],
  'ios-testkit': SHARED,
};

/**
 * The jobs that a change of these files starts.
 * @param {string[]} files
 * @returns {string[]}
 */
export function jobsFor(files) {
  return Object.keys(LISTS).filter((job) => files.some((f) => LISTS[job].some((entry) => (entry.endsWith('/') ? f.startsWith(entry) : f === entry))));
}

/**
 * The names in what `git diff --name-only -z` printed; null unless git started, ended well and its list is complete and
 * holds a file: spawnSync gives status 0 beside an error when the output is longer than its buffer, and cuts the list.
 * @param {{ error?: Error, status: number | null, stdout: string }} r
 * @returns {string[] | null}
 */
export function filesOf(r) {
  if (r.error !== undefined || r.status !== 0 || !r.stdout.endsWith('\0')) return null;
  return r.stdout.slice(0, -1).split('\0');
}

/** The files a pull request changes, a moved one under both names; null when git can't tell. */
function changedFiles() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // GitHub checks out the merge of the pull request into its base: the first parent is the base
  const merge = git('rev-parse', '--verify', '--quiet', 'HEAD^2');
  if (merge.error !== undefined || merge.status !== 0) return null;
  return filesOf(git('diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let started = Object.keys(LISTS);
  if (process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const files = changedFiles();
    if (files === null) process.stdout.write('::warning::mac-jobs cannot tell what this pull request changes, so every Mac job runs\n');
    else started = jobsFor(files);
  }
  const lines = Object.keys(LISTS).map((job) => `${job}=${started.includes(job)}\n`).join('');
  process.stdout.write(lines);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
}
