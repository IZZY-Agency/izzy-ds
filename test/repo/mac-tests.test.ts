// Which CI job runs each test that only a Mac can run (or a volume that treats names as macOS's do). Linux skips them, so
// one that no job names would never run and nobody would see it: every file that asks test/helpers/mac-only.ts whether it
// can run stands in exactly one list here, and each job runs exactly its list, with IZZY_DS_REQUIRE_MAC_TESTS=1, which
// turns a skip into a failure.
import { existsSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { filesOfRepo } from '../helpers/repo-files.js';

const JOBS: Record<string, string[]> = {
  // needs nothing but a Mac, its Xcode and its volumes
  'macos-suites': [
    'test/scripts/build-native-ios.e2e.test.ts',
    'test/adapters/ios/install/pbxproj.test.ts',
    'test/adapters/ios/install/plist.test.ts',
    'test/adapters/ios/scan-generated.test.ts',
    'test/adapters/ios/source/placement.test.ts',
    'test/adapters/ios/tokens/package-build.e2e.test.ts',
    'test/adapters/ios/tokens/output.test.ts',
    'test/adapters/web/compiled-check.test.ts',
    'test/adapters/web/impeccable-run.test.ts',
    'test/adapters/web/tool-guard.test.ts',
    'test/build/run-build.test.ts',
    'test/cli/check.test.ts',
    'test/cli/project-root.test.ts',
    'test/core/glob.test.ts',
    'test/core/safe-fs.test.ts',
    'test/lifecycle/apply-round14.test.ts',
    'test/lifecycle/apply-round3.test.ts',
    'test/lifecycle/apply.test.ts',
    'test/lifecycle/codex-b-ownstate.test.ts',
    'test/lifecycle/codex2-b-ownstate.test.ts',
    'test/lifecycle/codex2-c-twin.test.ts',
    'test/lifecycle/codex3-c-artifact.test.ts',
    'test/lifecycle/finalize.test.ts',
    'test/lifecycle/ownership.test.ts',
    'test/lifecycle/record-digest.test.ts',
    'test/lifecycle/update.test.ts',
  ],
  // needs the built checker in native-dist/, and boots no simulator
  'ios-checker': [
    'test/adapters/ios/doctor-read-only.e2e.test.ts',
    'test/adapters/ios/install/install.e2e.test.ts',
    'test/adapters/ios/scan.e2e.test.ts',
    'test/adapters/ios/source/source.e2e.test.ts',
    'test/examples/ios-example.e2e.test.ts',
  ],
};
// Run by no job until GitHub's image is fixed (#192), each needing a booted simulator, which overloads that image: the
// whole rendered stage takes hours or loses the machine, and the tokens package's own tests, two short runs on a
// developer's Mac, are not to be relied on: 453 s in one run of ios-testkit (51474986245) and not ended within their 20
// minutes in another (51466846269), both 2026-12-24. A job that fails by chance would hold up a release.
const WAITS_FOR_192 = ['test/adapters/ios/rendered/rendered.e2e.test.ts', 'test/adapters/ios/tokens/package.e2e.test.ts'];
// One test of this file runs only off Linux (the screenshot units are not-run there). It needs the web job's browsers and
// IZZY_DS_SLOW_TESTS, and no Mac job has them, a Mac being the scarce machine: it runs on a developer's Mac only (#135).
const OFF_LINUX_WEB = 'test/adapters/web/run-rendered.slow.test.ts';
// Tests that skip themselves by a bare skip(), how many in each file: they need what a Mac's volume does not give (names
// kept apart, an inode used again) or a JDK, and Linux runs them.
const BARE_SKIPS: Record<string, number> = {
  'test/adapters/android/gradle.slow.test.ts': 3,
  'test/core/safe-fs.test.ts': 2,
  'test/lifecycle/apply-round16.test.ts': 1,
  'test/lifecycle/apply-round4.test.ts': 1,
  'test/lifecycle/codex2-c-twin.test.ts': 1,
  'test/lifecycle/finalize.test.ts': 1,
  'test/lifecycle/moved-link-rollback.test.ts': 2,
};

// Every other file under test/ that names the platform, and why none of its tests is one only a Mac runs. A gate can hide
// behind a variable or an imported function, where no line shows it: so naming the platform at all asks for a place here
// or above, and a module of helpers that names it asks too.
const NAMES_THE_PLATFORM: Record<string, string[]> = {
  'gives "darwin" (or uname\'s "Darwin") to what it tests, as the machine or the host that acts: a test input, on every system': [
    'test/adapters/android/check-edit.test.ts',
    'test/adapters/android/emulator.test.ts',
    'test/adapters/android/gradle.test.ts',
    'test/adapters/ios/adapter.test.ts',
    'test/adapters/ios/catalog/gate.test.ts',
    'test/adapters/ios/install/entry.test.ts',
    'test/adapters/ios/install/steps.test.ts',
    'test/adapters/ios/rendered/run-rendered.test.ts',
    'test/adapters/ios/source/check-edit.test.ts',
    'test/adapters/ios/source/edit-tools.test.ts',
    'test/adapters/ios/source/source-links.test.ts',
    'test/adapters/ios/source/support.ts',
    'test/adapters/ios/toolchain.test.ts',
    'test/check/format.test.ts',
    'test/check/graph.test.ts',
    'test/check/rendered-exceptions.test.ts',
    'test/check/rendered.test.ts',
    'test/check/run.test.ts',
    'test/cli/printed-plans-0-2.test.ts',
    'test/cli/web.test.ts',
    'test/lifecycle/user-dir.test.ts',
    'test/lifecycle/xcode-plan-refusal.test.ts',
    'test/scripts/build-native-ios-check.test.ts',
    'test/scripts/build-native-ios.test.ts',
  ],
  'hands this machine\'s own platform to what it tests, or fakes another: its tests run on Linux and on a Mac': [
    'test/check/attest-check.test.ts',
    'test/check/git-resolve.test.ts',
    'test/check/prepare.test.ts',
    'test/cli/printed-retry.test.ts',
    'test/cli/printed-review1.test.ts',
    'test/lifecycle/apply-round10.test.ts',
    'test/lifecycle/apply-round12.test.ts',
    'test/lifecycle/apply-round13.test.ts',
    'test/lifecycle/apply-round15.test.ts',
    'test/lifecycle/init.test.ts',
    'test/lifecycle/printed-quotes.test.ts',
    'test/lifecycle/rollback-leftovers.test.ts',
    'test/spec/allowlist.test.ts',
    'test/spec/integrity.test.ts',
  ],
  'runs a part on Linux alone, which the Linux jobs run': [
    'test/adapters/web/rendered-runs.slow.test.ts',
    'test/helpers/processes.ts',
    'test/lifecycle/init-web.e2e.slow.test.ts',
    'test/check/rendered-exceptions-names.test.ts',
    'test/lifecycle/trust.test.ts',
  ],
  'picks what a tool\'s flag or a download\'s folder is called on this system, and runs on each': [
    'test/adapters/android/gradle.slow.test.ts',
    'test/adapters/web/helpers.ts',
  ],
  'makes the gates of the Mac-only tests (or tests that), whose users the lists above hold': [
    'test/adapters/ios/install/plutil.ts',
    'test/adapters/ios/rendered/simulator.test.ts',
    'test/helpers/ios-simulator.ts',
    'test/helpers/mac-only.test.ts',
    'test/helpers/mac-only.ts',
  ],
};

const SELF = 'test/repo/mac-tests.test.ts';
const sources = new Map(filesOfRepo('test')
  .filter((f) => f.endsWith('.ts') && !f.startsWith('test/fixtures/') && f !== SELF).map((f) => [f, readFileSync(f, 'utf8')]));
const tests = [...sources.keys()].filter((f) => f.endsWith('.test.ts') && f !== 'test/helpers/mac-only.test.ts');
const text = sources;

// How a file names the platform: macOS by its name, process.platform however it is read, node:os's platform() and type(),
// or the helpers that make a Mac-only gate. A comparison of process.platform with win32 alone is taken out first: it skips
// or runs the same on Linux and on a Mac, so it can't hide a test that only a Mac runs.
const WIN32_ONLY = /\bprocess\.platform [!=]== 'win32'/g;
const NAMES = [
  /darwin/i,
  /\bprocess\.platform\b|\bprocess\[['"]platform['"]\]|\{[^}]*\bplatform\b[^}]*\}\s*=\s*process\b/,
  /\bplatform\(\)|\bos\.(?:platform|type)\b|import \{[^}]*\b(?:platform|type)\b[^}]*\} from '(?:node:)?os'/,
  /from '[\w./-]*\/(?:mac-only|plutil|ios-simulator)\.js'/,
];
const namesThePlatform = (source: string): boolean => NAMES.some((re) => re.test(source.replace(WIN32_ONLY, '')));
const placed = [...Object.values(JOBS).flat(), ...WAITS_FOR_192, OFF_LINUX_WEB, ...Object.values(NAMES_THE_PLATFORM).flat()];
/** The files that name the platform and stand in no list. */
const unplaced = (files: Map<string, string>) => [...files].filter(([f, s]) => namesThePlatform(s) && !placed.includes(f)).map(([f]) => f);
const jobs = (parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, { steps: { run?: string }[] }> }).jobs;

