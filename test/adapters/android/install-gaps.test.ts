// Issue #253: a folder the Android install can't list is said where the install found its project, and named in the refusal
// where it did not. Real modes on a copy of the fixture app (test/fixtures/android/install-app), a test input.
import { chmodSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { AndroidInstallError } from '../../../src/adapters/android/install-io.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { gapLines } from '../../helpers/gap-lines.js';
import { androidProjectConfig, context, copyFixture, KIT_DIR, write } from './install-helpers.js';

const ANY = { variant: 'debug' };
const locked: string[] = [];
const lock = (root: string, rel: string, bits = 0o000): string => {
  locked.unshift(path.join(root, rel));
  chmodSync(path.join(root, rel), bits);
  return root;
};
afterEach(() => {
  for (const p of locked.splice(0)) chmodSync(p, 0o755); // so the temp folder can be removed
});
const plan = (root: string, options: Record<string, unknown>) => androidInstallSteps(context(root, {}, androidProjectConfig(options)), KIT_DIR);
const said = gapLines;
const refusal = async (root: string, options: Record<string, unknown>) => {
  const e: unknown = await plan(root, options).then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(AndroidInstallError);
  return (e as Error).message;
};
const readable = (dir: string) => `make the folder readable (run chmod u+rx ${dir} from the repository root)`;
// several folders with one consequence are one text (review 1 of #329, finding 8)
const each = (dirs: string[]) => ({ closed: `each of ${dirs.join(' and ')} can't be listed (EACCES)`, readable: `make each readable (run chmod u+rx ${dirs.join(' ')} from the repository root)` });
const elsewhere = (dir: string) => `, and izzy-ds could not look everywhere (${dir} can't be listed (EACCES): ${readable(dir)})`;

describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder the Android install cannot list', () => {
  it('no Gradle root found: the refusal names it', async () => {
    expect(await refusal(lock(copyFixture(), 'android'), ANY)).toContain(`no settings.gradle(.kts) is in the repository root or two levels below it${elsewhere('android')}. Set platforms.android.options.gradleRoot`);
  });

  it('several Gradle roots found: the refusal names it too', async () => {
    const root = copyFixture();
    write(root, 'second/settings.gradle.kts', '// test input\n');
    write(root, 'other/x', '');
    expect(await refusal(lock(root, 'other'), ANY)).toContain(`Gradle settings files are in android and second${elsewhere('other')}: izzy-ds will not guess`);
  });

  it('the Gradle root the config names: a refusal, not "has no settings.gradle"', async () => {
    expect(await refusal(lock(copyFixture(), 'android'), { ...ANY, gradleRoot: 'android' })).toBe(`android can't be listed (EACCES), so izzy-ds can't read the Gradle settings; ${readable('android')}, then plan again`);
  });

  it("the app module's folder: a refusal that names it, with the module derived or given", async () => {
    const root = lock(copyFixture(), 'android/app');
    expect(await refusal(root, { ...ANY, gradleRoot: 'android' })).toContain(`applies com.android.application${elsewhere('android/app')}. izzy-ds installs into one module`);
    expect(await refusal(root, { ...ANY, gradleRoot: 'android', module: ':app' })).toBe(`android/app can't be listed (EACCES), so izzy-ds can't tell which file Gradle reads for :app; ${readable('android/app')}, then plan again`);
  });

  it('beside the project it found: it goes on, and a note says what may be in each and which option chooses', async () => {
    const root = copyFixture();
    const settings = 'android/settings.gradle.kts';
    write(root, settings, `${readFileSync(path.join(root, settings), 'utf8')}include(":demo", ":deep:demo")\n`);
    for (const f of ['other/x', 'android/tools/x', 'android/demo/x', 'android/deep/demo/x']) write(root, f, '');
    for (const d of ['other', 'android/tools', 'android/demo', 'android/deep']) lock(root, d);
    const gradle = `other can't be listed (EACCES), so izzy-ds took android as the Gradle root, and another may be in that folder; if the app's project is there, ${readable('other')} and set platforms.android.options.gradleRoot to it`;
    const two = each(['android/deep', 'android/demo']);
    const module = `${two.closed}, so izzy-ds took :app as the app module, and another may be in that folder; if the app is there, ${two.readable} and set platforms.android.options.module to its module`;
    const unread = (dir: string) => `${dir} can't be listed (EACCES), so izzy-ds did not read the Gradle files there; ${readable(dir)}, then plan again`;
    // no include names android/tools, so no app module is in it
    expect(said(await plan(root, ANY))).toEqual([module, unread('android/tools'), gradle]);
    // with both options set nothing was chosen
    expect(said(await plan(root, { ...ANY, gradleRoot: 'android', module: ':app' }))).toEqual([
      "each of android/deep, android/demo and android/tools can't be listed (EACCES), so izzy-ds did not read the Gradle files there; make each readable (run chmod u+rx android/deep android/demo android/tools from the repository root), then plan again",
    ]);
  });

  it('a source folder: no gallery object is created over one that may be there', async () => {
    const root = copyFixture();
    const creates = (steps: PlanStep[]) => steps.flatMap((s) => (s.kind === 'create' && s.path.startsWith('android/app/src/debug/kotlin/') ? [s.path] : []));
    const options = { ...ANY, gradleRoot: 'android', module: ':app' };
    expect(creates(await plan(root, options))).toHaveLength(1);
    write(root, 'android/app/src/debug/kotlin/hidden/x', '');
    lock(root, 'android/app/src/debug/kotlin/hidden');
    const steps = await plan(root, options);
    expect(creates(steps)).toEqual([]);
    expect(said(steps).filter((l) => l.includes('gallery'))).toEqual([expect.stringMatching(/^android\/app\/src\/debug\/kotlin\/hidden can't be listed \(EACCES\), so izzy-ds can't tell whether \S+ is declared there and created no gallery object; make the folder readable/)]);
  });

  it("the version catalog's folder: the refusal names the folder, not the file's mode", async () => {
    expect(await refusal(lock(copyFixture(), 'android/gradle'), ANY)).toBe(`android/gradle can't be listed (EACCES), so izzy-ds can't read android/gradle/libs.versions.toml, which it needs to decide its edits; ${readable('android/gradle')}, then plan again`);
    // the folder is fine here: the file is what to change
    expect(await refusal(lock(copyFixture(), 'android/gradle/libs.versions.toml'), ANY)).toContain('Make android/gradle/libs.versions.toml a file you can read');
  });

  describe('a check that protects the edit', () => {
    const VERSIONED = 'plugins {\n    id("com.android.library")\n    id("io.github.takahirom.roborazzi") version "1.77.0"\n}\n'; // test input
    const PLAIN = 'plugins {\n    id("com.android.library")\n}\n'; // test input
    const withProject = (include: string, dir: string, build: string): string => {
      const root = copyFixture();
      const settings = 'android/settings.gradle.kts';
      write(root, settings, `${readFileSync(path.join(root, settings), 'utf8')}include("${include}")\n`);
      write(root, `${dir}/build.gradle.kts`, build);
      return root;
    };
    const APP = { ...ANY, gradleRoot: 'android', module: ':app' };

    it('a project inside the module that cannot be read: the plugin is not added over it', async () => {
      expect(await refusal(withProject(':app:screens', 'android/app/screens', VERSIONED), APP)).toContain('asks for Roborazzi with a version of its own');
      const why = (dir: string, problem = "can't be listed") => `${dir} ${problem} (EACCES), so izzy-ds can't tell whether a project in it, inside :app, asks for Roborazzi with a version of its own, which Gradle refuses beside the kit; ${readable(dir)}, then plan again`;
      expect(await refusal(lock(withProject(':app:screens', 'android/app/screens', PLAIN), 'android/app/screens'), APP)).toBe(why('android/app/screens'));
      // the folder that blocks is above the project's own
      expect(await refusal(lock(withProject(':app:a:b', 'android/app/a/b', PLAIN), 'android/app/a'), APP)).toBe(why('android/app/a'));
      expect(await refusal(lock(withProject(':app:a:b', 'android/app/a/b', PLAIN), 'android/app/a', 0o644), APP)).toBe(why('android/app/a', "can't be entered"));
    });

    it('a project inside the module whose folder can be entered and not listed is read by name', async () => {
      const folder = 'android/app/screens';
      expect(await refusal(lock(withProject(':app:screens', folder, VERSIONED), folder, 0o311), APP)).toContain(`${folder}/build.gradle.kts, line 3 asks for Roborazzi with a version of its own`);
      await plan(lock(withProject(':app:screens', folder, PLAIN), folder, 0o311), APP);
    });

    it('where the settings do not read for certain, any folder of the module may hold such a project', async () => {
      const root = copyFixture();
      const settings = 'android/settings.gradle.kts';
      write(root, settings, `${readFileSync(path.join(root, settings), 'utf8')}include(extra)\n`);
      write(root, 'android/app/screens/build.gradle.kts', PLAIN);
      write(root, 'android/other/x', '');
      lock(root, 'android/other'); // outside the module: no project the check is about
      await plan(root, APP);
      expect(await refusal(lock(root, 'android/app/screens'), APP)).toMatch(
        /^android\/app\/screens can't be listed \(EACCES\), so izzy-ds can't rule out a project in it, inside :app, that asks for Roborazzi with a version of its own, which Gradle refuses beside the kit: android\/settings\.gradle\.kts, line \d+: an include izzy-ds cannot read as a list of literal project paths; make the folder readable \(run chmod u\+rx android\/app\/screens from the repository root\), or write each include in android\/settings\.gradle\.kts as a literal project path \(include\(":app"\)\), then plan again$/);
    });

    // review 2 of #288, finding 2: a moved project is not looked for, readable or not, and the same line says so
    it('a project the settings move: its locked folder is a note, and nothing more is left for after the apply', async () => {
      const root = copyFixture();
      const settings = 'android/settings.gradle.kts';
      write(root, settings, `${readFileSync(path.join(root, settings), 'utf8')}include(":app:screens")\nproject(":app:screens").projectDir = file("screens")\n`);
      write(root, 'android/screens/build.gradle.kts', VERSIONED);
      const after = (steps: PlanStep[]) => steps.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : []));
      const readable_ = await plan(root, APP);
      expect(after(readable_).filter((l) => l.includes(':app:screens'))).toEqual([expect.stringContaining("izzy-ds did not look for a Roborazzi with a version of its own in that project's build file")]);
      const locked_ = await plan(lock(root, 'android/screens'), APP);
      expect(after(locked_)).toEqual(after(readable_));
      expect([said(readable_), said(locked_)]).toEqual([[], [`android/screens can't be listed (EACCES), so izzy-ds did not read the Gradle files there; ${readable('android/screens')}, then plan again`]]);
    });

    it("the kit declared at the root: no other project's Roborazzi may be hidden", async () => {
      const root = withProject(':lib', 'android/lib', PLAIN);
      const build = 'android/build.gradle.kts';
      write(root, build, readFileSync(path.join(root, build), 'utf8').replace('plugins {\n', 'plugins {\n    id("agency.izzy.ds.android") apply false\n'));
      await plan(root, APP);
      expect(await refusal(lock(root, 'android/lib'), APP)).toBe(`android/lib can't be listed (EACCES), so izzy-ds can't tell whether a project in it asks for Roborazzi with a version of its own, which Gradle refuses beside the kit's plugin id in android/build.gradle.kts; ${readable('android/lib')}, then plan again`);
    });
  });

  it('a gallery that was found: it stays, and the folder that may hold another one is said', async () => {
    const root = copyFixture();
    const options = { ...ANY, gradleRoot: 'android', module: ':app' };
    const made = (await plan(root, options)).find((s) => s.kind === 'create' && s.path.startsWith('android/app/src/debug/kotlin/'));
    if (made?.kind !== 'create') throw new Error('no gallery object in the plan');
    write(root, made.path, made.contents);
    write(root, 'android/app/src/debug/kotlin/hidden/x', '');
    lock(root, 'android/app/src/debug/kotlin/hidden');
    expect(said(await plan(root, options)).filter((l) => l.includes('gallery') || l.includes('declared'))).toEqual([expect.stringMatching(/^android\/app\/src\/debug\/kotlin\/hidden can't be listed \(EACCES\), so izzy-ds can't tell whether \S+, which it found in \S+\.kt, is declared there too; make the folder readable/)]);
  });

  it('a source folder that can be listed and not entered holds sources that were not read', async () => {
    const root = copyFixture();
    write(root, 'android/app/src/debug/kotlin/hidden/A.kt', 'package hidden\n');
    lock(root, 'android/app/src/debug/kotlin/hidden', 0o644);
    const steps = await plan(root, { ...ANY, gradleRoot: 'android', module: ':app' });
    expect(said(steps).filter((l) => l.includes('gallery'))).toEqual([expect.stringMatching(/hidden can't be entered \(EACCES\), so izzy-ds can't tell whether \S+ is declared there and created no gallery object/)]);
  });
});
