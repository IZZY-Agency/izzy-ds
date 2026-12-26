// `check --tier edit` over the Android adapter, through runCheck (review 2 S4): an edited strings.xml, with the tools
// there, reaches its copy unit. The adapter is androidAdapter with the dependencies src/adapters/android/index.ts hands
// it replaced by controlled ones (test inputs): the pinned tool list is small stand-ins pinned by their own digests (as
// source.test.ts passes them through SourceDeps.tools), so the cache check runs for real; the JDK is a fake answered by a
// fake runner, which starts nothing. What the check needs at edit for a strings.xml alone (the JDK and the detekt
// files, as for a Kotlin file) is issue #145.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { javaLauncherName } from '../../../src/adapters/android/java.js';
import { runAndroidSource } from '../../../src/adapters/android/source.js';
import type { ExternalTool } from '../../../src/adapters/android/tools.js';
import { androidToolVersions } from '../../../src/adapters/android/versions.js';
import { runCheck } from '../../../src/check/run.js';
import { loadCompat } from '../../../src/core/compat.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';
import { testRegistry } from '../../support/fixtures.js';
import { fixtureRoles } from './fixtures.js';

// test input: each pinned tool replaced by a small file pinned by its own digest, its version kept
const stand = (t: ExternalTool) => Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
vi.mock('../../../src/adapters/android/tools.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/adapters/android/tools.js')>();
  const bytes = (t: ExternalTool) => Buffer.from(`test input: ${t.id} ${t.engine} ${t.version}`);
  const { sha256: digest } = await import('../../../src/core/safe-fs.js');
  return {
    ...real,
    ANDROID_EXTERNAL_TOOLS: real.ANDROID_EXTERNAL_TOOLS.map((t) => ({ ...t, file: `fake-${t.file}`, size: bytes(t).length, sha256: digest(bytes(t)) })),
  };
});

const FILE = 'app/src/main/res/values-fr/strings.xml';

async function edit(): Promise<{ results: [string, string][]; calls: string[][] }> {
  const root = realpathSync(tempDir('izzy-android-check-edit-'));
  const cache = realpathSync(tempDir('izzy-android-check-edit-cache-'));
  const jdk = realpathSync(tempDir('izzy-android-check-edit-jdk-'));
  const write = (base: string, rel: string, text: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(base, rel)), { recursive: true });
    writeFileSync(path.join(base, rel), text);
  };
  const { ANDROID_EXTERNAL_TOOLS } = await import('../../../src/adapters/android/tools.js');
  for (const t of ANDROID_EXTERNAL_TOOLS) {
    expect(t.sha256).toBe(sha256(stand(t))); // the stand-ins are in place
    write(cache, `tools/${t.file}`, stand(t));
  }
  chmodSync(cache, 0o700);
  chmodSync(path.join(cache, 'tools'), 0o700);
  write(jdk, `bin/${javaLauncherName()}`, '#!/bin/sh\nexit 1\n'); // never run: the fake runner answers for it
  chmodSync(path.join(jdk, 'bin', javaLauncherName()), 0o755);
  // test input: the kit catalog at compat.json's versions, so only the source tools are in question
  const pins = (await loadCompat()).tools;
  const catalogKeys = ['roborazzi', 'robolectric', 'accessibility-test-framework', 'composable-preview-scanner', 'kotlin', 'android-gradle-plugin-api'];
  write(root, '.izzy-ds/android/gradle/libs.versions.toml', `[versions]\n${catalogKeys.map((k) => `${k} = "${pins[k]}"`).join('\n')}\n`);
  const android = { level: 'strict', source: ['app/src/main/kotlin/**/*.kt'], translations: ['app/src/main/res/values*/strings*.xml'] };
  write(root, '.izzy-ds/config.json', JSON.stringify({ version: 1, role: 'home', prefix: 'izzy', sourceLocale: 'en', locales: ['en', 'fr'], a11yLevel: 'AA', core: { level: 'observe' }, platforms: { android }, outputs: ['android'] }));
  write(root, 'tokens-dist/registry.json', JSON.stringify(testRegistry(['color.text.default'])));
  write(root, 'tokens-dist/android/izzy-ds-material-roles.json', JSON.stringify(fixtureRoles()));
  write(root, 'app/src/main/kotlin/demo/Screen.kt', 'package demo\n\nfun screen() = Unit\n');
  write(root, FILE, '<resources>\n    <string name="saved">Enregistré !</string>\n</resources>\n'); // test input: a copy tell

  const calls: string[][] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args]);
    if (args[0] === '-version') return { code: 0, stdout: '', stderr: 'openjdk version "21.0.5" 2024-10-15\n', timedOut: false, cut: [] };
    return { code: 1, stdout: '', stderr: 'test input: nothing else is started here', timedOut: false, cut: [] };
  };
  const env = { IZZY_DS_CACHE_DIR: cache, IZZY_DS_JAVA_HOME: jdk, PATH: '' };
  const trusted = async () => false;
  const adapter = {
    ...androidAdapter,
    toolVersions: (r: string, stages?: readonly import('../../../src/core/types.js').Stage[]) => androidToolVersions(r, { env, run, trusted }, stages),
    run: (ctx: Parameters<typeof androidAdapter.run>[0], stage: Parameters<typeof androidAdapter.run>[1]) => {
      if (stage !== 'source') throw new Error(`test input: the ${stage} stage is not expected at edit`);
      return runAndroidSource(ctx, { run, env, rulesJar: async (e) => path.join(cache, `izzy-ds-detekt-rules-${e}.jar`), trusted });
    },
  };
  const report = await runCheck({ root, tier: 'edit', scope: { all: false, files: [FILE], components: [] } }, { readOnly: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [] } });
  return { results: report.results.filter((r) => r.scope === 'android').map((r) => [r.unit, r.outcome]), calls };
}

describe('check --tier edit on a Compose app (review 2 S4)', () => {
  it('an edited strings.xml alone reaches its copy unit when the tools are there; only the JDK is probed', async () => {
    const { results, calls } = await edit();
    expect(results).toEqual([[`android:source:copy:${FILE}`, 'fail']]);
    expect(calls).toEqual([[javaLauncherName(), '-version']]);
  });
});
