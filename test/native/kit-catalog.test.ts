import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { kitFiles, renderKitCatalog } from '../../src/adapters/android/kit-catalog.js';
import { loadCompat } from '../../src/core/compat.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const KIT = 'native/android/kit';
const CATALOG = `${KIT}/gradle/libs.versions.toml`;

describe('the Android kit catalog', () => {
  // The committed catalog is renderKitCatalog's output, never edited by hand: UPDATE_KIT_CATALOG=1 rewrites it.
  it('native/android/kit/gradle/libs.versions.toml equals renderKitCatalog(compat.json)', async () => {
    const expected = renderKitCatalog(await loadCompat());
    if (process.env.UPDATE_KIT_CATALOG === '1') {
      await writeFileSafe(ROOT, CATALOG, expected);
      return;
    }
    expect(readFileSync(`${ROOT}${CATALOG}`, 'utf8')).toBe(expected);
  });

  it('kit-files.json ships the plugin and the injected sources, and nothing of its tests or build output', async () => {
    const files = await kitFiles(`${ROOT}${KIT}`);
    expect(files).toContain('settings.gradle.kts');
    expect(files).toContain('build.gradle.kts');
    expect(files).toContain('kit-files.json');
    expect(files).toContain('src/main/kotlin/agency/izzy/ds/gradle/IzzyDsAndroidPlugin.kt');
    expect(files).toContain('sources/debug/kotlin/agency/izzy/ds/kit/IzzyDsGalleryActivity.kt');
    expect(files).toContain('sources/debug/res/values/izzy_ds_canary.xml');
    // Task 19: the ATF result shape both run modes share, and the JVM capability tests a run compiles
    expect(files).toContain('sources/shared/kotlin/agency/izzy/ds/kit/AtfResults.kt');
    expect(files).toContain('sources/test/kotlin/agency/izzy/ds/kit/JvmAtf.kt');
    expect(files).toContain('sources/test/kotlin/agency/izzy/ds/kit/IzzyDsJvmCapabilityTest.kt');
    // Task 20: the emulator's validator and test-storage writer, and its capability test
    expect(files).toContain('sources/androidTest/kotlin/agency/izzy/ds/kit/EmulatorAtf.kt');
    expect(files).toContain('sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsEmulatorCapabilityTest.kt');
    // Task 22: the JVM preview tester, its self-test, and the run model, matrix reader and result writer both run modes share
    for (const shared of ['RenderModel', 'Json', 'RenderMatrixReader', 'ResultWriter']) {
      expect(files).toContain(`sources/shared/kotlin/agency/izzy/ds/kit/${shared}.kt`);
    }
    expect(files).toContain('sources/test/kotlin/agency/izzy/ds/kit/IzzyDsPreviewTester.kt');
    expect(files).toContain('sources/test/kotlin/agency/izzy/ds/kit/IzzyDsKitSelfTest.kt');
    // Task 24: the emulator's gallery accessibility test, and what both engines share to audit a unit
    for (const shared of ['AtfRun', 'UnitFacts']) expect(files).toContain(`sources/shared/kotlin/agency/izzy/ds/kit/${shared}.kt`);
    expect(files).toContain('sources/androidTest/kotlin/agency/izzy/ds/kit/IzzyDsGalleryA11yTest.kt');
    // the catalog is rendered at install, not copied
    expect(files).not.toContain('gradle/libs.versions.toml');
    for (const f of files) expect(f).not.toMatch(/^(build|\.gradle|\.kotlin|src\/test)\//);
  });

  // P19: every tracked kit file either ships or is left out on purpose, so a new file can't be forgotten.
  it('kit-files.json ships every tracked kit file except the explicit exclusions', async () => {
    const NOT_SHIPPED = [
      /^src\/test\//, // the kit's own tests and fixtures
      /^gradle\/libs\.versions\.toml$/, // rendered by renderKitCatalog at install, never copied
    ];
    const tracked = execFileSync('git', ['ls-files', '-z', '--', KIT], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((f) => f !== '')
      .map((f) => f.slice(KIT.length + 1));
    const expected = tracked.filter((f) => !NOT_SHIPPED.some((re) => re.test(f))).sort();
    expect(await kitFiles(`${ROOT}${KIT}`)).toEqual(expected);
  });

  it('no shipped kit file holds a machine path or a user name', async () => {
    for (const f of await kitFiles(`${ROOT}${KIT}`)) {
      const text = readFileSync(`${ROOT}${KIT}/${f}`, 'utf8');
      expect(text, f).not.toMatch(/\/Users\/|\/home\/[a-z]|[A-Z]:\\\\|\/private\/tmp|\.gradle\/caches/);
    }
  });

  // issue #121: a kit read in part is a broken installation, not a smaller kit
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a kit folder that cannot be listed is an error that names it', async () => {
    const kit = tempDir('izzy-ds-kit-files-');
    mkdirSync(path.join(kit, 'src/locked'), { recursive: true });
    for (const f of ['src/a.kt', 'src/locked/b.kt']) writeFileSync(path.join(kit, f), '// test input\n');
    writeFileSync(path.join(kit, 'kit-files.json'), '["src/**/*.kt"]');
    chmodSync(path.join(kit, 'src/locked'), 0o000);
    try {
      await expect(kitFiles(kit)).rejects.toThrow(`the Android kit in ${kit} can't be read whole: src/locked can't be listed (EACCES); reinstall izzy-ds`);
    } finally {
      chmodSync(path.join(kit, 'src/locked'), 0o755);
    }
    expect(await kitFiles(kit)).toEqual(['src/a.kt', 'src/locked/b.kt']);
  });
});
