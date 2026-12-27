// Issue #253: a folder that looking for the project can't list is said, never taken for an empty one; and issue #307: so is
// a project file it can't read. Real folders and files with
// real modes, through the registered adapters: the issue's table (an Astro app in apps/site, a Gradle project in android;
// and the Astro app alone), adopt --propose, init --page and the setup plan. Every project here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../src/adapters/android/install.js';
import { adapters } from '../../src/adapters/index.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { initCommand } from '../../src/cli/commands/init.js';
import type { Adapter } from '../../src/core/adapter.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { PAGE_PATH, PROPOSAL_PATH } from '../../src/lifecycle/adopt/proposal.js';
import type { InstallContext } from '../../src/core/seams.js';
import { REPORT_PATH, runScan } from '../../src/lifecycle/adopt/scan.js';
import { detectionLines } from '../../src/lifecycle/detect.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { KIT_DIR } from '../adapters/android/install-helpers.js';
import { limit } from '../helpers/limits.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const ASTRO = '{ "name": "site", "dependencies": { "astro": "7.0.0" } }\n';
const WEB = { 'apps/site/package.json': ASTRO, 'apps/site/src/a.css': '.a { color: #b00020; }\n' };
const ANDROID = {
  'android/settings.gradle.kts': 'include(":app")\n',
  'android/app/build.gradle.kts': 'plugins {\n  id("com.android.application")\n  id("org.jetbrains.kotlin.plugin.compose")\n}\n',
};
const said = (dir: string, project: string) =>
  `${dir} can't be listed (EACCES), so izzy-ds could not look for ${project} project there; make the folder readable (run chmod u+rx ${dir} from the repository root), then run this again`;
const fileSaid = (file: string, project: string) =>
  `${file} can't be read (EACCES), so izzy-ds could not look for ${project} project in it; make the file readable (run chmod u+r ${file} from the repository root), then run this again`;
const REFUSED = 'no supported platform was detected, and izzy-ds could not look everywhere: ';

const locked: string[] = [];
const lock = (root: string, rel: string) => {
  locked.push(path.join(root, rel));
  fs.chmodSync(path.join(root, rel), 0o000);
};
afterEach(() => {
  for (const p of locked.splice(0)) fs.chmodSync(p, 0o755); // so the temp folder can be removed
});
beforeEach(() => isolateGit());

function write(root: string, files: Record<string, string>): string {
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}
const project = (files: Record<string, string>) => write(fs.realpathSync.native(tempDir('izzy-ds-detect-gaps-')), files);
const io = (root: string) => fakeIO(root, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
const platforms = (root: string) => /## Platforms\n\n([\s\S]*?)\n\n## /.exec(fs.readFileSync(path.join(root, REPORT_PATH), 'utf8'))![1]!.replaceAll('\\', '');

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that detection cannot list', { timeout: limit(60_000) }, () => {
  it.each<[string, string | null, string]>([
    ['everything readable', null, '- web\n- android'],
    ['chmod 000 apps', 'apps', `- android\n\n${said('apps', 'a web or iOS')}`],
    ['chmod 000 android', 'android', `- web\n\n${said('android', 'a web, iOS or Android')}`],
  ])('adopt, %s: the report names what was found and the folder', async (_name, dir, want) => {
    const root = project({ ...WEB, ...ANDROID });
    if (dir !== null) lock(root, dir);
    const o = io(root);
    expect([await adoptCommand({}, o), o.stderr.join('')]).toEqual([0, '']);
    expect(platforms(root)).toBe(want);
  });

  it.each([['adopt --propose', 0], ['init --page', 1]])('%s: a folder one platform found its project in is said of the others only', async (_name, n) => {
    // Android reads `app` by name, so a folder that can be entered and not listed is enough for it
    const files = { 'settings.gradle.kts': 'include(":app")\n', 'app/build.gradle.kts': ANDROID['android/app/build.gradle.kts'] };
    const root = project(files);
    const o = io(root);
    if (n === 1) expect(await adoptCommand({ propose: true }, o)).toBe(0);
    lock(root, 'app');
    fs.chmodSync(path.join(root, 'app'), 0o311);
    const out = io(root);
    expect([await (n === 0 ? adoptCommand({ propose: true }, out) : initCommand({ page: true }, out)), out.stderr.join('')]).toEqual([0, '']);
    expect(out.stdout.join('')).toContain(said('app', 'a web or iOS'));
  });

  it.each([[{}], [{ propose: true }]])('adopt %j with the app alone in the folder: refused, naming it, and nothing is written', async (opts) => {
    const root = project(WEB);
    lock(root, 'apps');
    const o = io(root);
    expect(await adoptCommand(opts, o)).toBe(2);
    expect(o.stderr.join('')).toBe(`izzy-ds adopt: ${REFUSED}${said('apps', 'a web, iOS or Android')}\n`);
    expect(fs.existsSync(path.join(root, '.izzy-ds'))).toBe(false);
  });

  it('adopt --propose says the folder beside the proposal it writes', async () => {
    const root = project({ ...WEB, ...ANDROID });
    lock(root, 'android');
    const o = io(root);
    expect([await adoptCommand({ propose: true }, o), o.stderr.join('')]).toEqual([0, '']);
    expect(o.stdout.join('')).toContain(`izzy-ds adopt: ${said('android', 'a web, iOS or Android')}\n`);
    expect(fs.existsSync(path.join(root, PROPOSAL_PATH))).toBe(true);
  });

  it('init --page says the folder, and is refused where nothing was found', async () => {
    const from = project(WEB);
    expect(await adoptCommand({ propose: true }, io(from))).toBe(0);
    const proposal = { [PROPOSAL_PATH]: fs.readFileSync(path.join(from, PROPOSAL_PATH), 'utf8') };

    const both = project({ ...WEB, ...ANDROID, ...proposal });
    lock(both, 'android');
    const o = io(both);
    expect([await initCommand({ page: true }, o), o.stderr.join('')]).toEqual([0, '']);
    expect(o.stdout.join('')).toContain(`izzy-ds init: ${said('android', 'a web, iOS or Android')}\n`);

    const alone = project({ ...WEB, ...proposal });
    lock(alone, 'apps');
    const e = io(alone);
    expect(await initCommand({ page: true }, e)).toBe(2);
    expect(e.stderr.join('')).toContain(`${REFUSED}${said('apps', 'a web, iOS or Android')}`);
    expect(fs.existsSync(path.join(alone, PAGE_PATH))).toBe(false);
  });
});

