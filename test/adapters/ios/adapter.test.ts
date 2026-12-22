// The registered iOS adapter (Plan 5 Task 11): one entry in the adapter list and one in the trust resolvers, each method
// handing its task's function the real dependencies. Every config, manifest and file here is a test input.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adapters } from '../../../src/adapters/index.js';
import { defaultIosDeps } from '../../../src/adapters/ios/deps.js';
import { detectIos } from '../../../src/adapters/ios/detect.js';
import { createIosAdapter, iosAdapter } from '../../../src/adapters/ios/index.js';
import { iosOptionsSchema, iosOutputOptionsSchema, type IosOptions } from '../../../src/adapters/ios/options.js';
import { scanIos } from '../../../src/adapters/ios/scan.js';
import { SWIFTLINT_BIN, SWIFTLINT_SHA256 } from '../../../src/adapters/ios/toolchain.js';
import { iosTokenOutput } from '../../../src/adapters/ios/tokens/output.js';
import { iosTrustExecutables } from '../../../src/adapters/ios/trust.js';
import { prepareAdapters } from '../../../src/check/prepare.js';
import { ToolRefusals } from '../../../src/check/tool-refusals.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { trustExecutables } from '../../../src/core/trust-executables.js';
import { testConfig, testRegistry } from '../../support/fixtures.js';
import { tempDir } from '../../helpers/temp.js';
import { deps, fakeXcode, repo, tools } from './source/support.js';

// test input: options an iOS app could configure
const OPTIONS = {
  project: 'App.xcodeproj',
  scheme: 'App',
  appTarget: 'App',
  bundleId: 'agency.izzy.testinput',
  catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }],
  snapshots: 'Snapshots',
};
const IOS = { level: 'baseline', source: ['App/**/*.swift'], generated: [], components: [], galleries: [], translations: [], options: OPTIONS };
const iosConfig = (ios: Record<string, unknown> = IOS) => testConfig({ platforms: { ios }, outputs: ['ios'] });

function writeConfig(root: string, ios: Record<string, unknown> | null): void {
  mkdirSync(path.join(root, '.izzy-ds'), { recursive: true });
  const config = { version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } };
  writeFileSync(path.join(root, '.izzy-ds/config.json'), JSON.stringify(ios === null ? config : { ...config, platforms: { ios }, outputs: ['ios'] }));
}

// test input: a package root holding a checker, its rules and (optionally) a manifest naming them
function pkgRoot(manifest: Record<string, string> | null): { root: string; checker: string; rules: string } {
  const root = tempDir('ios-trust-pkg-');
  mkdirSync(path.join(root, 'native-dist/ios'), { recursive: true });
  const checker = new TextEncoder().encode('test input: not a real checker\n');
  const rules = new TextEncoder().encode('{"test":"input"}\n');
  writeFileSync(path.join(root, 'native-dist/ios/izzy-ds-swift-check'), checker);
  writeFileSync(path.join(root, 'native-dist/ios/rules.json'), rules);
  const digests: Record<string, string> = {
    'native-dist/ios/izzy-ds-swift-check': sha256(checker),
    'native-dist/ios/rules.json': sha256(rules),
  };
  if (manifest !== null) {
    const files = Object.fromEntries(Object.entries({ ...digests, ...manifest }).filter(([, v]) => v !== ''));
    writeFileSync(path.join(root, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files }));
  }
  return { root, checker: digests['native-dist/ios/izzy-ds-swift-check']!, rules: digests['native-dist/ios/rules.json']! };
}

// toolVersions' result, or what a ToolRefusals carries: the versions it read and the tools it refused
async function versionsOf(root: string, adapter = iosAdapter): Promise<{ versions: Record<string, string | null>; refused: string[] }> {
  try {
    return { versions: await adapter.toolVersions(root), refused: [] };
  } catch (err) {
    if (!(err instanceof ToolRefusals)) throw err;
    return { versions: { ...err.versions }, refused: [...err.refusals.keys()] };
  }
}

