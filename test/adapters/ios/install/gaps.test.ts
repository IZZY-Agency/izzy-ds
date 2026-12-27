// Issue #121: what the iOS installer could not look at, in its search for the app's project and in its count of the files
// the CI job's time limit is for. A search that found its answer goes on and says the gap; one that found none is refused.
// Every file is a test input.
import { gapLines } from '../../../helpers/gap-lines.js';
import { chmodSync, cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { deriveIosConfig, iosInstallSteps } from '../../../../src/adapters/ios/install/steps.js';
import type { PlatformConfig } from '../../../../src/core/config.js';
import type { InstallContext, PlanStep } from '../../../../src/core/seams.js';
import { tempDir } from '../../../helpers/temp.js';
import { testConfig } from '../../../support/fixtures.js';
import { deps, tools } from '../source/support.js';
import { entryChecker, kitPkg } from './support.js';

const FIX = 'test/fixtures/ios/install/sync';
const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out
const LOCKED = 'data/db';
const put = (root: string, rel: string, text = '// test input\n') => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

/** A repository with the fixture app in each of `apps`, and the folders `locked` closed while `body` runs. */
async function withLocked<T>(apps: string[], locked: string[], body: (root: string) => Promise<T>): Promise<T> {
  const root = tempDir('izzy-ds-ios-install-gaps-');
  for (const dir of apps) cpSync(FIX, path.join(root, dir), { recursive: true });
  put(root, 'tokens-dist/ios/izzy-ds-ios.json', JSON.stringify({ version: 1, defaultBrand: 'izzy', brands: ['izzy'] }));
  for (const dir of locked) put(root, `${dir}/Inside.swift`);
  for (const dir of locked) chmodSync(path.join(root, dir), 0o000);
  try {
    return await body(root);
  } finally {
    for (const dir of locked) chmodSync(path.join(root, dir), 0o755);
  }
}
const derive = (root: string, current?: PlatformConfig) => deriveIosConfig(root, { role: 'both' }, current, deps(tools().exec));
const refusal = (root: string) => derive(root).then(() => 'not refused', (e: unknown) => (e as Error).message);
const closed = (dir: string) => `${dir} can't be listed (EACCES): make the folder readable (run chmod u+rx ${dir} from the repository root)`;
const platform = (over: Partial<PlatformConfig>): PlatformConfig => ({ level: 'observe', gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], ...over });

