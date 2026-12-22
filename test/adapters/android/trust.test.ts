// What the trust store digests for Android (Plan 6 Task 11): the pinned detekt JARs, the bundled rules JARs and, when the
// project names its own JDK, every regular file of that JDK. src/core/trust-executables.ts lists it.
// The JARs the store verifies are small test files. The package root is one the test makes and passes as the resolver's
// third argument, the package the trust store resolved (review codex-1 R06), with a native manifest of its own: a
// checkout has no native-dist/ until the native build runs, and CI builds none for these tests.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { trustExecutables } from '../../../src/core/trust-executables.js';
import { computeTrustSnapshot, recordTrust, verifyTrust } from '../../../src/lifecycle/trust/store.js';
import { androidTrustExecutables, androidTrustResolver, javaHomeFiles } from '../../../src/adapters/android/trust.js';
import { ANDROID_EXTERNAL_TOOLS, toolsFor } from '../../../src/adapters/android/tools.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig } from './fixtures.js';

afterEach(() => {
  trustExecutables.length = 0;
});

const sha = (b: string | Uint8Array) => `sha256:${createHash('sha256').update(b).digest('hex')}`;
const withAndroid = (options: Record<string, unknown> = {}) =>
  androidConfig({ platforms: { android: { level: 'strict', source: [], generated: [], components: [], galleries: [], translations: [], options } } });

// test input: a JDK folder with a launcher the way locateJava wants it (an executable bin/java) and other files
function fakeJdk(): string {
  const home = fs.realpathSync.native(tempDir('izzy-android-jdk-'));
  fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(home, 'lib/server'), { recursive: true });
  fs.writeFileSync(path.join(home, 'bin/java'), '#!/bin/sh\n# test input: a JDK launcher\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, 'lib/modules'), 'test input: the module image\n');
  fs.writeFileSync(path.join(home, 'lib/server/libjvm.so'), 'test input: the VM\n');
  fs.writeFileSync(path.join(home, 'release'), 'JAVA_VERSION="21"\n');
  return home;
}

// test input: a package root holding only a native manifest that pins the two rules JARs (the digests are test inputs)
const RULES = { v1: sha('test input: the v1 rules JAR'), v2: sha('test input: the v2 rules JAR') };
function fakePackage(files: Record<string, string> = { 'native-dist/android/izzy-ds-detekt-rules-v1.jar': RULES.v1, 'native-dist/android/izzy-ds-detekt-rules-v2.jar': RULES.v2 }): string {
  const pkg = fs.realpathSync.native(tempDir('izzy-android-pkg-'));
  fs.mkdirSync(path.join(pkg, 'native-dist'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files }));
  return pkg;
}

// test input: the package root the trust store resolved, its third argument (review codex-1 R06 on the iOS branch). This
// resolver still reads deps.pkgRoot (Android adopts the argument on its own branch), so the lists below are as on main.
const STORE_PKG = '/test-input/store-resolved-package';

