// Plan 6 Task 27: the Android pieces the package ships (native/android: two detekt rules JARs and the Gradle test kit)
// are built and tested by ci.yml's `android-native` and `android-kit` jobs, and built for the package by release.yml's
// `native-android` job. The contract every native job of the release meets is test/repo/release.test.ts; what is held here is Android's
// own: the JDK, no cache in a release build, and that ci.yml runs the very commands the release will run.
// One describe per job: another Android job of ci.yml gets a describe of its own.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { androidOptionsSchema } from '../../src/adapters/android/options.js';
import { ANDROID_ACTION_PINS, KVM_STEP } from '../../src/adapters/android/workflow.js';
import { ACTION_PINS } from '../../src/lifecycle/ci/pins.js';
import { CHOOSE_MS, COLLECT_MS, LOST_COPIES_MS } from '../helpers/lost-copies.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

interface Step { id?: string; name?: string; uses?: string; run?: string; if?: unknown; with?: Record<string, unknown>; env?: Record<string, unknown> }
interface Job { env?: Record<string, unknown>; needs?: string | string[]; 'runs-on'?: string; permissions?: unknown; environment?: unknown; 'timeout-minutes'?: number; steps?: Step[] }
const workflow = (name: string) => parse(readFileSync(`.github/workflows/${name}`, 'utf8')) as { jobs: Record<string, Job> };
const ci = workflow('ci.yml');
const release = workflow('release.yml');
const compat = JSON.parse(readFileSync('compat.json', 'utf8')) as { tools: Record<string, string> };

/** The job, or an empty one, so that a missing job fails each test and not the whole file. */
const job = (wf: { jobs: Record<string, Job> }, id: string): Job => wf.jobs[id] ?? {};
const runs = (j: Job) => (j.steps ?? []).flatMap((s) => (s.run === undefined ? [] : [s.run.trim()]));
const uses = (j: Job) => (j.steps ?? []).flatMap((s) => (s.uses === undefined ? [] : [s.uses]));
const withOf = (j: Job, pin: string) => (j.steps ?? []).find((s) => s.uses === pin)?.with;

// gradle/actions is one repository at one commit: wrapper-validation is pinned where setup-gradle is
const WRAPPER_VALIDATION = ANDROID_ACTION_PINS.setupGradle.uses.replace('/setup-gradle@', '/wrapper-validation@');
// v7.0.2, the action release.yml's pack job uploads with
const UPLOAD = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9';
// v6.1.0 (MIT): restore and save are one repository at one commit
const RESTORE = 'actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
const SAVE = 'actions/cache/save@55cc8345863c7cc4c66a329aec7e433d2d1c52a9';
const OURS = [RESTORE, SAVE];
// The one condition of the jobs' own that a step may have, on the save: a push to main, and a key that had no entry. It names
// no status function, so GitHub adds success(): a failed job saves nothing
const SAVES = "github.event_name == 'push' && github.ref == 'refs/heads/main' && steps.downloads.outputs.cache-hit != 'true'";
// Gradle's own retry of a failed download (never of a test), more patient than its 3 tries: 6, over 62 seconds
const RETRY = '-Dorg.gradle.internal.repository.max.tentatives=6 -Dorg.gradle.internal.repository.initial.backoff=2000';
const BUILD = 'node scripts/build-native-android.mjs --no-manifest';
const KIT_FIXTURE_TEST = 'native/android/kit/src/test/kotlin/agency/izzy/ds/gradle/KitFixtureTest.kt';
const CHECK = 'node scripts/build-native-android.mjs --check';
const ARCHIVE = 'tar --format=ustar -cf native-android.tar native-dist/android';

/** The tracked files that a pattern of hashFiles matches (`**` is any depth, `*` one name). */
const tracked = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).stdout.split('\0').filter(Boolean);
const matching = (pattern: string) => {
  const re = new RegExp(`^${pattern.split('**/').map((p) => p.replace(/[.+()]/g, '\\$&').replaceAll('*', '[^/]*')).join('(?:.*/)?')}$`);
  return tracked.filter((f) => re.test(f));
};
const KIT_TESTS = 'native/android/gradlew -p native/android/kit test';
const SLOW_SUITES = ['test/adapters/android/gradle.slow.test.ts', 'test/adapters/android/install.real.slow.test.ts'];
const SLOW = `IZZY_DS_SLOW_TESTS=1 npx vitest run ${SLOW_SUITES.join(' ')}`;
/** What the package ships builds with (the kit's own tests and their fixtures apart), and the Compose example. */
const SHIPPED = /^native\/android\/(?!kit\/src\/)/;
const EXAMPLE = /^examples\/izzy\/(?:\.izzy-ds\/)?android\//;
const ROBOLECTRIC_SDK = 'native/android/kit/src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt';
const RUNTIME = 'scripts/fetch-robolectric-runtime.sh';
const EXTERNAL = 'native/android/external-tools.json';
const DOWNLOADS = ['~/.gradle/caches/modules-2', '~/.gradle/wrapper', '~/.m2/repository/org/robolectric'];

