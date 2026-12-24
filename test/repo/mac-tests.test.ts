// Which CI job runs each test that only a Mac can run (or a volume that treats names as macOS's do). Linux skips them, so
// one that no job names would never run and nobody would see it: every file that asks test/helpers/mac-only.ts whether it
// can run stands in exactly one list here, and each job runs exactly its list, with IZZY_DS_REQUIRE_MAC_TESTS=1, which
// turns a skip into a failure.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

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
  'test/adapters/android/gradle.slow.test.ts': 2,
  'test/core/safe-fs.test.ts': 2,
  'test/lifecycle/apply-round16.test.ts': 1,
  'test/lifecycle/apply-round4.test.ts': 1,
  'test/lifecycle/codex2-c-twin.test.ts': 1,
  'test/lifecycle/finalize.test.ts': 1,
};

const SELF = 'test/repo/mac-tests.test.ts';
const tests = readdirSync('test', { recursive: true, encoding: 'utf8' }).map((f) => `test/${f.replaceAll('\\', '/')}`)
  .filter((f) => f.endsWith('.test.ts') && !f.startsWith('test/fixtures/') && f !== SELF && f !== 'test/helpers/mac-only.test.ts').sort();
const text = new Map(tests.map((f) => [f, readFileSync(f, 'utf8')]));
const jobs = (parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as { jobs: Record<string, { steps: { run?: string }[] }> }).jobs;

describe('the tests only a Mac can run', () => {
  it('each file that asks whether it can run on this host is in exactly one list', () => {
    const asks = tests.filter((f) => /from '[\w./-]*\/(?:mac-only|plutil)\.js'/.test(text.get(f)!));
    expect([...Object.values(JOBS).flat(), ...WAITS_FOR_192].sort()).toEqual(asks);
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