it('detectionLines: folders whose search was another platform\'s are said apart', () => {
  const gap = (path: string) => ({ path, kind: 'folder', why: 'unreadable', code: 'EPERM' }) as const;
  expect(detectionLines([{ ...gap('a'), platforms: ['web'] }, { ...gap('b'), platforms: ['ios'] }, { ...gap('c'), platforms: ['web'] }])).toEqual([
    "each of a and c can't be listed (EPERM), so izzy-ds could not look for a web project there; make each readable, then run this again",
    "b can't be listed (EPERM), so izzy-ds could not look for an iOS project there; make the folder readable, then run this again",
  ]);
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a project file that detection cannot read (issue #307)', { timeout: limit(60_000) }, () => {
  const PACKAGE = { 'site/package.json': ASTRO };
  const fixture = (rel: string) => fs.readFileSync(path.resolve('test/fixtures/ios/detect', rel), 'utf8');
  const IOS = { 'ios/App.xcodeproj/project.pbxproj': fixture('ios-app/ios/App.xcodeproj/project.pbxproj'), 'ios/App/AppApp.swift': fixture('entries/swiftui-app.swift') };
  const ONLY_APPS: [string, Record<string, string>, string, string][] = [
    ['web', PACKAGE, 'site/package.json', 'a web'],
    ['iOS', IOS, 'ios/App.xcodeproj/project.pbxproj', 'an iOS'],
    ['Android', ANDROID, 'android/app/build.gradle.kts', 'an Android'],
  ];

  it.each(ONLY_APPS)('adopt and adopt --propose, the only app a %s one: refused, naming the file, and nothing is written', async (_name, files, file, what) => {
    const root = project(files);
    lock(root, file);
    for (const opts of [{}, { propose: true }]) {
      const o = io(root);
      expect(await adoptCommand(opts, o)).toBe(2);
      expect([o.stdout.join(''), o.stderr.join('')]).toEqual(['', `izzy-ds adopt: ${REFUSED}${fileSaid(file, what)}\n`]);
      expect(fs.existsSync(path.join(root, '.izzy-ds'))).toBe(false);
    }
  });

  it('adopt with an app beside it: the report and adopt --propose say the file, and go on', async () => {
    const root = project({ ...PACKAGE, ...ANDROID });
    lock(root, 'site/package.json');
    const o = io(root);
    expect([await adoptCommand({}, o), o.stderr.join('')]).toEqual([0, '']);
    expect(platforms(root)).toBe(`- android\n\n${fileSaid('site/package.json', 'a web')}`);
    const p = io(root);
    expect([await adoptCommand({ propose: true }, p), p.stderr.join('')]).toEqual([0, '']);
    expect(p.stdout.join('')).toContain(`izzy-ds adopt: ${fileSaid('site/package.json', 'a web')}\n`);
  });

  // review 1 of #329, finding 7
  it('the report says a package.json once: with the platforms, not again as not read; what only the scan reads stays', async () => {
    const root = project({ 'package.json': ASTRO, 'packages/own/package.json': ASTRO, 'packages/own/deep/er/package.json': ASTRO });
    lock(root, 'packages/own/package.json');
    lock(root, 'packages/own/deep/er/package.json');
    expect(await adoptCommand({}, io(root))).toBe(0);
    expect(platforms(root)).toBe(`- web\n\n${fileSaid('packages/own/package.json', 'a web')}`);
    const report = fs.readFileSync(path.join(root, REPORT_PATH), 'utf8').replaceAll('\\', '');
    expect(/^Not read:.*$/m.exec(report)?.[0]).toBe('Not read: packages/own/deep/er/package.json (EACCES).');
    fs.chmodSync(path.join(root, 'packages/own/deep/er/package.json'), 0o644);
    expect(await adoptCommand({}, io(root))).toBe(0);
    expect(fs.readFileSync(path.join(root, REPORT_PATH), 'utf8')).not.toContain('Not read:');
  });

  // review 2 of #329, finding 3: another user of the file may change it between the two reads
  it('a package.json that is not JSON once it can be read stays in the web section, beside what detection says of it', async () => {
    const root = project({ 'package.json': ASTRO, 'site/package.json': '{' });
    const restored: Adapter = { ...webAdapter, detect: async (r) => {
      lock(root, 'site/package.json');
      const answer = await webAdapter.detect(r);
      fs.chmodSync(path.join(root, 'site/package.json'), 0o644);
      return answer;
    } };
    const scan = await runScan(root, [restored]);
    expect(scan.gaps.map((g) => g.path)).toEqual(['site/package.json']);
    expect(scan.sections[0]!.markdown.replaceAll('\\', '')).toContain('Not read: site/package.json (not JSON).');
  });

  // finding 8
  it('300 files are one text with the remedy once: 20 names and the count of the rest in the refusal and the proposal, every name in the report', async () => {
    const names = Array.from({ length: 300 }, (_, i) => `packages/p${String(i).padStart(3, '0')}/package.json`);
    const root = project(Object.fromEntries(names.map((n) => [n, ASTRO])));
    for (const n of names) lock(root, n);
    const first = names.slice(0, 20);
    const rest = `can't be read (EACCES), so izzy-ds could not look for a web project in them; make each readable (run chmod u+r ${first.join(' ')} from the repository root, and the same for the other 280), then run this again`;
    const text = `each of ${first.join(', ')} and 280 more ${rest}`;
    const o = io(root);
    expect(await adoptCommand({}, o)).toBe(2);
    expect(o.stderr.join('')).toBe(`izzy-ds adopt: ${REFUSED}${text}\n`);
    write(root, ANDROID);
    expect(await adoptCommand({}, io(root))).toBe(0);
    expect(platforms(root)).toBe(`- android\n\neach of ${names.slice(0, -1).join(', ')} and ${names.at(-1)} ${rest}`);
    let p = io(root);
    for (const [name, run] of [['adopt', () => adoptCommand({ propose: true }, p)], ['init', () => initCommand({ page: true }, p)]] as const) {
      p = io(root);
      expect(await run()).toBe(0);
      expect(p.stdout.join('').split('\n').filter((l) => l.includes("can't be read"))).toEqual([`izzy-ds ${name}: ${text}`]);
    }
  });

  it.each(ONLY_APPS)('init --page, the only app a %s one: refused, naming the file; with an app beside it the file is said', async (_name, files, file, what) => {
    const other = file.startsWith('android') ? PACKAGE : ANDROID;
    const from = project(WEB);
    expect(await adoptCommand({ propose: true }, io(from))).toBe(0);
    const proposal = { [PROPOSAL_PATH]: fs.readFileSync(path.join(from, PROPOSAL_PATH), 'utf8') };
    const alone = project({ ...files, ...proposal });
    lock(alone, file);
    const e = io(alone);
    expect(await initCommand({ page: true }, e)).toBe(2);
    expect(e.stderr.join('')).toBe(`izzy-ds init: ${REFUSED}${fileSaid(file, what)}\n`);
    expect(fs.existsSync(path.join(alone, PAGE_PATH))).toBe(false);

    const both = project({ ...files, ...other, ...proposal });
    lock(both, file);
    const o = io(both);
    expect([await initCommand({ page: true }, o), o.stderr.join('')]).toEqual([0, '']);
    expect(o.stdout.join('')).toContain(`izzy-ds init: ${fileSaid(file, what)}\n`);
  });
});

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('the setup plan, by the real detection', { timeout: limit(120_000) }, () => {
  const opts = (over: Partial<SetupOptions> = {}): SetupOptions => ({
    createdAt: '2026-12-27T09:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'], owners: ['@octo-org/design-system'], prefix: 'fx', ...over,
  });
  // the registered detections; the install steps plan nothing, so that only what detection says is in the plan
  const detecting = adapters.map((a) => Object.assign(lifecycleStub(a.platform), { detect: a.detect }));
  const env = () => ({ XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
  const repo = async (files: Record<string, string>) => {
    const root = await copyFixture('basic');
    fs.rmSync(path.join(root, CONFIG_PATH));
    return write(root, { 'PRODUCT.md': '# Product (test input)\n', 'package.json': '{ "name": "@acme/app", "version": "1.0.0", "private": true }\n', 'package-lock.json': '{ "lockfileVersion": 3 }\n', ...files });
  };
  const plan = (root: string, o: SetupOptions) => planSetup(root, o, { adapters: detecting, env: env() });

  it.each(['init', 'adopt'] as const)('%s: a note names the folder beside the platform it found', async (mode) => {
    const root = await repo({ ...WEB, ...ANDROID });
    lock(root, 'android');
    const { notes } = await plan(root, opts({ mode }));
    expect(notes.filter((n) => n.includes("can't be listed"))).toEqual([said('android', 'a web, iOS or Android')]);
  });

  it('with no platform found it is refused, and naming the platforms is the way on without that folder', async () => {
    const root = await repo(WEB);
    lock(root, 'apps');
    const e: unknown = await plan(root, opts()).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(PlanError);
    expect((e as PlanError).message).toBe(`${REFUSED}${said('apps', 'a web, iOS or Android')}; or, to go on without looking there, name the platforms with --platforms`);
    const { notes } = await plan(root, opts({ platforms: ['web'] }));
    expect(notes.filter((n) => n.includes("can't be listed"))).toEqual([]);
  });

  it('a project file it cannot read: refused with no platform found, a note beside one (issue #307)', async () => {
    const root = await repo({ 'site/package.json': ASTRO });
    lock(root, 'site/package.json');
    await expect(plan(root, opts())).rejects.toThrow(`${REFUSED}${fileSaid('site/package.json', 'a web')}; or, to go on without looking there, name the platforms with --platforms`);
    write(root, WEB);
    const { notes } = await plan(root, opts());
    expect(notes.filter((n) => n.includes("can't be read"))).toEqual([fileSaid('site/package.json', 'a web')]);
  });

  it('several files are one note', async () => {
    const root = await repo({ ...WEB, 'a/package.json': ASTRO, 'b/package.json': ASTRO });
    lock(root, 'a/package.json');
    lock(root, 'b/package.json');
    const { notes } = await plan(root, opts());
    expect(notes.filter((n) => n.includes("can't be read"))).toEqual([
      "each of a/package.json and b/package.json can't be read (EACCES), so izzy-ds could not look for a web project in them; make each readable (run chmod u+r a/package.json b/package.json from the repository root), then run this again",
    ]);
  });

  // the web installer's own steps: only setup knows whether packageDir was named or is the default
  it('the web installer is told whether packageDir was named', async () => {
    const root = await repo(WEB);
    lock(root, 'apps');
    const web = (o: Partial<SetupOptions>) => planSetup(root, opts({ platforms: ['web'], ...o }), { adapters: adapters.filter((a) => a.platform === 'web'), env: env() });
    await expect(web({})).rejects.toThrow(/^web: packageDir "\." has no web framework .*apps can't be listed \(EACCES\)/);
    const { steps, notes } = await web({ packageDir: '.' });
    expect(steps.some((s) => s.kind === 'create' && s.path === CONFIG_PATH)).toBe(true);
    expect(notes).toEqual([expect.stringMatching(/^apps can't be listed .* took packageDir "\."/), expect.stringContaining('web is set up at level baseline')]); // the folder first
    // a re-run: the config's own key is a decision, the default of a config without one is not
    const config = (extra: object) => fs.writeFileSync(path.join(root, CONFIG_PATH), `${JSON.stringify({ ...written, ...extra }, null, 2)}\n`);
    const { packageDir: _dir, ...written } = JSON.parse((await web({ packageDir: '.' })).steps.flatMap((s) => (s.kind === 'create' && s.path === CONFIG_PATH ? [s.contents] : []))[0]!) as Record<string, unknown>;
    fs.mkdirSync(path.dirname(path.join(root, CONFIG_PATH)), { recursive: true });
    config({});
    await expect(web({ platforms: undefined })).rejects.toThrow(/^web: packageDir "\." has no web framework/);
    await web({ platforms: undefined, packageDir: '.' });
    config({ packageDir: '.' });
    await web({ platforms: undefined });
  });

  // review 2 of #288, finding 4: the search for the app and the scan for the tools to pin both meet the folder
  it('one folder keeps each thing to do afterwards, and what makes it readable once', async () => {
    const root = await repo({ 'site/package.json': ASTRO });
    fs.mkdirSync(path.join(root, '.izzy-ds'), { recursive: true });
    const deps = { adapters: adapters.filter((a) => a.platform === 'web'), env: env() };
    lock(root, 'site');
    const o = opts({ platforms: ['web'], packageDir: '.' });
    const config = JSON.parse((await planSetup(root, o, deps)).steps.flatMap((s) => (s.kind === 'create' && s.path === CONFIG_PATH ? [s.contents] : []))[0]!) as { platforms: { web: { source: string[] } } };
    config.platforms.web.source = ['site/**'];
    write(root, { [CONFIG_PATH]: `${JSON.stringify(config, null, 2)}\n` });
    const { notes, next } = await planSetup(root, opts({ platforms: undefined }), deps);
    expect(notes.filter((n) => n.includes("can't be listed"))).toEqual([
      'site can\'t be listed (EACCES), so izzy-ds could not look for a web app there and took packageDir ".", which has no web framework in its package.json, and a tool that izzy-ds needs to check it may not be pinned; make the folder readable (run chmod u+rx site from the repository root); if the app is there, set packageDir to its folder (init --package-dir, or .izzy-ds/config.json on a re-run); then plan again, and the next check names any tool that is missing',
    ]);
    expect(next.filter((n) => n.includes("can't be"))).toEqual([]);
  });

  // review 1 of #288, finding 8: by the real Android installer, whose Gradle scan and gallery search both meet the folder
  it('one folder is one note, with what each platform makes of it, and nothing after the apply', async () => {
    const hidden = 'android/app/src/main/kotlin/hidden';
    const install = path.resolve('test/fixtures/android/install-app');
    const root = await repo({ [`${hidden}/x`]: '', 'a/x': '' });
    fs.cpSync(path.join(install, 'android'), path.join(root, 'android'), { recursive: true });
    // Android's first build maps every Material 3 role: the kit's example set, as setup-next-button.test.ts
    fs.rmSync(path.join(root, 'tokens'), { recursive: true });
    fs.cpSync('examples/izzy/tokens', path.join(root, 'tokens'), { recursive: true });
    lock(root, hidden);
    lock(root, 'a'); // before `android`, so Android's detection meets it too: its installer speaks for it
    const real = (a: Adapter) => (a.platform === 'android' ? { optionsSchema: a.optionsSchema, installSteps: (ctx: InstallContext) => androidInstallSteps(ctx, KIT_DIR) } : {});
    const deps = { adapters: adapters.map((a) => Object.assign(lifecycleStub(a.platform), { detect: a.detect }, real(a))), env: env() };
    const readable = (dir: string) => `make the folder readable (run chmod u+rx ${dir} from the repository root)`;
    const gallery = "izzy-ds can't tell whether \\S+ is declared there and created no gallery object";
    const about = (lines: readonly string[]) => lines.filter((l) => l.includes("can't be listed"));
    const found = await planSetup(root, opts({ prefix: 'izzy' }), deps);
    expect(about(found.notes)).toEqual([
      `a can't be listed (EACCES), so izzy-ds could not look for a web or iOS project there, and izzy-ds took android as the Gradle root, and another may be in that folder; ${readable('a')}; if the app's project is there, set platforms.android.options.gradleRoot to it; then plan again`,
      expect.stringMatching(new RegExp(`^${hidden} can't be listed \\(EACCES\\), so izzy-ds could not look for an iOS project there, and ${gallery}; make the folder readable`)),
    ]);
    expect(about(found.next)).toEqual([]);
    const named = await planSetup(root, opts({ platforms: ['android'], prefix: 'izzy' }), deps);
    expect(about(named.notes)).toEqual([expect.stringMatching(/, so izzy-ds took android as the Gradle root/), expect.stringMatching(new RegExp(`, so ${gallery}; `))]);
    expect(about(named.next)).toEqual([]);
  });
});
