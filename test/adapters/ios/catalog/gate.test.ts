import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CATALOG_DERIVED_DATA, runCatalogGate } from '../../../../src/adapters/ios/catalog/gate.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import type { Exec, ExecResult } from '../../../../src/adapters/ios/exec.js';
import { iosOptionsSchema, type IosOptions } from '../../../../src/adapters/ios/options.js';
import type { AdapterContext } from '../../../../src/core/adapter.js';
import type { Config } from '../../../../src/core/config.js';
import { tempDir } from '../../../helpers/temp.js';

// Test inputs: a temp repo holding the real xcstringstool output (test/fixtures/ios/catalogs/synced.xcstrings) as its
// committed catalog, a temp tree shaped like Xcode 27.0's developer dir, and a fake Exec standing in for xcodebuild and
// xcstringstool: its "build" writes the real swiftc .stringsdata (fixtures) with Xcode's absolute source paths.
const FIXTURES = path.resolve('test/fixtures/ios/catalogs');
const CATALOG = 'ios/App/Localizable.xcstrings';
const UNIT = `ios:source:catalog:${CATALOG}`;
const INTERMEDIATES = `${CATALOG_DERIVED_DATA}/Build/Intermediates.noindex/App.build/Debug-iphonesimulator/App.build/Objects-normal/arm64`;

function fakeXcode(): string {
  const dev = path.join(tempDir('izzy-ds-ios-xcode-'), 'Xcode.app', 'Contents', 'Developer');
  mkdirSync(path.join(dev, 'usr/bin'), { recursive: true });
  writeFileSync(path.join(dev, 'usr/bin/xcodebuild'), '');
  mkdirSync(path.join(dev, 'Toolchains/XcodeDefault.xctoolchain/usr/lib/sourcekitdInProc.framework'), { recursive: true });
  return dev;
}

function repo(catalog = true): string {
  const root = tempDir('izzy-ds-ios-gate-');
  mkdirSync(path.join(root, 'ios/App'), { recursive: true });
  writeFileSync(path.join(root, 'ios/App/App.swift'), '// test input\n');
  if (catalog) writeFileSync(path.join(root, CATALOG), readFileSync(path.join(FIXTURES, 'synced.xcstrings')));
  return root;
}

const ok = (stdout = ''): ExecResult => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false, overflowed: false });
interface Call { file: string; args: string[]; cwd: string; env: Record<string, string>; timeoutMs: number }

/** The fake tools. `sync` edits the temp catalog copies xcstringstool was given. */
function tools(root: string, opts: { build?: ExecResult; sync?: (catalog: Record<string, unknown>) => void; stringsdata?: boolean } = {}) {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, o) => {
    calls.push({ file, args, cwd: o.cwd, env: o.env, timeoutMs: o.timeoutMs });
    if (path.basename(file) === 'xcodebuild') {
      if (opts.stringsdata !== false) {
        const real = JSON.parse(readFileSync(path.join(FIXTURES, 'App.stringsdata'), 'utf8')) as Record<string, unknown>;
        mkdirSync(path.join(root, INTERMEDIATES), { recursive: true });
        writeFileSync(path.join(root, INTERMEDIATES, 'App.stringsdata'), JSON.stringify({ ...real, source: path.join(root, 'ios/App/App.swift') }));
        writeFileSync(path.join(root, INTERMEDIATES, 'Gone.stringsdata'), JSON.stringify({ ...real, source: path.join(root, 'ios/App/Gone.swift') }));
      }
      return opts.build ?? ok();
    }
    if (args[0] === 'xcstringstool') {
      const end = args.indexOf('--stringsdata');
      for (const copy of args.slice(2, end)) {
        const doc = JSON.parse(readFileSync(copy, 'utf8')) as Record<string, unknown>;
        opts.sync?.(doc);
        writeFileSync(copy, JSON.stringify(doc, null, 2));
      }
      return ok();
    }
    throw new Error(`unexpected spawn ${file}`);
  };
  return { exec, calls };
}