describe('androidTrustResolver', () => {
  it('lists nothing for a project with no Android platform', async () => {
    const resolver = androidTrustResolver({ env: { IZZY_DS_CACHE_DIR: '/cache' } });
    expect(await resolver('/repo', androidConfig(), fakePackage())).toEqual([]);
  });

  it("lists both detekt CLI JARs at the cache with the pinned digests, and both rules JARs with the package's manifest digests", async () => {
    const env = { IZZY_DS_CACHE_DIR: '/cache' };
    const pkg = fakePackage();
    const list = await androidTrustResolver({ env })('/repo', withAndroid(), pkg);
    const cli = toolsFor(null, false);
    expect(cli.map((t) => t.id)).toEqual(['detekt-cli', 'detekt-cli']);
    for (const t of cli) expect(list).toContainEqual({ path: `/cache/tools/${t.file}`, expected: t.sha256, starts: true });
    for (const engine of ['v1', 'v2'] as const) {
      expect(list).toContainEqual({ path: path.join(pkg, `native-dist/android/izzy-ds-detekt-rules-${engine}.jar`), expected: RULES[engine] });
    }
    expect(list).toHaveLength(4);
  });

  it('offers no launch when the package has no native build, or its manifest lacks a rules JAR', async () => {
    const env = { IZZY_DS_CACHE_DIR: '/cache' };
    const empty = fs.realpathSync.native(tempDir('izzy-android-pkg-empty-'));
    expect(await androidTrustResolver({ env })('/repo', withAndroid(), empty)).toEqual([]);
    const half = fakePackage({ 'native-dist/android/izzy-ds-detekt-rules-v1.jar': RULES.v1 });
    expect(await androidTrustResolver({ env })('/repo', withAndroid(), half)).toEqual([]);
  });

  it('adds the compose-rules JARs only when the project turns them on', async () => {
    const env = { IZZY_DS_CACHE_DIR: '/cache' };
    const list = await androidTrustResolver({ env })('/repo', withAndroid({ composeRules: true }), fakePackage());
    const optional = ANDROID_EXTERNAL_TOOLS.filter((t) => t.optional);
    expect(optional.length).toBeGreaterThan(0);
    for (const t of optional) expect(list).toContainEqual({ path: `/cache/tools/${t.file}`, expected: t.sha256 });
    // what a launch starts: the two detekt CLI JARs only; the compose-rules and rules JARs are what detekt reads
    expect(list.filter((e) => e.starts === true).map((e) => e.path).sort()).toEqual(toolsFor(null, false).map((t) => `/cache/tools/${t.file}`).sort());
    expect(list).toHaveLength(4 + optional.length);
  });

  it('lists a JDK only when it comes from platforms.android.options.javaHome: every regular file, as the config spells the path', async () => {
    const home = fakeJdk();
    const env = { IZZY_DS_CACHE_DIR: '/cache' };
    const pkgRoot = fakePackage();
    const list = await androidTrustResolver({ env })('/repo', withAndroid({ javaHome: home }), pkgRoot);
    const jdk = list.filter((e) => e.path.startsWith(`${home}/`)).map((e) => e.path).sort();
    expect(jdk).toEqual([`${home}/bin/java`, `${home}/lib/modules`, `${home}/lib/server/libjvm.so`, `${home}/release`]);
    // of the JDK, only the launcher is what a launch starts; the files beside it are what it reads
    expect(list.find((e) => e.path === `${home}/bin/java`)).toEqual({ path: `${home}/bin/java`, starts: true });
    expect(list.filter((e) => e.starts === true && e.path.startsWith(`${home}/`)).map((e) => e.path)).toEqual([`${home}/bin/java`]);
    // a JDK that the environment names (JAVA_HOME, IZZY_DS_JAVA_HOME or PATH) is not this project's choice: not listed
    const viaEnv = await androidTrustResolver({ env: { ...env, JAVA_HOME: home } })('/repo', withAndroid(), pkgRoot);
    expect(viaEnv).toHaveLength(4);
    expect(viaEnv.filter((e) => e.path.startsWith(home))).toEqual([]);
  });

  it('is the one the registration appends, over the process environment', () => {
    expect(typeof androidTrustExecutables).toBe('function');
  });
});

describe('javaHomeFiles', () => {
  it('lists a link to a file inside the home under its own path (the store records where it resolves)', async () => {
    const home = fakeJdk();
    fs.symlinkSync('modules', path.join(home, 'lib/alias'));
    const files = (await javaHomeFiles(home, '/repo')).map((e) => e.path);
    expect(files).toContain(`${home}/lib/alias`);
    expect(files).toContain(`${home}/lib/modules`);
  });

  it('walks a link to a folder inside the home under its own path, and stops at a cycle', async () => {
    const home = fakeJdk();
    fs.symlinkSync('server', path.join(home, 'lib/vm'));
    fs.symlinkSync('..', path.join(home, 'lib/up')); // test input: a link back to the home itself
    const files = (await javaHomeFiles(home, '/repo')).map((e) => e.path);
    expect(files).toContain(`${home}/lib/vm/libjvm.so`);
    expect(files).toContain(`${home}/lib/server/libjvm.so`);
    expect(files.filter((f) => f.includes('/up/'))).toEqual([]);
  });

  it('refuses a link that leaves the home, an unreadable folder, the root folder and a home that holds the repository', async () => {
    const out = fakeJdk();
    const outside = tempDir('izzy-android-outside-');
    fs.writeFileSync(path.join(outside, 'x'), 'test input\n');
    fs.symlinkSync(path.join(outside, 'x'), path.join(out, 'lib/escape'));
    await expect(javaHomeFiles(out, '/repo')).rejects.toThrow(/javaHome[^]*lib\/escape|lib\/escape[^]*javaHome/);
    const closed = fakeJdk();
    fs.mkdirSync(path.join(closed, 'secret'));
    fs.chmodSync(path.join(closed, 'secret'), 0o000);
    try {
      if (process.getuid?.() !== 0) await expect(javaHomeFiles(closed, '/repo')).rejects.toThrow(/javaHome[^]*secret|secret[^]*javaHome/);
    } finally {
      fs.chmodSync(path.join(closed, 'secret'), 0o755);
    }
    await expect(javaHomeFiles('/', '/repo')).rejects.toThrow(/javaHome/);
    const home = fakeJdk();
    fs.mkdirSync(path.join(home, 'repo'));
    await expect(javaHomeFiles(home, path.join(home, 'repo'))).rejects.toThrow(/javaHome[^]*repository|repository[^]*javaHome/);
  });
});