describe('iosAdapter', () => {
  it('is registered once, for ios, on macOS only, with the Task 1 schemas and the Task 2 token output', () => {
    expect(adapters.filter((a) => a.platform === 'ios')).toEqual([iosAdapter]);
    expect(iosAdapter.hosts).toEqual(['darwin']);
    expect(iosAdapter.optionsSchema).toBe(iosOptionsSchema);
    expect(iosAdapter.outputOptionsSchema).toBe(iosOutputOptionsSchema);
    expect(iosAdapter.tokenOutput).toBe(iosTokenOutput);
    expect(iosAdapter.detect).toBe(detectIos);
    expect(iosAdapter.scanNotBuilt).toBeUndefined();
  });

  it('lists its trust resolver once', () => {
    expect(trustExecutables.filter((r) => r === iosTrustExecutables)).toHaveLength(1);
  });

  it('resolves no import closures in v1', async () => {
    const ctx = { root: tempDir('ios-deps-'), config: iosConfig(), options: iosOptionsSchema.parse(OPTIONS), registry: testRegistry([]), specs: [], tier: 'pr', scope: { all: true } } as AdapterContext<IosOptions>;
    expect(await iosAdapter.dependencies(ctx, ['App/ContentView.swift'])).toBeNull();
  });

  // Task 11 real run: runCheck makes every toolVersions key that compat.json doesn't pin an error unit and stops the
  // platform (src/check/run.ts compareCompat), and Xcode is kept out of compat.json on purpose (the snapshot pin is
  // PINNED_XCODE), so the adapter gives only the two pinned tools. Review codex-1 R22: controlled dependencies, not this
  // Mac's tools; the versions returned and the tools refused are separate.
  const pinned = (): Record<string, string> => (JSON.parse(readFileSync(path.join(packageRoot(), 'compat.json'), 'utf8')) as { tools: Record<string, string> }).tools;
  const adapterWith = (over: Parameters<typeof deps>[1]) => createIosAdapter(() => deps(tools().exec, over));
  it.each([
    ['a full Xcode and the resolved SwiftLint', true, {}, ['swift-snapshot-testing', 'swiftlint'], []],
    ['no resolved SwiftLint', false, {}, ['swift-snapshot-testing'], ['swiftlint']],
    ['the Command Line Tools alone (no full Xcode)', true, { env: { PATH: '/usr/bin' } }, ['swift-snapshot-testing'], ['xcode']],
    ['a DEVELOPER_DIR that is no Xcode', true, { env: { DEVELOPER_DIR: '/nonexistent', PATH: '/usr/bin' } }, ['swift-snapshot-testing'], ['xcode']],
  ] as const)('on macOS with %s: the versions it read, each pinned in the shipped compat.json, and the tools it refused', async (_, swiftlint, over, versions, refused) => {
    const root = swiftlint ? await repo({}) : tempDir('ios-versions-');
    writeConfig(root, IOS);
    const got = await versionsOf(root, adapterWith(over));
    expect({ versions: Object.keys(got.versions).sort(), refused: got.refused }).toEqual({ versions, refused });
    expect(Object.keys(got.versions).filter((k) => !Object.hasOwn(pinned(), k))).toEqual([]);
  });

  it('off macOS: both versions null, nothing refused and nothing started', async () => {
    const { exec, calls } = tools();
    const root = tempDir('ios-versions-linux-');
    writeConfig(root, IOS);
    expect(await versionsOf(root, createIosAdapter(() => deps(exec, { os: 'linux' })))).toEqual({ versions: { swiftlint: null, 'swift-snapshot-testing': null }, refused: [] });
    expect(calls).toEqual([]);
  });

  // ruling after the report: compat uses the developer dir the config names, the fix SET_ONE advises
  it('passes the configured developerDir to the compat versions', async () => {
    const root = await repo({});
    writeConfig(root, { ...IOS, options: { ...OPTIONS, developerDir: '/nonexistent' } });
    const e: unknown = await adapterWith({ env: { DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' } }).toolVersions(root).then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(ToolRefusals);
    expect((e as ToolRefusals).refusals.get('xcode')).toMatch(/^platforms\.ios\.options\.developerDir is \/nonexistent, /);
  });

  it('reads the snapshot pin from the test kit the config names', async () => {
    const root = await repo({});
    writeConfig(root, { ...IOS, options: { ...OPTIONS, testKit: 'Kit' } });
    const resolved = path.join(root, 'Kit/Runner/IzzyDSRunner.xcodeproj/project.xcworkspace/xcshareddata/swiftpm');
    mkdirSync(resolved, { recursive: true });
    // test input: a Package.resolved holding only the pin the versions read
    writeFileSync(path.join(resolved, 'Package.resolved'), JSON.stringify({ pins: [{ identity: 'swift-snapshot-testing', state: { version: '1.19.7' } }] }));
    expect((await versionsOf(root, adapterWith({}))).versions['swift-snapshot-testing']).toBe('1.19.7');
    writeConfig(root, { ...IOS, options: { ...OPTIONS, x: 1 } }); // options that don't parse: the default kit path
    expect((await versionsOf(root, adapterWith({}))).versions['swift-snapshot-testing']).toBeNull();
  });

  it('scans through scanIos with the real dependencies', async () => {
    const root = tempDir('ios-scan-'); // no Swift file: nothing is spawned
    expect(await iosAdapter.scan(root)).toEqual(await scanIos(root, defaultIosDeps()));
  });

  it('is ready in prepareAdapters with valid options, and invalid options are an ios:options error unit', () => {
    const base = { root: '/test-input', cli: 'npx izzy-ds', registry: testRegistry([]), specs: [], tier: 'pr' as const, scope: { all: true as const }, adapters };
    const ok = prepareAdapters({ ...base, config: iosConfig(), host: 'darwin' });
    expect(ok.errors).toEqual([]);
    expect(ok.ready.map((p) => [p.platform, p.onHost])).toEqual([['ios', true]]);
    expect(prepareAdapters({ ...base, config: iosConfig(), host: 'linux' }).ready.map((p) => [p.platform, p.onHost])).toEqual([['ios', false]]);
    const bad = prepareAdapters({ ...base, config: iosConfig({ ...IOS, options: { x: 1 } }) });
    expect(bad.ready).toEqual([]);
    expect(bad.errors.map((u) => [u.unit, u.outcome])).toEqual([['ios:options', 'error']]);
  });
});

// review codex-1 R06: the package root is the one the trust store resolved (its third argument), never the running CLI's
describe('iosTrustExecutables', () => {
  it('names the pinned SwiftLint, the checker and the rules it reads, each with its digest; SwiftLint and the checker are what a launch starts', async () => {
    const pkg = pkgRoot({});
    const root = tempDir('ios-trust-root-');
    expect(await iosTrustExecutables(root, iosConfig(), pkg.root)).toEqual([
      { path: path.join(root, ...SWIFTLINT_BIN.split('/')), expected: `sha256:${SWIFTLINT_SHA256}`, starts: true },
      { path: path.join(pkg.root, 'native-dist/ios/izzy-ds-swift-check'), expected: pkg.checker, starts: true },
      { path: path.join(pkg.root, 'native-dist/ios/rules.json'), expected: pkg.rules },
    ]);
  });

  it('names only SwiftLint when the manifest lacks the checker or its rules, or there is none (a dev checkout)', async () => {
    const root = tempDir('ios-trust-root-');
    const swiftlint = [{ path: path.join(root, ...SWIFTLINT_BIN.split('/')), expected: `sha256:${SWIFTLINT_SHA256}`, starts: true }];
    expect(await iosTrustExecutables(root, iosConfig(), pkgRoot({ 'native-dist/ios/izzy-ds-swift-check': '' }).root)).toEqual(swiftlint);
    expect(await iosTrustExecutables(root, iosConfig(), pkgRoot({ 'native-dist/ios/rules.json': '' }).root)).toEqual(swiftlint);
    expect(await iosTrustExecutables(root, iosConfig(), pkgRoot(null).root)).toEqual(swiftlint);
  });

  it('names nothing for a project without platforms.ios', async () => {
    expect(await iosTrustExecutables(tempDir('ios-trust-root-'), testConfig(), pkgRoot({}).root)).toEqual([]);
  });
});