const OPTIONS: IosOptions = iosOptionsSchema.parse({
  project: 'ios/App.xcodeproj', scheme: 'App', appTarget: 'App', bundleId: 'agency.izzy.example',
  catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }], snapshots: 'ios/IzzyDSSnapshots',
});
function ctx(root: string, locales = ['en'], options: IosOptions = OPTIONS): AdapterContext<IosOptions> {
  const config = {
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales, a11yLevel: 'AA', core: { level: 'strict', gaps: [] },
    platforms: { ios: { level: 'strict', gaps: [], source: ['ios/**/*.swift'], generated: [], components: [], galleries: [], translations: ['ios/**/*.xcstrings'], options } },
    outputs: ['ios'], outputOptions: {}, packageDir: '.', globalStyles: [], levelChanges: [],
  } as unknown as Config;
  return { root, config, options, registry: { tokens: [] } as never, specs: [], tier: 'pr', scope: { kind: 'all' } as never };
}
const deps = (exec: Exec): IosDeps => ({ exec, env: { DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' }, os: 'darwin', pkgRoot: tempDir('izzy-ds-ios-pkg-'), defaultDeveloperDir: '/nonexistent' });

describe('runCatalogGate', () => {
  it('(a) a sync that leaves the temp copy unchanged passes', async () => {
    const root = repo();
    const units = await runCatalogGate(ctx(root), deps(tools(root).exec));
    expect(units).toEqual([{ unit: UNIT, scope: 'ios', stage: 'source', outcome: 'pass', findings: [] }]);
  });

  it('(b) a sync that adds a key is out of date, and the committed catalog is untouched', async () => {
    const root = repo();
    const before = readFileSync(path.join(root, CATALOG));
    const { exec } = tools(root, { sync: (doc) => { (doc.strings as Record<string, unknown>)['new.key'] = {}; } });
    const [unit] = await runCatalogGate(ctx(root), deps(exec));
    expect(unit!.outcome).toBe('fail');
    expect(unit!.findings).toEqual([{
      rule: 'ios/catalog-out-of-date', scope: 'ios', stage: 'source', file: CATALOG, symbol: 'new.key', snippet: 'new.key',
      message: 'catalog out of date — sync in Xcode and commit',
    }]);
    expect(readFileSync(path.join(root, CATALOG))).toEqual(before);
  });

  it('(c) a build that exits 65 is one error unit with the last output lines', async () => {
    const root = repo();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const { exec, calls } = tools(root, { build: { code: 65, signal: null, stdout: lines, stderr: '** BUILD FAILED **', timedOut: false, overflowed: false } });
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'ios:source:catalog-build', scope: 'ios', stage: 'source', outcome: 'error', findings: [] });
    expect(units[0]!.detail).toContain('** BUILD FAILED **');
    expect(units[0]!.detail).toContain('line 30');
    expect(units[0]!.detail).not.toContain('line 10\n');
    expect(calls.some((c) => c.args[0] === 'xcstringstool')).toBe(false);
  });

  it('(d) builds with its own DerivedData and syncs only the temp copies', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const d = deps(exec);
    await runCatalogGate(ctx(root), d);
    const build = calls.find((c) => path.basename(c.file) === 'xcodebuild')!;
    expect(build.file).toBe(path.join(realpathSync(d.env.DEVELOPER_DIR!), 'usr/bin/xcodebuild'));
    expect(build.args).toEqual([
      'build', '-project', 'ios/App.xcodeproj', '-scheme', 'App', '-destination', 'generic/platform=iOS Simulator',
      '-derivedDataPath', '.izzy-ds/cache/ios/CatalogDerivedData', '-skipPackagePluginValidation', '-onlyUsePackageVersionsFromResolvedFile',
      'SWIFT_EMIT_LOC_STRINGS=YES', 'CODE_SIGNING_ALLOWED=NO',
    ]);
    expect(build.cwd).toBe(root);
    expect(build.env.DEVELOPER_DIR).toBe(realpathSync(d.env.DEVELOPER_DIR!));
    expect(build.timeoutMs).toBe(20 * 60_000);
    const sync = calls.find((c) => c.args[0] === 'xcstringstool')!;
    expect(sync.file).toBe('/usr/bin/xcrun');
    expect(sync.args.slice(0, 3)).toEqual(['xcstringstool', 'sync', path.join(root, '.izzy-ds/cache/ios/catalog-gate/0/Localizable.xcstrings')]);
    expect(sync.args.join(' ')).not.toContain(path.join(root, CATALOG));
    expect(sync.env.DEVELOPER_DIR).toBe(realpathSync(d.env.DEVELOPER_DIR!));
  });

  it('(d) builds a workspace when one is set', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    await runCatalogGate(ctx(root, ['en'], { ...OPTIONS, workspace: 'ios/App.xcworkspace' }), deps(exec));
    expect(calls[0]!.args.slice(0, 3)).toEqual(['build', '-workspace', 'ios/App.xcworkspace']);
  });

  it('(e) a .stringsdata whose source no longer exists is not synced; one whose source exists is', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    await runCatalogGate(ctx(root), deps(exec));
    const sync = calls.find((c) => c.args[0] === 'xcstringstool')!;
    const data = sync.args.slice(sync.args.indexOf('--stringsdata') + 1);
    expect(data).toEqual([path.join(root, INTERMEDIATES, 'App.stringsdata')]);
  });

  it('no .stringsdata kept is a catalog-build error', async () => {
    const root = repo();
    const { exec } = tools(root, { stringsdata: false });
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'ios:source:catalog-build', outcome: 'error' });
  });

  it('(f) no catalog matches translations: no units and nothing spawned', async () => {
    const root = repo(false);
    const { exec, calls } = tools(root);
    expect(await runCatalogGate(ctx(root), deps(exec))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('reports untranslated keys and stale keys of the committed catalog', async () => {
    const root = repo();
    writeFileSync(path.join(root, CATALOG), readFileSync(path.join(FIXTURES, 'cases.xcstrings')));
    const [unit] = await runCatalogGate(ctx(root, ['en', 'fr']), deps(tools(root).exec));
    expect(unit!.outcome).toBe('fail');
    const rules = unit!.findings.map((f) => `${f.rule} ${f.symbol}`);
    expect(rules).toContain('ios/catalog-stale stale.key');
    expect(rules).toContain('ios/catalog-untranslated missing.fr');
    expect(unit!.findings.find((f) => f.symbol === 'missing.fr')!.message).toBe('missing.fr has no translated fr unit at localizations.fr');
    expect(rules.filter((r) => r.startsWith('ios/catalog-out-of-date'))).toEqual([]);
  });

  it('writes the summed build time', async () => {
    const root = repo();
    await runCatalogGate(ctx(root), deps(tools(root).exec));
    const timings = JSON.parse(readFileSync(path.join(root, '.izzy-ds/cache/ios/catalog-gate/timings.json'), 'utf8')) as { buildSeconds: unknown };
    expect(typeof timings.buildSeconds).toBe('number');
  });

  it('no full Xcode is one catalog-build error naming DEVELOPER_DIR, and nothing is spawned', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), { ...deps(exec), env: {} });
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'ios:source:catalog-build', outcome: 'error' });
    expect(units[0]!.detail).toContain('DEVELOPER_DIR');
    expect(calls).toEqual([]);
    expect(existsSync(path.join(root, '.izzy-ds/cache/ios/catalog-gate/0'))).toBe(false);
  });
});