// The store digests what the resolver returns: a file added to the JDK, or removed from it, after trust is a difference.
describe('the trust store over the JDK set', () => {
  function installed() {
    const root = fs.realpathSync.native(tempDir('izzy-android-trust-'));
    const w = (rel: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), text);
    };
    w('.izzy-ds/config.json', JSON.stringify({ version: 1, role: 'both', packageDir: '.', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }));
    w('package.json', JSON.stringify({ name: 'app', private: true, devDependencies: { 'izzy-ds': '0.1.0' } }));
    const pkg = 'node_modules/izzy-ds';
    w(`${pkg}/package.json`, JSON.stringify({ name: 'izzy-ds', version: '0.1.0', bin: { 'izzy-ds': 'dist/cli/index.js' } }));
    w(`${pkg}/dist/cli/index.js`, '#!/usr/bin/env node\n// test input\n');
    w(`${pkg}/native-dist/manifest.json`, JSON.stringify({ version: 1, files: {} }));
    w(`${pkg}/skills/izzy-ds/SKILL.md`, '# test input\n');
    w(`${pkg}/templates/agents/agents-block.md`, 'test input\n');
    w(`${pkg}/compat.json`, '{"tools":{}}\n');
    w('.izzy-ds/manifest.json', JSON.stringify({ version: 1, kit: '0.1.0', files: {}, blocks: {} }));
    const home = fs.realpathSync.native(tempDir('izzy-android-trust-home-'));
    return { root, env: { XDG_CONFIG_HOME: home } as NodeJS.ProcessEnv };
  }

  it('records the JDK files, and a file added or removed afterwards makes the repository untrusted', async () => {
    const jdk = fakeJdk();
    const { root, env } = installed();
    trustExecutables.push(async () => javaHomeFiles(jdk, root));
    await recordTrust(await computeTrustSnapshot(root), '2026-12-15T10:00:00.000Z', env);
    expect(await verifyTrust(root, env)).toEqual({ trusted: true, reasons: [] });
    fs.writeFileSync(path.join(jdk, 'lib/planted.so'), 'test input: a planted library\n');
    expect((await verifyTrust(root, env)).trusted).toBe(false);
    fs.rmSync(path.join(jdk, 'lib/planted.so'));
    expect((await verifyTrust(root, env)).trusted).toBe(true);
    fs.rmSync(path.join(jdk, 'lib/modules'));
    expect((await verifyTrust(root, env)).trusted).toBe(false);
  });

  it('an alias moved between two unchanged files makes the repository untrusted', async () => {
    const jdk = fakeJdk();
    fs.symlinkSync('modules', path.join(jdk, 'lib/alias'));
    const { root, env } = installed();
    trustExecutables.push(async () => javaHomeFiles(jdk, root));
    await recordTrust(await computeTrustSnapshot(root), '2026-12-15T10:00:00.000Z', env);
    expect(await verifyTrust(root, env)).toEqual({ trusted: true, reasons: [] });
    fs.rmSync(path.join(jdk, 'lib/alias'));
    fs.symlinkSync('server/libjvm.so', path.join(jdk, 'lib/alias'));
    expect((await verifyTrust(root, env)).trusted).toBe(false);
  });

  it('a changed byte of a JDK file is an untrusted repository too', async () => {
    const jdk = fakeJdk();
    const { root, env } = installed();
    trustExecutables.push(async () => javaHomeFiles(jdk, root));
    await recordTrust(await computeTrustSnapshot(root), '2026-12-15T10:00:00.000Z', env);
    fs.writeFileSync(path.join(jdk, 'release'), `${sha('x')}\n`);
    expect((await verifyTrust(root, env)).trusted).toBe(false);
  });
});