describe('the tests only a Mac can run', () => {
  it('each file that asks whether it can run on this host is in exactly one list', () => {
    const asks = tests.filter((f) => /from '[\w./-]*\/(?:mac-only|plutil)\.js'/.test(text.get(f)!));
    expect([...Object.values(JOBS).flat(), ...WAITS_FOR_192].sort()).toEqual(asks);
  });

  it('each file that names the platform stands in a list, or with its reason, once', () => {
    expect(unplaced(sources)).toEqual([]);
    expect(placed.filter((f) => !namesThePlatform(sources.get(f) ?? ''))).toEqual([]); // no entry outlives its reason
    expect(placed.filter((f, n) => placed.indexOf(f) !== n)).toEqual([]);
  });

  // test inputs: made-up files, whose gates the line by line test below does not see
  it.each([
    ['a variable and an imported function', "import { platform } from 'node:os';\nconst onlyHere = platform() === 'darwin';\ndescribe.runIf(onlyHere)('x', () => {});"],
    ['the os module and no name of macOS', "import os from 'node:os';\nconst here = os.type() !== 'Linux';\ndescribe.runIf(here)('x', () => {});"],
    ['a name taken out of process', "const { platform } = process;\nit.runIf(platform !== 'linux')('x', () => {});"],
  ])('a gate behind %s fails the inventory', (_how, source) => {
    expect(unplaced(new Map([...sources, ['test/made-up.test.ts', source]]))).toEqual(['test/made-up.test.ts']);
  });

  it('a comparison of process.platform with win32 alone asks for no place: it is the same on Linux and on a Mac', () => {
    expect(unplaced(new Map([['test/made-up.test.ts', "it.skipIf(process.platform === 'win32')('x', () => {});"]]))).toEqual([]);
    expect(unplaced(new Map([['test/made-up.test.ts', "const win = process.platform !== 'win32' && process.platform !== 'linux';"]]))).toEqual(['test/made-up.test.ts']);
  });

  it('no file has a gate of its own beside the helper', () => {
    const own: string[] = [];
    for (const f of tests) {
      for (const line of text.get(f)!.split('\n')) {
        const gate = /\b(?:runIf|skipIf)\(/.test(line) && /darwin|insensitive|\bfolds|skipIf\(process\.platform === 'linux'/i.test(line) && OFF_LINUX_WEB !== f;
        const constant = /^(?:export )?const \w+ = .*process\.platform [!=]== 'darwin'/.test(line);
        if ((gate || constant) && !/\b(?:canRun|onMac|oneName)\b/.test(line)) own.push(`${f}: ${line.trim()}`);
      }
    }
    expect(own).toEqual([]);
    const bare = Object.fromEntries(tests.map((f) => [f, text.get(f)!.match(/\b(?:ctx|context|t)\.skip\(/g)?.length ?? 0] as const).filter(([, n]) => n > 0));
    expect(bare).toEqual(BARE_SKIPS);
  });

  it.each(Object.entries(JOBS))('%s runs its list, whole, and fails where one of them could not run', (name, files) => {
    for (const f of files) expect(existsSync(f), f).toBe(true);
    const commands = jobs[name]!.steps.map((s) => s.run?.trim() ?? '').filter((r) => r.includes('IZZY_DS_REQUIRE_MAC_TESTS'));
    expect(commands).toEqual([`IZZY_DS_IOS_E2E=1 IZZY_DS_REQUIRE_MAC_TESTS=1 npx vitest run ${files.join(' ')}`]);
  });

  it('what waits for #192 is named by no job', () => {
    const all = JSON.stringify(jobs);
    for (const f of WAITS_FOR_192) expect(all).not.toContain(f);
  });
});