describe.skipIf(!asUser)('the search for the Xcode project, with a folder it cannot list', () => {
  it('one project found: it is taken, with each such folder', async () => {
    const got = await withLocked(['.'], [LOCKED, 'other'], (root) => derive(root));
    expect(got.options.project).toBe('FixtureApp.xcodeproj');
    expect(got.unsearched.map((g) => g.path)).toEqual([LOCKED, 'other']);
  });

  it('none found: refused, naming each folder and the option', async () => {
    expect(await withLocked([], [LOCKED, 'other'], refusal)).toBe(
      `no Xcode project with an iOS application target was found, and izzy-ds could not look everywhere (each of ${LOCKED} and other can't be listed (EACCES): make each readable (run chmod u+rx ${LOCKED} other from the repository root)): set platforms.ios.options.project by hand`);
    expect(await withLocked([], [], refusal)).toBe('no Xcode project outside .izzy-ds, Pods, node_modules and .build has an iOS application target: set platforms.ios.options.project by hand');
  });

  it('several found: refused as without one, with the folders after the projects', async () => {
    const several = 'several Xcode projects have an iOS application target (A/FixtureApp.xcodeproj, B/FixtureApp.xcodeproj)';
    expect(await withLocked(['A', 'B'], [LOCKED], refusal)).toBe(`${several}, and izzy-ds could not look everywhere (${closed(LOCKED)}): set platforms.ios.options.project by hand`);
    expect(await withLocked(['A', 'B'], [], refusal)).toBe(`${several}: set platforms.ios.options.project by hand`);
  });

  it('a link the search meets is refused as before, also with a project found and a folder it cannot list', async () => {
    const got = await withLocked(['.'], [LOCKED], (root) => {
      symlinkSync('FixtureApp.xcodeproj', path.join(root, 'Linked.xcodeproj'));
      return refusal(root);
    });
    expect(got).toMatch(/^Linked\.xcodeproj: is a link; .*set platforms\.ios\.options\.project to the app's project$/);
  });

  it('says nothing with the option set, or of a folder the search never enters', async () => {
    const got = await withLocked(['.'], ['Pods', 'Carthage', '.cache'], (root) => derive(root));
    expect([got.unsearched, got.next]).toEqual([[], []]);
    const set = await withLocked(['.'], [LOCKED], (root) => derive(root, platform({ options: { ...got.options } })));
    expect([set.options.project, set.unsearched]).toEqual(['FixtureApp.xcodeproj', []]);
  });
});

describe.skipIf(!asUser)("the plan's notes: the search for the project and the count for the CI job's time limit, with a folder they cannot list", () => {
  const d = () => deps(entryChecker().exec, { pkgRoot: kitPkg() });
  const ictx = (root: string, ios?: PlatformConfig): InstallContext => {
    const config = testConfig({ role: 'both', locales: ['en'] });
    if (ios !== undefined) config.platforms = { ios };
    return { root, config, mode: 'adopt', packageManager: 'npm' } as InstallContext;
  };
  const configStep = (steps: PlanStep[]) => steps.filter((s) => s.kind === 'set-platform-config').map((s) => ({ patch: s.patch, notes: gapLines([s]), next: s.next }));
  const time = 'so the time limit of the CI job in .github/workflows/izzy-ds-ios.yml does not count the files there';
  const line = (dir: string) => `${dir} can't be listed (EACCES), ${time}; make the folder readable (run chmod u+rx ${dir} from the repository root), then plan again`;

  it('is a note; with nothing to set in the config the step carries the lines alone, and none when nothing is missed', async () => {
    const full = await withLocked(['.'], [], async (root) => configStep(await iosInstallSteps(ictx(root), d()))[0]!.patch);
    const ios = platform({ ...(full as Partial<PlatformConfig>), source: ['App*/**/*.swift', 'FixtureApp/**/*.swift'], translations: ['Strings/**/*.xcstrings', 'AppCode/**/*.xcstrings'] }); // both walks reach AppCode
    const run = (locked: string[]) => withLocked(['.'], locked, async (root) => configStep(await iosInstallSteps(ictx(root, ios), d())));
    expect(await run([])).toEqual([]);
    expect(await run(['AppPods/Pods', LOCKED])).toEqual([]);
    expect(await run(['AppCode', 'Strings/fr'])).toEqual([{ patch: {}, notes: [`each of AppCode and Strings/fr can't be listed (EACCES), ${time}; make each readable (run chmod u+rx AppCode Strings/fr from the repository root), then plan again`], next: undefined }]);
  });

  // review 1 of #330: the catalogs of the count come from the walk that names links, so one of a name no path can hold is a note
  it('is a note for a linked string catalog whose name no path can hold, too', async () => {
    const notes = (at: string) => withLocked(['.'], [], async (root) => {
      const full = configStep(await iosInstallSteps(ictx(root), d()))[0]!.patch;
      const ios = platform({ ...(full as Partial<PlatformConfig>), translations: ['Strings/**/*.xcstrings'] });
      put(root, 'other/a.xcstrings', '{}');
      mkdirSync(path.join(root, 'Strings'), { recursive: true });
      symlinkSync('../other/a.xcstrings', path.join(root, at));
      return configStep(await iosInstallSteps(ictx(root, ios), d())).flatMap((s) => s.notes);
    });
    expect(await notes('Strings/a.xcstrings')).toEqual([]);
    expect(await notes('Strings/a\\b.xcstrings')).toEqual(['"Strings/a\\\\b.xcstrings" has a backslash in its name, so the time limit of the CI job in .github/workflows/izzy-ds-ios.yml does not count the files there; rename it, then plan again']);
  });

  // review 1 of #273, finding 8: one folder, one line, whichever of the two met it
  const there = (dir: string) => `make the folder readable (run chmod u+rx ${dir} from the repository root)`;
  const both = (dir: string) => `${dir} can't be listed (EACCES), so izzy-ds could not look for an Xcode project there and took FixtureApp.xcodeproj, and the time limit of the CI job in .github/workflows/izzy-ds-ios.yml does not count the files there; ${there(dir)}; if the app's project is there, set platforms.ios.options.project to it; then plan again`;
  const searched = (dir: string) => `${dir} can't be listed (EACCES), so izzy-ds could not look for an Xcode project there and took FixtureApp.xcodeproj; if the app's project is there, ${there(dir)} and set platforms.ios.options.project to it`;

  it('a folder both met is one line that says both; one that either met alone says that', async () => {
    const ios = platform({ source: ['App*/**/*.swift'], translations: ['Pods/**/*.xcstrings'] });
    const steps = await withLocked(['.'], ['AppCode', LOCKED, 'Pods'], async (root) => configStep(await iosInstallSteps(ictx(root, ios), d())));
    expect(steps[0]!.notes).toEqual([both('AppCode'), line('Pods'), searched(LOCKED)]); // the search enters no Pods
  });

  it('is apart from the line of the catalog gate, what to do after the apply, which goes only with a real change of the config', async () => {
    const [step] = await withLocked(['.'], ['Locked'], async (root) => configStep(await iosInstallSteps(ictx(root), d())));
    expect([step!.notes, step!.next]).toEqual([[both('Locked')], [expect.stringContaining('CatalogSourcePackages')]]);
  });
});