// Issue #194: what a run of these jobs downloads is kept from one run to the next, by one step per job. `builds` are the
// folders whose Gradle files the job's builds read, `tests` the tests it runs that may name versions of their own.
describe.each([
  { id: 'android-kit', folders: ['native/android/kit/build/testkit/caches/modules-2'], builds: [/^native\/android\/(?:kit|gradle\/wrapper)\//], tests: ['native/android/kit/src/test/kotlin/'], others: [] },
  { id: 'android-native', folders: ['~/.cache/izzy-ds/tools'], builds: [SHIPPED, EXAMPLE, /^test\/fixtures\/android\/(?:install-app|install-app-groovy|multi-brand)\//], tests: ['test/integration/android/', ...SLOW_SUITES], others: [EXTERNAL] },
  { id: 'android-example', folders: ['~/.cache/izzy-ds/tools'], builds: [SHIPPED, EXAMPLE], tests: ['test/integration/android/kit-emulator-contract.int.test.ts'], others: [EXTERNAL] },
])("ci.yml's $id job keeps its downloads", ({ id, folders, builds, tests, others }) => {
  const steps = job(ci, id).steps ?? [];
  const caches = steps.filter((s) => s.uses?.startsWith('actions/cache'));
  const step = caches[0];
  const key = String(step?.with?.key);
  const patterns = [...key.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
  const hashed = new Set(patterns.flatMap(matching));

  it('in one cache of its own, restored before any command', () => {
    expect(caches.map((s) => s.uses)).toEqual(OURS);
    // at the commit of the installed workflow's cache step (#200): one action repository, updated together
    for (const c of caches) expect(c.uses?.split('@')[1]).toBe(ANDROID_ACTION_PINS.cache.uses.split('@')[1]);
    expect(step?.id).toBe('downloads');
    expect(step).not.toHaveProperty('if');
    expect(Object.keys(step!.with!).sort()).toEqual(['key', 'path', 'restore-keys']);
    expect(steps.indexOf(step!)).toBeLessThan(steps.findIndex((s) => s.run !== undefined));
    // never the enhanced cache, which is proprietary: with cache-disabled the action loads no cache at all
    expect(withOf(job(ci, id), ANDROID_ACTION_PINS.setupGradle.uses)).toEqual({ 'cache-disabled': true });
  });

  // what a pull request saved would push main's entry out of the repository's room
  it('saved as the last step, under the restored key, by a green push to main that had no entry for it', () => {
    const save = steps.at(-1)!;
    expect(save).toEqual({ if: SAVES, uses: SAVE, with: { path: step?.with?.path, key: '${{ steps.downloads.outputs.cache-primary-key }}' } });
  });

  it("holds the folders the job fills: Gradle's, the wrapper's, Robolectric's, and izzy-ds's tools or the kit tests' Gradle home", () => {
    expect(String(step?.with?.path).trim().split('\n').sort()).toEqual([...DOWNLOADS, ...folders].sort());
  });

  it("has a key of the job's own, and a changed key starts from the job's last entry", () => {
    expect(key).toMatch(new RegExp(`^${id}-\\$\\{\\{ hashFiles\\([^)]*\\) \\}\\}$`));
    expect(step?.with?.['restore-keys']).toBe(`${id}-`);
    // a restore key is a prefix: another job's key that begins with it would give this job that job's entry
    expect(Object.keys(ci.jobs).filter((other) => other.startsWith(`${id}-`))).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('ends with a list of what this run downloaded beside it, which a green job on a full cache leaves empty', () => {
    const last = steps.at(-2)!;
    expect(last.name).toBe('What this run downloaded beside what the cache held');
    const NOTHING = 'Robolectric fetched 0 runtimes itself\ndownloaded in this run: 0 files\n';
    const root = tempDir('izzy-ds-downloads-');
    const cwd = path.join(root, 'repo');
    const file = (name: string, time: number) => {
      mkdirSync(path.dirname(name), { recursive: true });
      writeFileSync(name, ''); // test input
      utimesSync(name, time, time);
    };
    // in every folder the cache holds: one file it restored, with the time of an earlier run, and one of this run
    const held = String(step?.with?.path).trim().split('\n').map((p) => (p.startsWith('~/') ? path.join(root, p.slice(2)) : path.join(cwd, p)));
    file(path.join(cwd, '.nvmrc'), 2000);
    const run = () => spawnSync('bash', ['-e', '-c', last.run!], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root } });
    expect(run()).toMatchObject({ status: 0, stdout: NOTHING }); // no such folder: it only reports
    for (const dir of held) file(path.join(dir, 'a/old.jar'), 1000);
    expect(run()).toMatchObject({ status: 0, stdout: NOTHING });
    for (const dir of held) file(path.join(dir, 'a/new.jar'), 3000);
    const { status, stdout } = run();
    expect(status).toBe(0);
    expect(stdout).toContain(`downloaded in this run: ${held.length} files\n`);
    for (const dir of held) expect(stdout).toContain(path.basename(path.dirname(dir)));
    // Robolectric leaves the published checksum beside a JAR it fetched, the script doesn't: a runtime the script doesn't name shows
    expect(stdout).toContain('Robolectric fetched 0 runtimes itself\n');
    const robolectric = path.join(root, '.m2/repository/org/robolectric/android-all-instrumented');
    file(path.join(robolectric, 'old/old.jar.sha512'), 1000);
    file(path.join(robolectric, 'new/new.jar.sha512'), 3000);
    const own = run();
    expect(own.status).toBe(0);
    expect(own.stdout).toMatch(/^Robolectric fetched 1 runtimes itself$/m);
    expect(own.stdout).toMatch(new RegExp(`^::warning::${RUNTIME} doesn't name a runtime that Robolectric fetched itself, in one try: new\\.jar$`, 'm'));
  });

  it("fetches Robolectric's runtime as its first command, before any test can start Robolectric", () => {
    expect(steps.find((s) => s.run !== undefined)).toEqual({ run: RUNTIME });
  });

  it('hashes the files that decide what this job downloads, those only, and no pattern that matches nothing', () => {
    expect(patterns.filter((p) => matching(p).length === 0)).toEqual([]);
    const gradle = tracked.filter((f) => builds.some((b) => b.test(f)) && /(?:^|\/)(?:gradle-wrapper\.properties|libs\.versions\.toml|[^/]+\.gradle(?:\.kts)?)$/.test(f));
    for (const b of builds) expect(gradle.some((f) => b.test(f)), String(b)).toBe(true);
    // the tests that write builds of their own name versions too
    const versions = /version \\?"\d|"\d+\.\d+\.\d+\\?"|[\w.-]+:[\w.-]+:\d+\.\d/;
    const own = tracked.filter((f) => tests.some((t) => f.startsWith(t)) && versions.test(readFileSync(f, 'utf8')));
    expect([...hashed].sort()).toEqual([...new Set([...gradle, ...own, ...others, ROBOLECTRIC_SDK, RUNTIME])].sort());
    expect(readFileSync(ROBOLECTRIC_SDK, 'utf8')).toMatch(/DEFAULT_ROBOLECTRIC_SDK = \d+/);
  });
});

// Robolectric fetches its Android runtime itself, in one try, while the tests start. The script does it before them, with
// retries, into the folder where Robolectric looks first (MavenArtifactFetcher 4.17: a JAR that is there is not fetched, and
// neither its POM nor its checksum is read).
describe("Robolectric's Android runtime", () => {
  const script = existsSync(RUNTIME) ? readFileSync(RUNTIME, 'utf8') : '';
  const value = (name: string) => new RegExp(`^${name}=(\\S+)$`, 'm').exec(script)?.[1];
  const CENTRAL = 'https://repo1.maven.org/maven2';

  // the name of the JAR follows from these two (DefaultSdkProvider.java of that version): after a change of one of them, the
  // new name and its sha512 belong in the script
  it('is named for the Robolectric version and the SDK level that the kit and the tests use', () => {
    const all = (files: string[], re: RegExp) => files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(re)].map((m) => m[1]!));
    const catalogs = tracked.filter((f) => f.endsWith('.toml'));
    const code = tracked.filter((f) => /^(?:native\/android|examples\/izzy)\/.*\.kts?$/.test(f));
    const versions = [compat.tools.robolectric!, ...all(catalogs, /^robolectric = "([^"]+)"/gm), ...all(code, /org\.robolectric:robolectric:([\w.-]+)/g)];
    expect(versions.length).toBeGreaterThan(3);
    expect([...new Set(versions)]).toEqual([value('ROBOLECTRIC')]);
    const levels = [all([ROBOLECTRIC_SDK], /DEFAULT_ROBOLECTRIC_SDK = (\d+)/g), all(code, /@Config\([^)]*\bsdk = \[([^\]]*)\]/g), all(code, /\brobolectricSdk(?:\.set\(| = )(\d+)/g)];
    expect(levels[0]).toHaveLength(1);
    expect(levels[1]!.length).toBeGreaterThan(5);
    expect([...new Set(levels.flat())]).toEqual([value('SDK')]);
  });

  it('is checked against a sha512 that the script holds', () => {
    expect(value('SHA512')).toMatch(/^[0-9a-f]{128}$/);
    expect(script.split(CENTRAL)).toHaveLength(2);
    expect(script.match(/https?:\/\/[^\s"/]+/g)).toEqual(['https://repo1.maven.org']);
  });

  // the script itself, with a server of this machine in Maven Central's place, and the sha512 of what that server gives
  describe.skipIf(process.platform === 'win32')('is fetched by the script', () => {
    const body = 'test input';
    const sha512 = createHash('sha512').update(body).digest('hex');
    const fetchWith = async (answer: RequestListener, before?: string, edit = (text: string) => text) => {
      const home = tempDir('izzy-ds-runtime-');
      const name = `android-all-instrumented-${value('VERSION')}.jar`;
      const folder = path.join(home, '.m2/repository/org/robolectric/android-all-instrumented', value('VERSION') ?? 'none');
      if (before !== undefined) {
        mkdirSync(folder, { recursive: true });
        writeFileSync(path.join(folder, name), before);
      }
      const asked: string[] = [];
      const server = createServer((req, res) => { asked.push(req.url!); answer(req, res); });
      await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
      try {
        const local = edit(script).replace(CENTRAL, `http://127.0.0.1:${(server.address() as AddressInfo).port}`).replace(value('SHA512') ?? 'none', sha512);
        const start = Date.now();
        const child = spawn('bash', ['-c', local], { env: { PATH: process.env.PATH, HOME: home } });
        let output = '';
        child.stdout.on('data', (d) => { output += String(d); });
        child.stderr.on('data', (d) => { output += String(d); });
        const status = await new Promise((done) => { child.on('close', done); });
        const files = existsSync(folder) ? readdirSync(folder) : [];
        return { status, output, asked, files, name, seconds: (Date.now() - start) / 1000, held: files.includes(name) ? readFileSync(path.join(folder, name), 'utf8') : undefined };
      } finally {
        server.closeAllConnections();
        await new Promise((done) => { server.close(done); });
      }
    };

    it('into the folder where Robolectric looks first', async () => {
      const r = await fetchWith((_, res) => res.end(body));
      expect(r.output).toContain('fetched');
      expect(r).toMatchObject({ status: 0, held: body, files: [r.name], asked: [`/org/robolectric/android-all-instrumented/${value('VERSION')}/${r.name}`] });
    });

    // Maven Central sends some requests to another host (run 51512650321); without following, the 302 page passes for the file
    const HTTPS_ONLY = "--proto-redir '=https'";
    const elsewhere: RequestListener = (req, res) => {
      if (req.url!.startsWith('/elsewhere.jar')) res.end(body);
      else res.writeHead(302, { Location: `http://localhost:${String(req.socket.localPort)}/elsewhere.jar?signature=test-input` }).end('302 Found');
    };

    it('from where Maven Central sends the request, and says which host that was, without the signature in the address', async () => {
      expect(script.split(HTTPS_ONLY)).toHaveLength(2);
      const r = await fetchWith(elsewhere, undefined, (text) => text.replace(HTTPS_ONLY, "--proto-redir '=http'")); // the test's server has no https
      expect(r).toMatchObject({ status: 0, held: body, files: [r.name] });
      expect(r.asked).toHaveLength(2);
      expect(r.output).toMatch(/^fetched .*HTTP 200, 10 bytes, .*1 redirects, from http:\/\/localhost:\d+\/elsewhere\.jar$/m);
      expect(r.output).not.toContain('signature');
    });

    it('but not over a redirect to plain http, nor over many', async () => {
      const once = (text: string) => text.replace('--retry 7', '--retry 0');
      const plain = await fetchWith(elsewhere, undefined, once);
      expect(plain).toMatchObject({ status: 1, files: [] });
      expect(plain.asked).toHaveLength(1);
      const loop = await fetchWith((_, res) => res.writeHead(302, { Location: '/again' }).end(), undefined, (text) => once(text).replace(HTTPS_ONLY, "--proto-redir '=http'"));
      expect(loop).toMatchObject({ status: 1, files: [] });
      expect(loop.asked).toHaveLength(4);
    });

    it('not at all when it is there', async () => {
      expect(await fetchWith((_, res) => res.end(body), body)).toMatchObject({ status: 0, held: body, asked: [] });
    });

    it('again when the file there is not the runtime', async () => {
      const r = await fetchWith((_, res) => res.end(body), 'broken');
      expect(r).toMatchObject({ status: 0, held: body, files: [r.name] });
    });

    it('again after a refusal, once the time the server asks for has passed, and after a broken transfer', async () => {
      let tries = 0;
      const r = await fetchWith((_, res) => {
        tries += 1;
        if (tries === 1) res.writeHead(429, { 'Retry-After': '3' }).end();
        else if (tries === 2) { res.writeHead(200, { 'Content-Length': '1000' }).write('part'); setTimeout(() => res.destroy(), 100); }
        else res.end(body);
      });
      expect(r).toMatchObject({ status: 0, held: body, files: [r.name] });
      expect(r.asked).toHaveLength(3);
      expect(r.seconds).toBeGreaterThan(3); // curl alone would wait 1 second first
    }, limit(30_000));

    it('and removed, failing the step, when it is not the file of the pinned sha512', async () => {
      const r = await fetchWith((_, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('another\n::error::file'));
      expect(r).toMatchObject({ status: 1, files: [] });
      expect(r.output).toMatch(/^::error::.*sha512/m);
      // what came instead is shown, on one line: a line of the server's own could be a command to GitHub
      expect(r.output).toMatch(/^the answer: HTTP 200, 21 bytes, type text\/html, .*another ::error::file$/m);
    });

    it('and the step fails, leaving no file, when the server refuses for longer than the job can wait', async () => {
      const r = await fetchWith((_, res) => res.writeHead(429, { 'Retry-After': '86400' }).end());
      expect(r).toMatchObject({ status: 1, files: [] });
      expect(r.asked).toHaveLength(1);
      expect(r.output).toMatch(/^::error::.*Maven Central/m);
    });
  });
});

// The names are internal to Gradle (read in the source of 9.7.1): a Gradle without them goes back to its 3 tries.
describe('a failed download is tried again by Gradle itself', () => {
  it.each([
    { file: 'ci.yml', wf: ci, id: 'android-kit' },
    { file: 'ci.yml', wf: ci, id: 'android-native' },
    { file: 'ci.yml', wf: ci, id: 'android-example' },
    { file: 'release.yml', wf: release, id: 'native-android' },
  ])('in the job $id of $file', ({ wf, id }) => {
    expect(job(wf, id).env).toEqual({ GRADLE_OPTS: RETRY });
    // the property names were read in this version's source
    expect(readFileSync('native/android/gradle/wrapper/gradle-wrapper.properties', 'utf8')).toContain('/gradle-9.7.1-bin.zip');
  });

  it("and the download of Gradle itself by the repository's wrapper", () => {
    const wrapper = readFileSync('native/android/gradle/wrapper/gradle-wrapper.properties', 'utf8');
    expect(wrapper).toMatch(/^retries=5$/m);
    expect(wrapper).toMatch(/^retryBackOffMs=2000$/m);
  });

  // GRADLE_OPTS doesn't reach the builds that TestKit starts; their Gradle home's gradle.properties does
  it.skipIf(process.platform === 'win32')("and in the builds of the kit's tests, by their own Gradle home", () => {
    const steps = job(ci, 'android-kit').steps ?? [];
    const at = steps.findIndex((s) => s.run?.includes('testkit/gradle.properties'));
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(steps.findIndex((s) => s.run === KIT_TESTS));
    const cwd = tempDir('izzy-ds-testkit-');
    expect(spawnSync('bash', ['-e', '-c', steps[at]!.run!], { cwd, env: { PATH: process.env.PATH, GRADLE_OPTS: RETRY } }).status).toBe(0);
    expect(readFileSync(path.join(cwd, 'native/android/kit/build/testkit/gradle.properties'), 'utf8')).toBe(
      'systemProp.org.gradle.internal.repository.max.tentatives=6\nsystemProp.org.gradle.internal.repository.initial.backoff=2000\n',
    );
  });
});

// Issue #261: a limit is there to end a hang, not to judge a runner's speed. Three green codes were cut on main on 2026-12-26
// by limits of 1.5 x the slowest of three runs. The factor is above the slowest step of those runs, 3.97 x its median.
describe("the Android jobs' time limits", () => {
  const FACTOR = 4;
  const limitOf = (seconds: number) => Math.ceil((FACTOR * seconds) / 60);
  /** The median green run on main, 2026-12-24 to 2026-12-26, in seconds, and as the comment above the job writes it. */
  const USUAL = [
    { id: 'android-kit', seconds: 26 * 60 + 31, said: '26m31s' },
    { id: 'android-native', seconds: 14 * 60 + 17, said: '14m17s' },
    { id: 'android-example', seconds: 21 * 60 + 16, said: '21m16s' },
  ];
  const text = readFileSync('.github/workflows/ci.yml', 'utf8');
  const EXAMPLE_OPTIONS = (JSON.parse(readFileSync('examples/izzy/.izzy-ds/config.json', 'utf8')) as { platforms: { android: { options: unknown } } }).platforms.android.options;

  it.each(USUAL)('$id: four times its median run, and the comment above it says so', ({ id, seconds, said }) => {
    expect(job(ci, id)['timeout-minutes']).toBe(limitOf(seconds));
    const above = /(?:^ {2}#.*\n)+$/m.exec(text.slice(0, text.indexOf(`\n  ${id}:\n`) + 1))![0].replace(/\n {2}# /g, ' ');
    expect(above).toContain(`timeout-minutes: ceil(${FACTOR} x the median`);
    expect(above).toContain(said);
  });

  it('no step of these jobs has a limit of its own', () => {
    for (const { id } of USUAL) for (const step of job(ci, id).steps ?? []) expect(step).not.toHaveProperty('timeout-minutes');
  });

  // the one command in them whose own limit was under three times its usual time: 434 s, the median of 15 green runs
  it('the emulator contract test gives its Gradle command the same factor', () => {
    const limit = /^const GRADLE_MS = (\d+) \* 60_000;/m.exec(readFileSync('test/integration/android/kit-emulator-contract.int.test.ts', 'utf8'));
    expect(Number(limit?.[1])).toBe(limitOf(434));
  });

  /** The time limits that a test file gives its commands, and its tests unless `commands`, in minutes. */
  const limitsIn = (file: string, known: Record<string, number> = {}, commands = false): number[] => {
    const source = readFileSync(file, 'utf8');
    const names = { ...known };
    const value = (expr: string): number => expr.trim().split(' + ').reduce((sum, term) => sum + term.split(' * ').reduce((product, f) => {
      const n = /^\d/.test(f) ? Number(f.replaceAll('_', '')) : names[f];
      if (n === undefined) throw new Error(`${file}: no value for ${f} in the limit ${expr}`);
      return product * n;
    }, 1), 0);
    for (const m of source.matchAll(/^const ([A-Z_]+_MS) = ([\w *+]+);/gm)) names[m[1]!] = value(m[2]!);
    const found = [...source.matchAll(/\btimeout(?:Ms)?: ([\dA-Z][\w *+]*)/g), ...(commands ? [] : source.matchAll(/^ *\}, ([\dA-Z][\w *+]*)\);/gm))];
    return found.map((m) => value(m[1]!) / 60_000);
  };
  /** The emulator action's emulator-boot-timeout, in seconds there and 600 by default (its action.yml at v2.38.0). */
  const bootMinutes = () => Number((job(ci, 'android-example').steps ?? []).find((s) => s.uses === ANDROID_ACTION_PINS.emulatorRunner.uses)!.with!['emulator-boot-timeout'] ?? 600) / 60;
  const E2E = 'test/scripts/build-native-android.e2e.test.ts';
  const EMULATOR = 'test/integration/android/kit-emulator-contract.int.test.ts';
  const REAL = ['test/adapters/android/detekt.real.test.ts', 'test/adapters/android/source.real.test.ts'];

  // One command that hangs in a run of the usual speed is ended by its own limit, which names it, and not by the job's, which
  // names nothing. (All of them hanging one after another would take hours: no limit of the job is above their sum.)
  it.each([
    // the e2e test waits for its builds synchronously, so only their own limit can end one, never the test's
    { id: 'android-native', limits: () => [...limitsIn(E2E, {}, true), ...[...SLOW_SUITES, ...REAL, ...tracked.filter((f) => /^test\/integration\/android\/.*\.test\.ts$/.test(f) && f !== EMULATOR)].flatMap((f) => limitsIn(f))] },
    // the example's config leaves gradleMinutes to its default; the last is the emulator action's own wait for the boot
    { id: 'android-example', limits: () => [...limitsIn(EMULATOR, { CHOOSE_MS, COLLECT_MS, LOST_COPIES_MS }), androidOptionsSchema.parse(EXAMPLE_OPTIONS).timeouts.gradleMinutes, bootMinutes()] },
  ])("$id: any one command's own limit ends it before the job's does", ({ id, limits }) => {
    const all = limits();
    expect(all.length).toBeGreaterThan(3);
    expect(USUAL.find((u) => u.id === id)!.seconds / 60 + Math.max(...all)).toBeLessThan(job(ci, id)['timeout-minutes']!);
  });
});

// Issue #193: the kit's own tests took two thirds of android-native. They build the kit from this checkout and read nothing
// of the payload, so they have a job of their own that needs no Node, no izzy-ds and no other job.
describe("ci.yml's android-kit job", () => {
  const kit = job(ci, 'android-kit');

  it('runs on Linux, waiting for no job', () => {
    expect(kit['runs-on']).toBe('ubuntu-24.04');
    expect(kit).not.toHaveProperty('needs');
  });

  it('sets up what android-native does, but for Node', () => {
    const node = ACTION_PINS.setupNode.uses;
    expect(uses(kit)).toEqual(uses(job(ci, 'android-native')).filter((u) => u !== node));
    for (const pin of uses(kit).filter((u) => !OURS.includes(u))) expect(withOf(kit, pin), pin).toEqual(withOf(job(ci, 'android-native'), pin));
  });

  it("runs all the kit's tests, and nothing else", () => {
    const own = runs(kit).filter((r) => r !== sdkCheck?.run?.trim() && !r.includes('testkit/gradle.properties'));
    expect(own.slice(0, -1)).toEqual([RUNTIME, KIT_TESTS]);
  });

  // The kit's tests skip where there is no SDK, or not the platform their fixture apps compile against (KitFixtureTest.kt,
  // needsAndroidSdk), and Gradle still succeeds: the job must stop there instead.
  const steps = kit.steps ?? [];
  const kitTests = steps.findIndex((s) => s.run === KIT_TESTS);
  const sdkCheck = steps[kitTests - 1];
  it.skipIf(process.platform === 'win32')("fails, right before the kit's tests, without the SDK platform they need", () => {
    const need = /^\s*const val COMPILE_SDK = (\d+)$/m.exec(readFileSync(KIT_FIXTURE_TEST, 'utf8'))?.[1];
    expect(need).toMatch(/^\d+$/);
    const run = (home: Record<string, string>) => spawnSync('bash', ['-e', '-c', sdkCheck?.run ?? 'exit 99'], { encoding: 'utf8', env: { PATH: process.env.PATH, ...home } });
    const check = (folders: string[]) => {
      const sdk = path.join(tempDir('izzy-ds-sdk-'), 'sdk');
      mkdirSync(sdk);
      for (const f of folders) {
        mkdirSync(path.join(sdk, 'platforms', f), { recursive: true });
        writeFileSync(path.join(sdk, 'platforms', f, 'android.jar'), ''); // test input
      }
      return run({ ANDROID_HOME: sdk });
    };
    expect(check([`android-${need}.0`]).status).toBe(0);
    expect(check([`android-${need}`]).status).toBe(0);
    for (const without of [[], ['android-36'], [`android-${need}0`]]) {
      const r = check(without);
      expect(r.status, String(without)).toBe(1);
      expect(r.stdout).toMatch(/^::error::.*platform \d+/m);
    }
    // unset or empty, the path would start at the root of the disk; the kit's tests skip on each of these
    const file = path.join(tempDir('izzy-ds-sdk-'), 'file');
    writeFileSync(file, ''); // test input
    for (const home of [null, '', `${file}-missing`, file]) {
      const r = run(home === null ? {} : { ANDROID_HOME: home });
      expect(r.status, String(home)).toBe(1);
      expect(r.stdout).toMatch(/^::error::ANDROID_HOME names no folder/m);
    }
  });

  it("has no condition but the save's, and nothing that may fail, on the job or a step", () => {
    expect(kit.steps).toBeDefined();
    for (const s of [kit, ...steps]) {
      if (s !== steps.at(-1)) expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
    }
  });
});

describe("ci.yml's android-native job", () => {
  const native = job(ci, 'android-native');

  it('runs on Linux', () => {
    expect(native['runs-on']).toBe('ubuntu-24.04');
  });

  it('sets up the pinned JDK, a validated Gradle wrapper, Gradle and Node, before any command', () => {
    expect(uses(native)).toEqual([ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses, WRAPPER_VALIDATION, ANDROID_ACTION_PINS.setupGradle.uses, RESTORE, ACTION_PINS.setupNode.uses, SAVE]);
    expect((native.steps ?? []).slice(0, 6).every((s) => s.run === undefined)).toBe(true);
    expect(withOf(native, ACTION_PINS.checkout.uses)).toEqual({ 'persist-credentials': false });
    expect(withOf(native, ANDROID_ACTION_PINS.setupJava.uses)).toEqual({ distribution: 'temurin', 'java-version': '21' });
    expect(compat.tools.java).toBe('21');
    expect(withOf(native, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
  });

  // The payload the tests run on is what the release would ship: built, archived, unpacked and recorded by the release's
  // own commands, so a JAR lost on the way, or an archive the release refuses, fails here and not on a tag.
  it("builds the payload with the release's commands, then tests the unpacked payload", () => {
    expect(runs(native).slice(0, -1)).toEqual([
      RUNTIME,
      'npm ci',
      'npm run build',
      BUILD,
      ARCHIVE,
      'mkdir native-staging && mv native-android.tar native-staging/ && rm -r native-dist',
      'node scripts/unpack-native.mjs native-staging android',
      CHECK,
      'node scripts/write-native-manifest.mjs',
      'node scripts/write-native-manifest.mjs --check',
      'IZZY_DS_ANDROID_E2E=1 IZZY_DS_ANDROID_PAYLOAD=1 npx vitest run test/scripts/build-native-android.e2e.test.ts',
      SLOW,
      'native/android/gradlew -p native/android check',
      'node dist/cli/index.js tools fetch android --all',
      'IZZY_DS_REQUIRE_ANDROID_TOOLS=1 npx vitest run test/adapters/android/detekt.real.test.ts test/adapters/android/source.real.test.ts',
      'IZZY_DS_ANDROID_INTEGRATION=1 IZZY_DS_ANDROID_PAYLOAD=1 npx vitest run test/integration/android',
    ]);
  });

  it("has no condition but the save's, and nothing that may fail, on the job or a step", () => {
    expect(native.steps).toBeDefined();
    for (const s of [native, ...(native.steps ?? [])]) {
      if (s !== native.steps?.at(-1)) expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
    }
  });
});

// The Compose example is checked as a team's app is: by the steps of the workflow that the installer wrote into it, which
// runs in no repository of ours, with izzy-ds built from this checkout.
describe("ci.yml's android-example job", () => {
  const example = job(ci, 'android-example');
  const steps = example.steps ?? [];
  const installed = (parse(readFileSync('examples/izzy/.github/workflows/izzy-ds-android.yml', 'utf8')) as { jobs: Record<string, Job> }).jobs.android!;
  const emulator = (j: Job) => (j.steps ?? []).find((s) => s.uses === ANDROID_ACTION_PINS.emulatorRunner.uses);
  const upload = (j: Job) => (j.steps ?? []).find((s) => s.uses === ACTION_PINS.uploadArtifact.uses);
  const report = steps.filter((s) => s.uses === ACTION_PINS.uploadArtifact.uses)[1];

  it('runs on Linux', () => {
    expect(example['runs-on']).toBe('ubuntu-24.04');
  });

  it("sets up what the installed workflow sets up, by the same pins, before any command", () => {
    // but for the cache: this repository's own, not the one of the installed workflow's setup-gradle
    // and the upload of the contract test's own report, which no team has
    expect(uses({ steps: steps.filter((s) => s !== report) }).filter((u) => !OURS.includes(u))).toEqual(uses(installed).filter((u) => u !== ANDROID_ACTION_PINS.cache.uses));
    // the installed one's cache step and this repository's restore and save are one action repository, at one commit
    expect(uses(installed)).toContain(ANDROID_ACTION_PINS.cache.uses);
    for (const ours of [RESTORE, SAVE]) expect(ours.split('@')[1]).toBe(ANDROID_ACTION_PINS.cache.uses.split('@')[1]);
    expect(steps.slice(0, 5).every((s) => s.run === undefined)).toBe(true);
    for (const pin of [ACTION_PINS.checkout.uses, ANDROID_ACTION_PINS.setupJava.uses]) {
      expect(withOf(example, pin), pin).toEqual(withOf(installed, pin));
    }
    // Node as this repository's other jobs have it: izzy-ds is built here
    expect(withOf(example, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
  });

  it("builds izzy-ds, installs the example's web app, whose records the check reads, and runs what needs no emulator", () => {
    expect(runs(example)).toEqual([
      RUNTIME,
      'npm ci',
      'npm run build',
      'npm run build:native:android',
      'npm ci --prefix examples/izzy/web',
      'node dist/cli/index.js tools fetch android',
      'examples/izzy/android/gradlew -p examples/izzy/android :app:testDebugUnitTest -Pizzyds.run=ci',
      KVM_STEP.run,
      steps.at(-2)?.run?.trim(),
    ]);
  });

  it("on the installed workflow's emulator, runs the contract test and then the installed check line, at nightly", () => {
    const step = emulator(example);
    const { script, ...device } = (step?.with ?? {}) as { script?: string };
    const { script: line, ...theirs } = emulator(installed)!.with as { script: string };
    const tier = /--tier \$\{\{.*?\}\}/;
    expect(line).toMatch(tier);
    // the paths of the line are the example's; each line of the script has a shell of its own
    expect(device).toEqual({ ...theirs, 'working-directory': 'examples/izzy' });
    expect((script ?? '').trim().split('\n')).toEqual([
      'cd ../.. && IZZY_DS_ANDROID_EMULATOR=1 npx vitest run test/integration/android/kit-emulator-contract.int.test.ts',
      line.replace(tier, '--tier nightly'),
    ]);
    expect(step?.id).toBe('check');
    expect(steps.at(-5)).toBe(step);
  });

  it("uploads what the installed workflow uploads, from the example's folder", () => {
    const theirs = upload(installed)!;
    const paths = String(theirs.with!.path).trim().split('\n').map((p) => `examples/izzy/${p}`);
    const { path: ours, ...rest } = upload(example)?.with ?? {};
    const { path: _, ...theirRest } = theirs.with!;
    expect(String(ours).trim().split('\n')).toEqual(paths);
    expect(rest).toEqual(theirRest);
    expect(upload(example)?.if).toBe(theirs.if);
    expect(steps.at(-4)).toBe(upload(example));
  });

  // issue #237: the contract test's connected run failed before the installed check ran, and its report stayed on the runner
  it("keeps the connected run's report and results whenever the emulator step fails, one artifact per attempt", () => {
    expect(steps.at(-3)).toBe(report);
    expect(report?.if).toBe("failure() && steps.check.outcome == 'failure'");
    const { path: kept, ...rest } = report?.with ?? {};
    expect(String(kept).trim().split('\n')).toEqual([
      'examples/izzy/android/app/build/reports/androidTests/connected/',
      'examples/izzy/android/app/build/outputs/androidTest-results/connected/',
      'examples/izzy/android/app/build/outputs/connected_android_test_additional_output/',
    ]);
    expect(rest).toEqual({ name: 'izzy-ds-android-device-report-${{ github.run_attempt }}', 'include-hidden-files': true });
  });

  it('has no condition but the uploads\' and the save\'s, and nothing that may fail', () => {
    expect(example.steps).toBeDefined();
    expect(example).not.toHaveProperty('if');
    for (const s of [example, ...steps]) expect(s).not.toHaveProperty('continue-on-error');
    for (const s of steps.filter((s) => s !== upload(example) && s !== report && s.uses !== SAVE)) expect(s).not.toHaveProperty('if');
  });
});

describe("release.yml's native-android job", () => {
  const native = job(release, 'native-android');

  it('needs verify, may only read, and has the floor limit of a build with no cache', () => {
    expect([native.needs].flat()).toEqual(['verify']);
    expect(native.permissions).toEqual({ contents: 'read' });
    expect(native['runs-on']).toBe('ubuntu-24.04');
    expect(native['timeout-minutes']).toBe(10);
  });

  it("can't publish: no environment, no identity token, no npm publish", () => {
    expect(native.steps).toBeDefined();
    expect(native).not.toHaveProperty('environment');
    expect(JSON.stringify(native)).not.toMatch(/id-token|npm publish/);
  });

  it('sets up the same pinned tools as ci.yml, with no cache of any kind', () => {
    expect(uses(native)).toEqual([...uses(job(ci, 'android-native')).filter((u) => !OURS.includes(u)), UPLOAD]);
    expect(withOf(native, ACTION_PINS.checkout.uses)).toEqual({ 'persist-credentials': false });
    expect(withOf(native, ANDROID_ACTION_PINS.setupJava.uses)).toEqual({ distribution: 'temurin', 'java-version': '21' });
    expect(withOf(native, ANDROID_ACTION_PINS.setupGradle.uses)).toEqual({ 'cache-disabled': true });
    expect(withOf(native, ACTION_PINS.setupNode.uses)).toEqual({ 'node-version-file': '.nvmrc', 'package-manager-cache': false });
  });

  it('runs only the build and the archive, each of which ci.yml runs too', () => {
    expect(runs(native)).toEqual([BUILD, ARCHIVE]);
    for (const run of runs(native)) expect(runs(job(ci, 'android-native'))).toContain(run);
  });

  // with archive: false the file's name is the artifact's name (`name` is ignored), and pack downloads native-*.tar
  it('uploads the archive as it is, with no name, as its last step', () => {
    const last = native.steps?.at(-1);
    expect(last?.uses).toBe(UPLOAD);
    expect(last?.with).toEqual({ path: 'native-android.tar', archive: false, 'if-no-files-found': 'error' });
  });

  it('has no condition and nothing that may fail, on the job or a step', () => {
    expect(native.steps).toBeDefined();
    for (const s of [native, ...(native.steps ?? [])]) {
      expect(s).not.toHaveProperty('if');
      expect(s).not.toHaveProperty('continue-on-error');
    }
  });

  // release.test.ts holds that pack expects exactly the archives of the jobs it needs, and where the check stands
  it('is waited for by pack, which checks the payload as ci.yml does', () => {
    expect(job(release, 'pack').needs).toContain('native-android');
    expect(runs(job(release, 'pack')).filter((r) => /android/i.test(r))).toEqual([expect.stringMatching(/^node scripts\/unpack-native\.mjs native-staging .*\bandroid\b/), CHECK]);
    expect(JSON.stringify(job(release, 'publish'))).not.toMatch(/android/i);
  });
});
