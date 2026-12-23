// Plan 5 Task 14: the macOS jobs of ci.yml that run the iOS pieces, and release.yml's native-ios job. The Swift checker
// goes from job to job as a tar, because a zipped artifact comes back without its executable bit.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parseSync } from 'oxc-parser';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { catalogResolveCommand } from '../../src/adapters/ios/catalog/gate.js';
import { iosOptionsSchema, type IosOptions } from '../../src/adapters/ios/options.js';
import { PINNED_DEVELOPER_DIR } from '../../src/adapters/ios/toolchain.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { tempDir } from '../helpers/temp.js';

// imported by its address: the script is plain JavaScript, without types
const { LISTS, jobsFor, filesOf } = await import(pathToFileURL(path.resolve('scripts/mac-jobs.mjs')).href) as {
  LISTS: Record<string, string[]>; jobsFor: (files: string[]) => string[]; filesOf: (r: { error?: Error; status: number | null; stdout: string }) => string[] | null;
};

interface Step {
  id?: string; name?: string; uses?: string; run?: string; if?: unknown; with?: Record<string, unknown>;
  shell?: string; 'working-directory'?: string; 'continue-on-error'?: unknown;
}
interface Job {
  'runs-on'?: string; needs?: string | string[]; if?: unknown; env?: Record<string, string>; permissions?: unknown;
  'timeout-minutes'?: number; 'continue-on-error'?: unknown; steps: Step[];
}
const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}`, 'utf8')) as { jobs: Record<string, Job> };
const ci = workflow('ci.yml');
const example = JSON.parse(readFileSync('examples/izzy/.izzy-ds/config.json', 'utf8')) as { platforms: { ios: { options: unknown } } };
const options: IosOptions = iosOptionsSchema.parse(example.platforms.ios.options);

const BUILD = 'scripts/build-native-ios.sh --no-manifest';
const CHECK = 'scripts/build-native-ios.sh --check';
const TAR = 'COPYFILE_DISABLE=1 tar --format=ustar -cf native-ios.tar native-dist/ios';
const IOS_JOBS = ['ios-checker', 'ios-testkit', 'macos-suites'];

const needs = (job: Job) => (Array.isArray(job.needs) ? job.needs : job.needs === undefined ? [] : [job.needs]);
const runs = (job: Job) => job.steps.flatMap((s) => (s.run === undefined ? [] : [s.run.trim()]));
/** The index of the one step that matches; a second match would make the order below say nothing. */
function at(job: Job, what: string, match: (s: Step) => boolean): number {
  const found = job.steps.flatMap((s, i) => (match(s) ? [i] : []));
  expect(found, what).toHaveLength(1);
  return found[0]!;
}
const runAt = (job: Job, run: string) => at(job, run, (s) => s.run?.trim() === run);
const useAt = (job: Job, uses: string) => at(job, uses, (s) => s.uses === uses);
function inOrder(places: number[]): void {
  expect(places).toEqual([...places].sort((a, b) => a - b));
}

function expectBuildsTheChecker(job: Job): void {
  const upload = useAt(job, ACTION_PINS.uploadArtifact.uses);
  inOrder([
    runAt(job, 'scripts/build-native-ios.sh --no-manifest'),
    at(job, 'the lipo check', (s) => s.run?.includes('lipo -archs native-dist/ios/izzy-ds-swift-check') === true),
    runAt(job, TAR),
    upload,
  ]);
  expect(job.steps[upload]!.with).toEqual({ path: 'native-ios.tar', archive: false, 'if-no-files-found': 'error' });
}

/** Every file of this repository that `entries` load at run time, through relative imports and re-exports. */
function importGraph(entries: string[]): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    const { module, errors } = parseSync(file, readFileSync(file, 'utf8'));
    expect(errors, file).toEqual([]);
    expect(module.dynamicImports, `${file}: an import() is not followed`).toEqual([]);
    const names = [
      ...module.staticImports.filter((i) => i.entries.length === 0 || i.entries.some((e) => !e.isType)).map((i) => i.moduleRequest.value),
      ...module.staticExports.flatMap((x) => x.entries).filter((e) => e.moduleRequest !== null && !e.isType).map((e) => e.moduleRequest!.value),
    ];
    for (const name of names.filter((n) => n.startsWith('.'))) {
      const target = path.posix.join(path.posix.dirname(file), name);
      visit(existsSync(target) ? target : target.replace(/\.js$/, '.ts'));
    }
  };
  entries.forEach(visit);
  return [...seen].sort();
}

describe("ci.yml's macOS jobs", () => {
  it.each(IOS_JOBS)('%s runs on the pinned Xcode with a limit, and nothing skips it or hides its failure', (name) => {
    const job = ci.jobs[name]!;
    expect(job).toBeDefined();
    expect(job['runs-on']).toBe('xcode-27');
    expect(typeof job['timeout-minutes']).toBe('number');
    expect(job.env?.DEVELOPER_DIR).toBe(PINNED_DEVELOPER_DIR);
    expect(job).not.toHaveProperty('permissions');
    // a job with a list of files may be skipped on a pull request; the mac-jobs tests below hold that condition
    if (!(name in LISTS)) expect(job.if).toBeUndefined();
    expect(job['continue-on-error']).toBeUndefined();
    expect(job.steps[0]).toEqual({ uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } });
    expect(job.steps[1]).toEqual({ run: 'xcodebuild -version' });
    for (const step of job.steps) {
      expect(step['continue-on-error']).toBeUndefined();
      expect(step.shell).toBeUndefined();
      expect(step.if).toBeUndefined();
      if (step.uses?.startsWith('actions/setup-node@')) expect(step).toEqual({ uses: ACTION_PINS.setupNode.uses, with: { 'node-version-file': '.nvmrc', cache: 'npm' } });
    }
  });

  it('ios-checker tests the checker, builds it for both architectures and hands it on as a tar', () => {
    const job = ci.jobs['ios-checker']!;
    expectBuildsTheChecker(job);
    expect(runAt(job, 'swift test --package-path native/ios/IzzyDSSwiftCheck')).toBeLessThan(runAt(job, 'scripts/build-native-ios.sh --no-manifest'));
  });

  // plan note 2026-12-08, finding B12: npm's packing and installing must leave the checker runnable
  it('ios-checker packs the kit with what the tar holds, installs it elsewhere and runs the installed checker', () => {
    const job = ci.jobs['ios-checker']!;
    const smokeAt = at(job, 'the smoke test', (s) => s.run?.includes('--ignore-scripts') === true);
    inOrder([
      useAt(job, ACTION_PINS.uploadArtifact.uses),
      runAt(job, 'npm ci'),
      runAt(job, 'npm run build'),
      // as the release does: an archive the release would refuse fails here and not on a tag
      runAt(job, 'mkdir native-staging && mv native-ios.tar native-staging/ && rm -r native-dist'),
      runAt(job, 'node scripts/unpack-native.mjs native-staging ios'),
      runAt(job, CHECK),
      runAt(job, 'node scripts/write-native-manifest.mjs'),
      runAt(job, 'node scripts/write-native-manifest.mjs --check'),
      runAt(job, 'mkdir "$RUNNER_TEMP/package" && npm pack --pack-destination "$RUNNER_TEMP/package"'),
      smokeAt,
      runAt(job, 'IZZY_DS_INSTALLED_PACKAGE="$RUNNER_TEMP/smoke/node_modules/izzy-ds" npx vitest run test/repo/installed-package.test.ts'),
      // the example's own check, among the suites, never fetches: its SwiftLint and packages are resolved as its workflow does
      runAt(job, 'swift package --package-path examples/izzy/.izzy-ds/ios/tools resolve'),
      runAt(job, catalogResolveCommand(options, { pinnedOnly: true })),
      at(job, 'the suites', (s) => s.run?.includes('IZZY_DS_REQUIRE_MAC_TESTS') === true),
    ]);
    expect(job.steps[runAt(job, catalogResolveCommand(options, { pinnedOnly: true }))]!['working-directory']).toBe('examples/izzy');
  });

  // The smoke step as GitHub runs it (`bash -e`: no step has a shell of its own, see above), with stand-ins for its tools
  // (test inputs) that write down each call; `fails` ends with 1.
  function smoke(script: string, fails = ''): { status: number | null; calls: string[] } {
    const dir = realpathSync(tempDir('izzy-ds-smoke-step-'));
    const [bin, temp] = [path.join(dir, 'bin'), path.join(dir, 'temp')];
    const log = path.join(dir, 'calls');
    for (const d of [bin, path.join(temp, 'package')]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(temp, 'package/izzy-ds-0.0.0.tgz'), 'test input');
    writeFileSync(log, '');
    const checker = `${temp}/smoke/node_modules/izzy-ds/native-dist/ios/izzy-ds-swift-check`;
    const installs = `mkdir -p "$(dirname '${checker}')" && : > '${checker}' && chmod ${fails === 'the executable bit' ? '644' : '755'} '${checker}'`;
    for (const tool of ['npm', 'codesign', 'arch']) {
      writeFileSync(path.join(bin, tool), `#!/bin/sh\ncall="${tool} $*"\necho "$call" >> '${log}'\ncase "$call" in "${fails || 'nothing'}"*) exit 1 ;; esac\n${tool === 'npm' ? installs : ':'}\n`, { mode: 0o755 });
    }
    const r = spawnSync('bash', ['-e', '-c', script], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: temp } });
    return { status: r.status, calls: readFileSync(log, 'utf8').trim().split('\n').map((l) => l.replaceAll(temp, '$RUNNER_TEMP')) };
  }
  const smokeStep = () => ci.jobs['ios-checker']!.steps.find((s) => s.run?.includes('--ignore-scripts'))!.run!;
  const INSTALLED = '$RUNNER_TEMP/smoke/node_modules/izzy-ds/native-dist/ios/izzy-ds-swift-check';
  const CALLS = [
    'npm install --prefix $RUNNER_TEMP/smoke --ignore-scripts --no-audit --no-fund $RUNNER_TEMP/package/izzy-ds-0.0.0.tgz',
    // the linker signs only the arm64 half, the one macOS refuses to run unsigned
    `codesign --verify --architecture arm64 ${INSTALLED}`,
    // both halves run: the image is arm64 with Rosetta, so the Intel one runs translated, not on an Intel Mac
    `arch -arm64 ${INSTALLED} --version`,
    `arch -x86_64 ${INSTALLED} --version`,
  ];
  describe.skipIf(process.platform === 'win32')("ios-checker's smoke step", () => {
    it('installs the packed tarball, verifies the installed checker and starts both its halves', () => {
      expect(smoke(smokeStep())).toEqual({ status: 0, calls: CALLS });
    });
    it.each([
      ['npm install', 1], ['the executable bit', 1], ['codesign', 2], ['arch -arm64', 3], ['arch -x86_64', 4],
    ])('a failure of %s ends the step', (fails, calls) => {
      const r = smoke(smokeStep(), fails);
      expect(r.status).not.toBe(0);
      expect(r.calls).toEqual(CALLS.slice(0, calls));
    });
    it.each<[string, (t: string) => string]>([
      ['the Intel start commented out', (t) => t.replace('arch -x86_64', '# arch -x86_64')],
      ['an early exit 0', (t) => t.replace('test -x', 'exit 0\ntest -x')],
      ["the repository's checker in place of the installed one", (t) => t.replace(/checker=.*/, 'checker="native-dist/ios/izzy-ds-swift-check"; mkdir -p native-dist/ios; : > "$checker"; chmod 755 "$checker"')],
    ])('the check above refuses %s', (_name, mutate) => {
      const mutant = mutate(smokeStep());
      expect(mutant).not.toBe(smokeStep());
      expect(smoke(mutant)).not.toEqual({ status: 0, calls: CALLS });
    });
    it.each(['codesign', 'arch -arm64', 'arch -x86_64'])('the check above refuses a failure of %s that is swallowed', (tool) => {
      const mutant = smokeStep().split('\n').map((l) => (l.trim().startsWith(tool) ? `${l} || true` : l)).join('\n');
      expect(mutant).not.toBe(smokeStep());
      expect(smoke(mutant, tool).status).toBe(0); // so the test of that failure fails on this mutant
    });
  });

  it('ios-testkit tests the kit on the pinned simulator and builds its runner', () => {
    const job = ci.jobs['ios-testkit']!;
    const { device, runtime } = options.simulator;
    const destination = `-destination 'platform=iOS Simulator,name=${device},OS=${runtime.replace('iOS ', '')}'`;
    inOrder([
      runAt(job, `xcodebuild test -scheme IzzyDSTestKit-Package ${destination}`),
      runAt(job, `xcodebuild build-for-testing -project Runner/IzzyDSRunner.xcodeproj -scheme IzzyDSRunner ${destination}`),
    ]);
    for (const step of job.steps.filter((s) => s.run?.startsWith('xcodebuild ') && s.run !== 'xcodebuild -version')) expect(step['working-directory']).toBe('native/ios/IzzyDSTestKit');
  });

  // mac-tests.test.ts holds the lists of files
  it('macos-suites runs its Mac-only tests on a built kit and waits for no other job', () => {
    const job = ci.jobs['macos-suites']!;
    expect(needs(job)).toEqual([]);
    expect(runs(job).slice(1)).toEqual(['npm ci', 'npm run build', expect.stringMatching(/^IZZY_DS_IOS_E2E=1 IZZY_DS_REQUIRE_MAC_TESTS=1 npx vitest run test\//)]);
  });
});

describe("release.yml's native-ios job", () => {
  const release = workflow('release.yml');
  const native = release.jobs['native-ios'] ?? { steps: [] };
  const pack = release.jobs.pack!;

  it('needs verify, may only read, and builds on the same pinned Xcode with the same limit as ios-checker', () => {
    expect(needs(native)).toEqual(['verify']);
    expect(native.permissions).toEqual({ contents: 'read' });
    expect(native['runs-on']).toBe('xcode-27');
    expect(native.env).toEqual({ DEVELOPER_DIR: PINNED_DEVELOPER_DIR });
    expect(native['timeout-minutes']).toBe(ci.jobs['ios-checker']!['timeout-minutes']);
  });

  it("can't publish: no environment, no identity token, no npm publish", () => {
    expect(native.steps).not.toEqual([]);
    expect(native).not.toHaveProperty('environment');
    expect(JSON.stringify(native)).not.toMatch(/id-token|npm publish/);
  });

  // release.test.ts holds what the verification runs, and that pack compares its digest with what it unpacked
  it('only checks out, builds, verifies the checker on macOS, archives and uploads', () => {
    expect(native.steps.map((s) => s.uses ?? (s.id === undefined ? s.run : s.id))).toEqual([ACTION_PINS.checkout.uses, 'xcodebuild -version', BUILD, 'checker', TAR, ACTION_PINS.uploadArtifact.uses]);
    expect(native.steps[0]!.with).toEqual({ 'persist-credentials': false });
    expect(native.steps.at(-1)!.with).toEqual({ path: 'native-ios.tar', archive: false, 'if-no-files-found': 'error' });
    for (const run of [BUILD, TAR]) expect(runs(ci.jobs['ios-checker']!)).toContain(run);
  });

  it('has no condition and nothing that may fail, on the job or a step', () => {
    expect(native.steps).not.toEqual([]);
    for (const s of [native, ...native.steps]) {
      expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
      expect(s).not.toHaveProperty('shell');
    }
  });

  it('is waited for by pack, which checks the payload as ios-checker does', () => {
    expect(needs(pack)).toContain('native-ios');
    expect(runs(pack)).toContain(CHECK);
    expect(JSON.stringify(release.jobs.publish)).not.toMatch(/native-ios/);
  });
});

// A Mac is scarce (on 2026-12-23 GitHub never started 25 of 38 jobs on xcode-27), so a pull request asks for one only when
// a file the job reads changed. ios-checker and macos-suites have no list: the tests they run reach most of src/, and 24 or
// more of the last 30 merged pull requests would have started each; ios-testkit, 20.
describe("ci.yml's mac-jobs job", () => {
  const decide = ci.jobs['mac-jobs'] ?? { steps: [] };

  it("decides on Ubuntu, from the pull request's merge commit and its base, with nothing installed", () => {
    expect(decide['runs-on']).toBe('ubuntu-24.04');
    expect(typeof decide['timeout-minutes']).toBe('number');
    expect(needs(decide)).toEqual([]);
    expect(decide.if).toBeUndefined();
    expect(decide.steps).toEqual([
      { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false, 'fetch-depth': 2 } },
      { id: 'jobs', run: 'node scripts/mac-jobs.mjs' },
    ]);
  });

  it('gives one output for each job with a list, and each of those jobs is skipped only on a plain false', () => {
    expect(Object.keys(LISTS)).toEqual(['ios-testkit']);
    expect((decide as { outputs?: unknown }).outputs).toEqual(Object.fromEntries(Object.keys(LISTS).map((n) => [n, `\${{ steps.jobs.outputs.${n} }}`])));
    for (const name of Object.keys(LISTS)) {
      expect(needs(ci.jobs[name]!)).toEqual(['mac-jobs']);
      // !cancelled(): the job runs although mac-jobs failed; an empty output is not 'false'
      expect(ci.jobs[name]!.if).toBe(`\${{ !cancelled() && (needs.mac-jobs.result != 'success' || needs.mac-jobs.outputs.${name} != 'false') }}`);
    }
  });

  // GitHub's expression read as JavaScript: the operators it uses here mean the same in both for strings and booleans
  it.each([
    ['decided that it is not needed', 'success', 'false', false, false],
    ['decided that it is needed', 'success', 'true', false, true],
    ['decided, then failed (its clean-up, say)', 'failure', 'false', false, true],
    ['was skipped, with no decision', 'skipped', '', false, true],
    ['ended well with no decision', 'success', '', false, true],
    ['never started', 'cancelled', '', false, true],
    ['decided, and the whole run was cancelled', 'success', 'true', true, false],
  ])('mac-jobs %s: the jobs follow', (_what, result, output, cancelled, starts) => {
    for (const name of Object.keys(LISTS)) {
      const text = String(ci.jobs[name]!.if).replace(/^\$\{\{(.*)\}\}$/, '$1')
        .replaceAll('cancelled()', String(cancelled)).replaceAll('needs.mac-jobs.result', JSON.stringify(result)).replaceAll(`needs.mac-jobs.outputs.${name}`, JSON.stringify(output));
      expect(text).not.toContain('needs.');
      expect(runInNewContext(text), name).toBe(starts);
    }
  });

  it('ci.yml also runs on main, every night and by hand', () => {
    const on = (parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as { on: Record<string, unknown> }).on;
    expect(Object.keys(on).sort()).toEqual(['pull_request', 'push', 'schedule', 'workflow_dispatch']);
  });

  it('every entry of a list exists, and each file a job names is on its list', () => {
    for (const [name, list] of Object.entries(LISTS)) {
      for (const entry of list) expect(existsSync(entry), entry).toBe(true);
      const text = ci.jobs[name]!.steps.map((s) => `${s.run ?? ''} ${s['working-directory'] ?? ''} ${String(s.with?.['node-version-file'] ?? '')}`).join('\n');
      const named = [...new Set(text.match(/\.nvmrc|(?:scripts|native|test|src)\/[\w./-]+/g) ?? [])].filter((f) => existsSync(f));
      expect(named.length, name).toBeGreaterThan(0);
      for (const f of named) expect(jobsFor([statSync(f).isDirectory() ? `${f}/any` : f]), f).toContain(name);
    }
  });

  // by the imports (a type import is erased), not by eye
  it('a list holds every source file its job loads through vitest and its scripts', () => {
    const setup = [...(/setupFiles: \[(.*?)\]/.exec(readFileSync('vitest.config.ts', 'utf8'))?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(setup).not.toEqual([]);
    for (const name of Object.keys(LISTS)) {
      const named = runs(ci.jobs[name]!).join('\n').match(/(?:scripts|test)\/[\w./-]+\.(?:mjs|ts)\b/g) ?? [];
      const loaded = importGraph([...new Set(named), 'vitest.config.ts', ...setup]);
      expect(loaded.length, name).toBeGreaterThan(10);
      expect([...loaded, 'tsconfig.json'].filter((f) => !jobsFor([f]).includes(name)), name).toEqual([]);
    }
  });

  it.each([
    ["the checker's sources", ['native/ios/IzzyDSSwiftCheck/Package.swift'], ['ios-testkit']],
    ['the test kit', ['native/ios/IzzyDSTestKit/Package.swift'], ['ios-testkit']],
    ['a workflow', ['.github/workflows/web.yml'], ['ios-testkit']],
    ['the lock file among others', ['docs/a.md', 'package-lock.json'], ['ios-testkit']],
    ['the lists themselves', ['scripts/mac-jobs.mjs'], ['ios-testkit']],
    ['what writes the tokens package', ['src/tokens/resolve.ts'], ['ios-testkit']],
    ["the test runner's configuration", ['vitest.config.ts'], ['ios-testkit']],
    ['documentation and the web adapter', ['docs/releasing.md', 'src/adapters/web/index.ts'], []],
    ['names that only begin like a listed one', ['native/ios-old/a.swift', 'package.json.md'], []],
  ])('a change of %s starts the right jobs', (_name, files, jobs) => {
    expect(jobsFor(files)).toEqual(jobs);
  });

  // ---- the script itself, on the merge commit GitHub checks out for a pull request (test input) ----
  const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_')));
  const git = (root: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=test input', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, env, encoding: 'utf8' });
  const put = (root: string, rel: string) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), 'test input\n'); };
  function merged(change: (root: string) => void): string {
    const root = tempDir('izzy-ds-mac-jobs-');
    git(root, 'init', '-q', '-b', 'main');
    for (const f of ['docs/a.md', 'native/ios/kit.swift']) put(root, f);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'base');
    git(root, 'checkout', '-q', '-b', 'pr');
    change(root);
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '--allow-empty', '-m', 'change');
    git(root, 'checkout', '-q', 'main');
    put(root, 'native/ios/only-on-main.swift'); // main moved on meanwhile: not the pull request's change
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'main moved');
    git(root, '-c', 'merge.directoryRenames=false', 'merge', '-q', '--no-ff', '-m', 'merge', 'pr');
    return root;
  }
  function decision(root: string, event = 'pull_request') {
    const output = path.join(tempDir('izzy-ds-mac-jobs-out-'), 'output');
    writeFileSync(output, '');
    const r = spawnSync(process.execPath, [path.resolve('scripts/mac-jobs.mjs')], { cwd: root, env: { ...env, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output }, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    return { out: readFileSync(output, 'utf8').trim().split('\n').sort(), log: r.stdout };
  }
  const ALL = ['ios-testkit=true'];
  const NONE = ['ios-testkit=false'];

  it('a pull request that changed no listed file starts none, whatever main changed meanwhile', () => {
    expect(decision(merged((r) => put(r, 'docs/b.md'))).out).toEqual(NONE);
  });
  it('an added, a removed and a moved-away file count', () => {
    expect(decision(merged((r) => put(r, 'native/ios/new.swift'))).out).toEqual(ALL);
    expect(decision(merged((r) => rmSync(path.join(r, 'native/ios/kit.swift')))).out).toEqual(ALL);
    expect(decision(merged((r) => renameSync(path.join(r, 'native/ios/kit.swift'), path.join(r, 'docs/kit.swift')))).out).toEqual(ALL);
  });
  it.each(['push', 'schedule', 'workflow_dispatch', ''])('on the event %j all run, whatever changed', (event) => {
    expect(decision(merged((r) => put(r, 'docs/b.md')), event).out).toEqual(ALL);
  });
  // spawnSync gives status 0 and an error together when the output is longer than its buffer: the list is cut there
  it.each([
    ['a complete list', { status: 0, stdout: 'docs/a.md\0docs/b \u00e9.md\0' }, ['docs/a.md', 'docs/b \u00e9.md']],
    ['an error beside status 0', { error: new Error('spawnSync git ENOBUFS'), status: 0, stdout: 'docs/a.md\0' }, null],
    ['a failed git', { status: 128, stdout: 'docs/a.md\0' }, null],
    ['a git ended by a signal', { status: null, stdout: 'docs/a.md\0' }, null],
    ['a list cut inside a name', { status: 0, stdout: 'docs/a.md\0docs/b' }, null],
    ['no file', { status: 0, stdout: '' }, null],
  ])('reads what git printed: %s', (_what, r, files) => {
    expect(filesOf(r)).toEqual(files);
  });
  it('when it cannot tell, all run and the log says so: no repository, no merge commit, no changed file', () => {
    const plain = merged((r) => put(r, 'docs/b.md'));
    git(plain, 'checkout', '-q', 'pr');
    for (const root of [tempDir('izzy-ds-mac-jobs-none-'), plain, merged(() => undefined)]) {
      const r = decision(root);
      expect(r.out).toEqual(ALL);
      expect(r.log).toContain('::warning::');
    }
  });
});
