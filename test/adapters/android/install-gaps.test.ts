// Issue #253: a folder the Android install can't list is said where the install found its project, and named in the refusal
// where it did not. Real modes on a copy of the fixture app (test/fixtures/android/install-app), a test input.
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { AndroidInstallError } from '../../../src/adapters/android/install-io.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { androidProjectConfig, context, copyFixture, KIT_DIR, write } from './install-helpers.js';

const ANY = { variant: 'debug' };
const locked: string[] = [];
const lock = (root: string, rel: string): string => {
  locked.unshift(path.join(root, rel));
  chmodSync(path.join(root, rel), 0o000);
  return root;
};
afterEach(() => {
  for (const p of locked.splice(0)) chmodSync(p, 0o755); // so the temp folder can be removed
});
const plan = (root: string, options: Record<string, unknown>) => androidInstallSteps(context(root, {}, androidProjectConfig(options)), KIT_DIR);
const next = (steps: PlanStep[]) => steps.flatMap((s) => (s.kind === 'set-platform-config' ? (s.next ?? []) : [])).filter((l) => l.includes("can't be"));
const refusal = async (root: string, options: Record<string, unknown>) => {
  const e: unknown = await plan(root, options).then(() => null, (err: unknown) => err);
  expect(e).toBeInstanceOf(AndroidInstallError);
  return (e as Error).message;
};
const readable = (dir: string) => `make the folder readable (run chmod u+rx ${dir} from the repository root)`;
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

  it('beside the project it found: it goes on, and a next line names each', async () => {
    const root = copyFixture();
    write(root, 'other/x', '');
    write(root, 'android/tools/x', '');
    lock(root, 'other');
    lock(root, 'android/tools');
    const outside = `other can't be listed (EACCES), so izzy-ds could not look for a Gradle project there and took android; if the app's project is there, ${readable('other')} and set platforms.android.options.gradleRoot to it`;
    const inside = (took: string) => `android/tools can't be listed (EACCES), so izzy-ds did not read the Gradle files there${took}; ${readable('android/tools')}, then plan again`;
    expect(next(await plan(root, ANY))).toEqual([outside, inside(' and took :app for the app')]);
    expect(next(await plan(root, { ...ANY, gradleRoot: 'android', module: ':app' }))).toEqual([inside('')]);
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
    expect(next(steps).filter((l) => l.includes('gallery'))).toEqual([expect.stringMatching(/^android\/app\/src\/debug\/kotlin\/hidden can't be listed \(EACCES\), so izzy-ds can't tell whether \S+ is declared there and created no gallery object; make the folder readable/)]);
  });

  it("the version catalog's folder: the refusal names the folder, not the file's mode", async () => {
    expect(await refusal(lock(copyFixture(), 'android/gradle'), ANY)).toBe(`android/gradle can't be listed (EACCES), so izzy-ds can't read android/gradle/libs.versions.toml, which it needs to decide its edits; ${readable('android/gradle')}, then plan again`);
    // the folder is fine here: the file is what to change
    expect(await refusal(lock(copyFixture(), 'android/gradle/libs.versions.toml'), ANY)).toContain('Make android/gradle/libs.versions.toml a file you can read');
  });
});
