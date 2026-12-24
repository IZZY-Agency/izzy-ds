import { ownOf } from '../../../../src/adapters/ios/tool-output.js';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CATALOG_GATE_DIR, CATALOG_SOURCE_PACKAGES, buildFailure, catalogResolveCommand, compileRecords, runCatalogGate,
} from '../../../../src/adapters/ios/catalog/gate.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import type { Exec, ExecResult } from '../../../../src/adapters/ios/exec.js';
import { iosOptionsSchema, type IosOptions } from '../../../../src/adapters/ios/options.js';
import type { AdapterContext } from '../../../../src/core/adapter.js';
import type { Config } from '../../../../src/core/config.js';
import { shellWord } from '../../../../src/lifecycle/shell.js';
import { tempDir } from '../../../helpers/temp.js';

// Test inputs: a temp repo holding the real xcstringstool output (test/fixtures/ios/catalogs/synced.xcstrings) as its
// committed catalog, a temp tree shaped like Xcode 27.0's developer dir, and a fake Exec standing in for xcodebuild and
// xcstringstool. Its "build" prints the `xcstringstool compile --dry-run` lines Xcode 27.0 prints for each catalog
// (the real ones are in test/fixtures/ios/catalogs/build-log.txt; Xcode does not escape spaces in them) and writes the real swiftc .stringsdata (fixtures)
// with Xcode's absolute source paths into the target folders those lines name, under the -derivedDataPath it was given.
const FIXTURES = path.resolve('test/fixtures/ios/catalogs');
const CATALOG = 'ios/App/Localizable.xcstrings';
const UNIT = `ios:source:catalog:${CATALOG}`;
const BUILD_UNIT = 'ios:source:catalog-build';
const XCSTRINGSTOOL = '/Applications/Xcode.app/Contents/Developer/usr/bin/xcstringstool';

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
  mkdirSync(path.join(root, 'ios/App.xcodeproj'), { recursive: true });
  writeFileSync(path.join(root, 'ios/App.xcodeproj/project.pbxproj'), '// test input\n');
  writeFileSync(path.join(root, 'ios/App/App.swift'), '// test input\n');
  if (catalog) writeFileSync(path.join(root, CATALOG), readFileSync(path.join(FIXTURES, 'synced.xcstrings')));
  return root;
}

const ok = (stdout = ''): ExecResult => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false, overflowed: false });
interface Call { file: string; args: string[]; cwd: string; env: Record<string, string>; timeoutMs: number }
/** One target of the fake build: the catalogs Xcode compiles for it and the .stringsdata it extracts (name → source). */
interface Target { name: string; catalogs: string[]; stringsdata: Record<string, string> }
const real = () => JSON.parse(readFileSync(path.join(FIXTURES, 'App.stringsdata'), 'utf8')) as Record<string, unknown>;

/** The fake tools. `sync` edits the temp catalog copies xcstringstool was given. */
function tools(root: string, opts: { build?: ExecResult; sync?: (catalog: Record<string, unknown>, copy: string) => void; targets?: Target[]; log?: boolean; replay?: (derivedData: string) => string } = {}) {
  const calls: Call[] = [];
  const targets = opts.targets ?? [{ name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift', Gone: 'ios/App/Gone.swift' } }];
  const exec: Exec = async (file, args, o) => {
    calls.push({ file, args, cwd: o.cwd, env: o.env, timeoutMs: o.timeoutMs });
    if (path.basename(file) === 'xcodebuild') {
      const dd = args[args.indexOf('-derivedDataPath') + 1]!;
      if (opts.replay !== undefined) return ok(opts.replay(dd));
      const lines: string[] = [];
      for (const t of targets) {
        const dir = path.join(dd, 'Build/Intermediates.noindex/App.build/Debug-iphonesimulator', `${t.name}.build`);
        for (const c of t.catalogs) lines.push(`ExecuteExternalTool ${XCSTRINGSTOOL} compile --dry-run --output-directory ${dir} ${path.join(root, c)}`, '');
        mkdirSync(path.join(dir, 'Objects-normal/arm64'), { recursive: true });
        for (const [name, source] of Object.entries(t.stringsdata)) {
          writeFileSync(path.join(dir, 'Objects-normal/arm64', `${name}.stringsdata`), JSON.stringify({ ...real(), source: path.join(root, source) }));
        }
      }
      const r = opts.build ?? ok();
      return { ...r, stdout: opts.log === false ? r.stdout : `${lines.join('\n')}\n${r.stdout}` };
    }
    if (args[0] === 'xcstringstool') {
      const end = args.indexOf('--stringsdata');
      for (const copy of args.slice(2, end)) {
        const doc = JSON.parse(readFileSync(copy, 'utf8')) as Record<string, unknown>;
        opts.sync?.(doc, copy);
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
const deps = (exec: Exec, os: NodeJS.Platform = 'darwin'): IosDeps => ({ exec, env: { DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' }, os, pkgRoot: tempDir('izzy-ds-ios-pkg-'), defaultDeveloperDir: '/nonexistent' });
const builds = (calls: Call[]) => calls.filter((c) => path.basename(c.file) === 'xcodebuild');
const syncs = (calls: Call[]) => calls.filter((c) => c.args[0] === 'xcstringstool');
const syncedData = (c: Call) => c.args.slice(c.args.indexOf('--stringsdata') + 1).map((p) => path.basename(p)).sort();
const runFolders = (root: string) => (existsSync(path.join(root, CATALOG_GATE_DIR)) ? readdirSync(path.join(root, CATALOG_GATE_DIR)).filter((n) => n.startsWith('run-')) : []);

/** This host's tag in run-folder names, read from the DerivedData path a first run built into. */
async function hostOf(root: string): Promise<string> {
  const { exec, calls } = tools(root);
  await runCatalogGate(ctx(root), deps(exec));
  const args = builds(calls)[0]!.args;
  return path.basename(path.dirname(args[args.indexOf('-derivedDataPath') + 1]!)).split('-')[1]!;
}

describe('the gate\'s own folders (J02, J05)', () => {
  // Node's `**` does not enter a dot folder, so `**/*.xcstrings` alone never reached the copies; a glob that names dot
  // folders does, and both must leave the kit's own folder out.
  it.each([[['**/*.xcstrings']], [['**/*.xcstrings', '.*/**/*.xcstrings']]])('(J02) %j never reads a leftover run folder\'s copies, a dead run\'s or a live one\'s, nor the package folder', async (globs) => {
    const root = repo();
    const host = await hostOf(root);
    const folders = [999999999, process.ppid].map((pid) => `${CATALOG_GATE_DIR}/run-${host}-${pid}-00000000/copies/0`);
    for (const folder of [...folders, `${CATALOG_SOURCE_PACKAGES}/checkouts/some-package`]) {
      mkdirSync(path.join(root, folder), { recursive: true });
      writeFileSync(path.join(root, folder, 'Localizable.xcstrings'), readFileSync(path.join(FIXTURES, 'synced.xcstrings')));
    }
    const c = ctx(root);
    c.config.platforms.ios!.translations = globs;
    const units = await runCatalogGate(c, deps(tools(root).exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[UNIT, 'pass']]);
    expect(runFolders(root)).toEqual([`run-${host}-${process.ppid}-00000000`]);
  });

  it('(J02) leftovers of a dead run are swept before discovery, with no catalog matched too', async () => {
    const root = repo();
    const host = await hostOf(root);
    mkdirSync(path.join(root, CATALOG_GATE_DIR, `run-${host}-999999999-00000000`, 'copies/0'), { recursive: true });
    const c = ctx(root);
    c.config.platforms.ios!.translations = ['nothing/**/*.xcstrings'];
    expect(await runCatalogGate(c, deps(tools(root).exec))).toEqual([]);
    expect(runFolders(root)).toEqual([]);
  });

  it('(J05) a catalog-gate folder that is a link is neither swept nor used', async () => {
    const root = repo();
    const host = await hostOf(root);
    const moved = path.join(root, 'moved');
    renameSync(path.join(root, CATALOG_GATE_DIR), moved);
    symlinkSync(moved, path.join(root, CATALOG_GATE_DIR));
    const matching = path.join(moved, `run-${host}-999999999-00000000`, 'keep.txt');
    mkdirSync(path.dirname(matching), { recursive: true });
    writeFileSync(matching, 'test input\n');
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(existsSync(matching)).toBe(true);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(units[0]!.detail).toContain(CATALOG_GATE_DIR);
    expect(calls).toEqual([]);
  });
});

describe('runCatalogGate', () => {
  it('(a) a sync that leaves the temp copy unchanged passes, and the run folder is gone afterwards', async () => {
    const root = repo();
    const units = await runCatalogGate(ctx(root), deps(tools(root).exec));
    expect(units).toEqual([{ unit: UNIT, scope: 'ios', stage: 'source', outcome: 'pass', findings: [] }]);
    expect(runFolders(root)).toEqual([]);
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

  it('(c) a build that exits 65 is one error unit with the last output lines, and the run folder is removed', async () => {
    const root = repo();
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const { exec, calls } = tools(root, { build: { code: 65, signal: null, stdout: lines, stderr: '** BUILD FAILED **', timedOut: false, overflowed: false } });
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'error', findings: [] });
    expect(units[0]!.detail).toContain('** BUILD FAILED **');
    expect(units[0]!.detail).toContain('line 30');
    expect(units[0]!.detail).not.toContain('line 10\n');
    expect(syncs(calls)).toEqual([]);
    expect(runFolders(root)).toEqual([]);
  });

  it('a timed-out build removes the run folder too', async () => {
    const root = repo();
    const { exec } = tools(root, { build: { code: null, signal: 'SIGKILL', stdout: '', stderr: '', timedOut: true, overflowed: false } as unknown as ExecResult });
    const [u] = await runCatalogGate(ctx(root), deps(exec));
    expect(u!.detail).toContain('timed out after 20 min');
    expect(runFolders(root)).toEqual([]);
  });

  it('(d) builds the real project path into a fresh DerivedData of its own run folder, and syncs only the copies there', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const d = deps(exec);
    await runCatalogGate(ctx(root), d);
    const [build] = builds(calls);
    const realRoot = realpathSync(root);
    expect(build!.file).toBe(path.join(realpathSync(d.env.DEVELOPER_DIR!), 'usr/bin/xcodebuild'));
    const dd = build!.args[build!.args.indexOf('-derivedDataPath') + 1]!;
    expect(path.dirname(path.dirname(dd))).toBe(path.join(realRoot, CATALOG_GATE_DIR));
    expect(path.basename(path.dirname(dd))).toMatch(/^run-[0-9a-f]{8}-[0-9]+-[0-9a-f]{8}$/);
    expect(build!.args).toEqual([
      'build', '-project', path.join(realRoot, 'ios/App.xcodeproj'), '-scheme', 'App', '-destination', 'generic/platform=iOS Simulator',
      '-derivedDataPath', dd, '-clonedSourcePackagesDirPath', path.join(realRoot, CATALOG_SOURCE_PACKAGES),
      '-disableAutomaticPackageResolution', '-onlyUsePackageVersionsFromResolvedFile', '-skipPackageUpdates', '-skipPackagePluginValidation',
      'SWIFT_EMIT_LOC_STRINGS=YES', 'CODE_SIGNING_ALLOWED=NO',
    ]);
    expect(build!.timeoutMs).toBe(20 * 60_000);
    const [sync] = syncs(calls);
    expect(sync!.file).toBe('/usr/bin/xcrun');
    expect(sync!.args.slice(0, 3)).toEqual(['xcstringstool', 'sync', path.join(path.dirname(dd), 'copies/0/Localizable.xcstrings')]);
    expect(sync!.args.join(' ')).not.toContain(path.join(realRoot, CATALOG));
    expect(sync!.env.DEVELOPER_DIR).toBe(realpathSync(d.env.DEVELOPER_DIR!));
  });

  it('(d) builds the real workspace path when one is set', async () => {
    const root = repo();
    mkdirSync(path.join(root, 'ios/App.xcworkspace'));
    const { exec, calls } = tools(root);
    await runCatalogGate(ctx(root, ['en'], { ...OPTIONS, workspace: 'ios/App.xcworkspace' }), deps(exec));
    expect(calls[0]!.args.slice(0, 3)).toEqual(['build', '-workspace', path.join(realpathSync(root), 'ios/App.xcworkspace')]);
  });

  it('(e) a .stringsdata whose source no longer exists is not synced; one whose source exists is', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    await runCatalogGate(ctx(root), deps(exec));
    expect(syncedData(syncs(calls)[0]!)).toEqual(['App.stringsdata']);
  });

  it('(f) no catalog matches translations: no units and nothing spawned, on any OS', async () => {
    const root = repo(false);
    for (const os of ['darwin', 'linux'] as const) {
      const { exec, calls } = tools(root);
      expect(await runCatalogGate(ctx(root), deps(exec, os))).toEqual([]);
      expect(calls).toEqual([]);
    }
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
  });

  it('(I23) a catalog whose sourceLanguage is not the configured source locale is reported as that, before any translation verdict', async () => {
    const root = repo();
    const doc = JSON.parse(readFileSync(path.join(FIXTURES, 'cases.xcstrings'), 'utf8')) as Record<string, unknown>;
    writeFileSync(path.join(root, CATALOG), JSON.stringify({ ...doc, sourceLanguage: 'fr' }));
    const [unit] = await runCatalogGate(ctx(root, ['en', 'fr']), deps(tools(root).exec));
    expect(unit!.findings.map((f) => f.rule)).toContain('ios/catalog-source-language');
    expect(unit!.findings.find((f) => f.rule === 'ios/catalog-source-language')!.message).toBe('the catalog\'s sourceLanguage is fr, but the project\'s sourceLocale is en');
    expect(unit!.findings.filter((f) => f.rule === 'ios/catalog-untranslated')).toEqual([]);
  });

  it.each([['a failed build', { ...ok(), code: 65, stderr: 'error: test input\n' }, 'exited 65'], ['a good one', ok(), undefined]])('(J14) timings that can\'t be written never replace the result of %s', async (_, build, detail) => {
    const root = repo();
    mkdirSync(path.join(root, CATALOG_GATE_DIR, 'timings.json'), { recursive: true }); // a folder in its place: the write throws
    const units = await runCatalogGate(ctx(root), deps(tools(root, { build }).exec));
    expect(units).toHaveLength(1);
    expect(units[0]!.outcome).toBe(detail === undefined ? 'pass' : 'error');
    if (detail !== undefined) expect(units[0]!.detail).toContain(detail);
    expect(runFolders(root)).toEqual([]);
  });

  it('writes the summed build time', async () => {
    const root = repo();
    await runCatalogGate(ctx(root), deps(tools(root).exec));
    const timings = JSON.parse(readFileSync(path.join(root, CATALOG_GATE_DIR, 'timings.json'), 'utf8')) as { buildSeconds: unknown };
    expect(typeof timings.buildSeconds).toBe('number');
  });

  it('no full Xcode is one catalog-build error naming DEVELOPER_DIR, and nothing is spawned or made', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), { ...deps(exec), env: {} });
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(units[0]!.detail).toContain('DEVELOPER_DIR');
    expect(calls).toEqual([]);
    expect(runFolders(root)).toEqual([]);
  });
});

describe('fresh intermediates (I01)', () => {
  it('two consecutive runs with changed membership: the second never sees the first run\'s extraction', async () => {
    const root = repo();
    writeFileSync(path.join(root, 'ios/App/Extra.swift'), '// test input\n');
    const first = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift', Extra: 'ios/App/Extra.swift' } }] });
    await runCatalogGate(ctx(root), deps(first.exec));
    expect(syncedData(syncs(first.calls)[0]!)).toEqual(['App.stringsdata', 'Extra.stringsdata']);
    // Extra.swift is still on disk, but no longer in the target: the second build extracts App only.
    const second = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift' } }] });
    await runCatalogGate(ctx(root), deps(second.exec));
    expect(syncedData(syncs(second.calls)[0]!)).toEqual(['App.stringsdata']);
    const dd = (c: Call[]) => builds(c)[0]!.args[builds(c)[0]!.args.indexOf('-derivedDataPath') + 1];
    expect(dd(second.calls)).not.toBe(dd(first.calls));
    expect(runFolders(root)).toEqual([]);
  });

  it('sweeps the run folders of dead runs on this host at start, and keeps a live run\'s and anything else', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    await runCatalogGate(ctx(root), deps(exec));
    const host = path.basename(path.dirname(builds(calls)[0]!.args[builds(calls)[0]!.args.indexOf('-derivedDataPath') + 1]!)).split('-')[1];
    const gateDir = path.join(root, CATALOG_GATE_DIR);
    const dead = `run-${host}-999999999-00000000`;
    const live = `run-${host}-${process.ppid}-00000000`;
    const other = `run-0badc0de-999999999-00000000`;
    for (const n of [dead, live, other, 'mine']) mkdirSync(path.join(gateDir, n, 'copies'), { recursive: true });
    await runCatalogGate(ctx(root), deps(tools(root).exec));
    expect(readdirSync(gateDir).sort()).toEqual([live, other, 'mine', 'timings.json'].sort());
  });
});

describe('ownership (I02)', () => {
  const WIDGET = 'ios/Widget/Localizable.xcstrings';
  function twoTargets(): string {
    const root = repo();
    mkdirSync(path.join(root, 'ios/Widget'), { recursive: true });
    writeFileSync(path.join(root, 'ios/Widget/Widget.swift'), '// test input\n');
    writeFileSync(path.join(root, WIDGET), readFileSync(path.join(FIXTURES, 'synced.xcstrings')));
    return root;
  }

  it('an app and a widget with tables of the same name are each synced with their own target\'s extraction only', async () => {
    const root = twoTargets();
    const { exec, calls } = tools(root, {
      targets: [
        { name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift' } },
        { name: 'Widget', catalogs: [WIDGET], stringsdata: { Widget: 'ios/Widget/Widget.swift' } },
      ],
      sync: (doc, copy) => { if (copy.includes(`${path.sep}0${path.sep}`)) (doc.strings as Record<string, unknown>)['app.only'] = {}; },
    });
    const units = await runCatalogGate(ctx(root), deps(exec));
    const s = syncs(calls);
    expect(s).toHaveLength(2);
    expect(s.map((c) => [path.basename(path.dirname(c.args[2]!)), syncedData(c)])).toEqual([['0', ['App.stringsdata']], ['1', ['Widget.stringsdata']]]);
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[UNIT, 'fail'], [`ios:source:catalog:${WIDGET}`, 'pass']]);
  });

  it('two catalogs of one table in one target is an error unit naming both', async () => {
    const root = twoTargets();
    const { exec, calls } = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG, WIDGET], stringsdata: { App: 'ios/App/App.swift' } }] });
    const units = await runCatalogGate(ctx(root), deps(exec));
    const errs = units.filter((u) => u.outcome === 'error');
    expect(errs).toHaveLength(2);
    for (const e of errs) expect(e.detail).toContain(`${CATALOG} and ${WIDGET}`);
    expect(syncs(calls)).toEqual([]);
  });

  it('a catalog no target compiles is an error unit naming it and the Xcode the gate knows; the others go on', async () => {
    const root = twoTargets();
    const { exec, calls } = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift' } }] });
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[UNIT, 'pass'], [`ios:source:catalog:${WIDGET}`, 'error']]);
    expect(units[1]!.detail).toContain(WIDGET);
    expect(units[1]!.detail).toContain('27.0');
    expect(syncs(calls)).toHaveLength(1);
  });

  it('a build log without compile lines fails closed', async () => {
    const root = repo();
    const { exec, calls } = tools(root, { log: false });
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(syncs(calls)).toEqual([]);
  });

  it('compileRecords reads the real Xcode 27.0 log lines, with unescaped spaces', () => {
    const records = compileRecords(readFileSync(path.join(FIXTURES, 'build-log.txt'), 'utf8'));
    expect(records.map((r) => r.splits.map((x) => `${path.basename(x.dir)} ${x.catalog.split('/').slice(-3).join('/')}`).join('|')).sort()).toEqual([
      'App.build probe space/App/Localizable.xcstrings', 'Kit.build probe space/Kit/Localizable.xcstrings',
    ]);
  });
});

// The real lines of one gate run on the probe (build-log-packages.txt), replayed on a temp repo: its paths become the
// repo's and the run's own DerivedData, and the extraction files are the real ones' shape in the folders Xcode used.
const ODD = 'Odd/It\'s (odd) & $x [1] "q".build /Odd.xcstrings';
const PROBE = {
  app: 'App/Localizable.xcstrings', errors: 'App/Errors.xcstrings', kit: 'Kit/Localizable.xcstrings', shared: 'Shared/Shared.xcstrings',
  odd: ODD, screens: 'Modules/Sources/Screens/Resources/Localizable.xcstrings',
  settings: 'Modules/Sources/Settings-UI/Resources/Localizable.xcstrings', core: 'Core Folder/Sources/Core_UI/Resources/Localizable.xcstrings',
};
const FOLDERS = {
  App: 'Probe.build/Debug-iphonesimulator/App.build', Kit: 'Probe.build/Debug-iphonesimulator/Kit.build',
  Screens: 'Modules.build/Debug-iphonesimulator/Screens-t.build', ScreensBundle: 'Modules.build/Debug-iphonesimulator/Modules_Screens-b.build',
  Settings: 'Modules.build/Debug-iphonesimulator/Settings-UI-t.build', SettingsBundle: 'Modules.build/Debug-iphonesimulator/Modules_Settings-UI-b.build',
  Core: 'Core-Kit.build/Debug-iphonesimulator/Core_UI-t.build', CoreBundle: 'Core-Kit.build/Debug-iphonesimulator/Core-Kit_Core_UI-b.build',
};
const unitsByCatalog = (units: { unit: string; outcome: string }[]) => Object.fromEntries(units.map((u) => [u.unit.slice('ios:source:catalog:'.length), u.outcome]));

function probeRepo(): string {
  const root = repo(false);
  for (const rel of Object.values(PROBE)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), readFileSync(path.join(FIXTURES, 'synced.xcstrings')));
  }
  return root;
}

function probeCtx(root: string): AdapterContext<IosOptions> {
  const c = ctx(root);
  c.config.platforms.ios!.translations = ['**/*.xcstrings'];
  return c;
}

/** Replays the real log. `extracted` names the folders that get a .stringsdata (named after the folder's key). */
function replayProbe(root: string, opts: { edit?: (log: string) => string; extracted?: (keyof typeof FOLDERS)[] } = {}) {
  const extracted = opts.extracted ?? ['App', 'Kit', 'Screens', 'Settings', 'Core'];
  const escaped = (p: string) => p.replaceAll(' ', '\\ ');
  return (derivedData: string): string => {
    const intermediates = path.join(derivedData, 'Build/Intermediates.noindex');
    for (const key of Object.keys(FOLDERS) as (keyof typeof FOLDERS)[]) {
      mkdirSync(path.join(intermediates, FOLDERS[key], 'Objects-normal/arm64'), { recursive: true });
      if (extracted.includes(key)) {
        writeFileSync(path.join(intermediates, FOLDERS[key], 'Objects-normal/arm64', `${key}.stringsdata`), JSON.stringify({ ...real(), source: path.join(root, 'ios/App/App.swift') }));
      }
    }
    const log = readFileSync(path.join(FIXTURES, 'build-log-packages.txt'), 'utf8');
    const fixtureDD = '/tmp/probe space/.izzy-ds/cache/ios/catalog-gate/run-00000000-1-00000000/DerivedData';
    const replaced = log.replaceAll(fixtureDD, derivedData).replaceAll(escaped(fixtureDD), escaped(derivedData))
      .replaceAll('/tmp/probe space/', `${root}/`).replaceAll(escaped('/tmp/probe space/'), escaped(`${root}/`));
    return opts.edit?.(replaced) ?? replaced;
  };
}
const syncedFor = (calls: Call[]) => Object.fromEntries(syncs(calls).map((c) => [path.basename(path.dirname(c.args[2]!)), syncedData(c)]));
const indexOfCopy = (rel: string) => String(Object.values(PROBE).sort().indexOf(rel));

describe('compile lines (J04)', () => {
  it('reads every owner of the real log: options before --output-directory, both line forms, a path holding ".build /"', async () => {
    const root = probeRepo();
    const { exec, calls } = tools(root, { replay: replayProbe(root) });
    const units = await runCatalogGate(probeCtx(root), deps(exec));
    expect(unitsByCatalog(units)).toEqual(Object.fromEntries(Object.values(PROBE).map((rel) => [rel, 'pass'])));
    const data = syncedFor(calls);
    expect(data[indexOfCopy(PROBE.kit)]).toEqual(['Kit.stringsdata']);
    expect(data[indexOfCopy(PROBE.shared)]).toEqual(['App.stringsdata', 'Kit.stringsdata']);
    expect(data[indexOfCopy(PROBE.odd)]).toEqual(['App.stringsdata']);
  });

  it.each([
    ['cut short', (log: string) => log.replace(/^(ExecuteExternalTool .*Kit\.build .*\/Shared\/Shared\.xc)strings$/m, '$1').replace(/^ +\S+xcstringstool compile .*Shared\.xcstrings$/m, ''), 'Shared/Shared.xc'],
    ['into a folder outside the run', (log: string) => log.replace(/(--force-build-all-strings --output-directory )[^\n]*Kit\.build (?=[^\n]*Shared\.xcstrings)/, '$1/tmp/elsewhere/Kit.build '), '/tmp/elsewhere/Kit.build'],
    ['with no --output-directory', (log: string) => `${log}\n+ xcrun xcstringstool compile --help\n`, 'xcstringstool compile --help'],
  ])('a line naming the compiler that is %s is an error naming it, never a pass on the other owners', async (_, edit, named) => {
    const root = probeRepo();
    const { exec, calls } = tools(root, { replay: replayProbe(root, { edit }) });
    const units = await runCatalogGate(probeCtx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(units[0]!.detail).toContain(named);
    expect(syncs(calls)).toEqual([]);
    expect(runFolders(root)).toEqual([]);
  });

  it('bounds an unreadable line, whatever its length', async () => {
    const root = probeRepo();
    const edit = (log: string) => `${log}\nxcstringstool compile ${'/x'.repeat(100_000)}\n`;
    const units = await runCatalogGate(probeCtx(root), deps(tools(root, { replay: replayProbe(root, { edit }) }).exec));
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(units[0]!.detail!.length).toBeLessThan(3000);
  });

  it('a compiled catalog the translations globs leave out (a remote package\'s) takes no part and is no error', async () => {
    const root = probeRepo();
    const c = probeCtx(root);
    c.config.platforms.ios!.translations = ['App/*.xcstrings'];
    const units = await runCatalogGate(c, deps(tools(root, { replay: replayProbe(root) }).exec));
    expect(unitsByCatalog(units)).toEqual({ [PROBE.errors]: 'pass', [PROBE.app]: 'pass' });
  });
});

describe('local Swift packages (J01)', () => {
  it('judges a package catalog by the code target the dependency graph shows depending on its resource bundle', async () => {
    const root = probeRepo();
    const { exec, calls } = tools(root, {
      replay: replayProbe(root),
      sync: (doc, copy) => { if (copy.includes(`${path.sep}${indexOfCopy(PROBE.screens)}${path.sep}`)) (doc.strings as Record<string, unknown>)['screens.new'] = {}; },
    });
    const units = await runCatalogGate(probeCtx(root), deps(exec));
    const screens = units.find((u) => u.unit.endsWith(PROBE.screens))!;
    expect(screens.outcome).toBe('fail');
    expect(screens.findings.map((f) => [f.rule, f.symbol])).toEqual([['ios/catalog-out-of-date', 'screens.new']]);
    const data = syncedFor(calls);
    expect(data[indexOfCopy(PROBE.screens)]).toEqual(['Screens.stringsdata']); // not Settings-UI's, which Screens depends on
    expect(data[indexOfCopy(PROBE.settings)]).toEqual(['Settings.stringsdata']);
    expect(data[indexOfCopy(PROBE.core)]).toEqual(['Core.stringsdata']);
  });

  // The package's own committed catalog and its real extraction files. This sync adds each key of the files it is given,
  // as xcstringstool did on the real run.
  it.each([['Screens', 'pass', []], ['Screens-new-key', 'fail', [['ios/catalog-out-of-date', 'screens.new.key']]]])('with the real %s.stringsdata the package catalog gives %s', async (file, outcome, findings) => {
    const root = probeRepo();
    writeFileSync(path.join(root, PROBE.screens), JSON.stringify({ sourceLanguage: 'en', strings: { 'screens.subtitle': {}, 'screens.title': {} }, version: '1.0' }));
    mkdirSync(path.join(root, 'Modules/Sources/Screens'), { recursive: true });
    writeFileSync(path.join(root, 'Modules/Sources/Screens/Screens.swift'), '// test input\n');
    const replay = replayProbe(root, { extracted: ['App', 'Kit', 'Settings', 'Core'] });
    const { exec, calls } = tools(root, {
      replay: (dd) => {
        const log = replay(dd);
        const objects = path.join(dd, 'Build/Intermediates.noindex', FOLDERS.Screens, 'Objects-normal');
        const data = readFileSync(path.join(FIXTURES, `${file}.stringsdata`), 'utf8').replace('/tmp/probe space/', `${root}/`);
        writeFileSync(path.join(objects, 'arm64/Screens.stringsdata'), data);
        mkdirSync(path.join(objects, 'x86_64'), { recursive: true });
        writeFileSync(path.join(objects, 'x86_64/ExtractedAppShortcutsMetadata.stringsdata'), readFileSync(path.join(FIXTURES, 'ExtractedAppShortcutsMetadata.stringsdata')));
        return log;
      },
    });
    const withKeys: Exec = async (cmd, args, o) => {
      if (args[0] === 'xcstringstool') {
        const doc = JSON.parse(readFileSync(args[2]!, 'utf8')) as { strings: Record<string, unknown> };
        for (const f of args.slice(args.indexOf('--stringsdata') + 1)) {
          const { tables } = JSON.parse(readFileSync(f, 'utf8')) as { tables?: { Localizable?: { key: string }[] } };
          if (f.includes('Screens')) for (const { key } of tables?.Localizable ?? []) doc.strings[key] ??= {};
        }
        writeFileSync(args[2]!, JSON.stringify(doc));
      }
      return exec(cmd, args, o);
    };
    const units = await runCatalogGate(probeCtx(root), deps(withKeys));
    const screens = units.find((u) => u.unit.endsWith(PROBE.screens))!;
    expect(screens.outcome).toBe(outcome);
    expect(screens.findings.map((f) => [f.rule, f.symbol])).toEqual(findings);
    // App Intents' file has a source that is no path: it is never handed to the sync
    expect(syncedFor(calls)[indexOfCopy(PROBE.screens)]).toEqual(['Screens.stringsdata']);
  });

  it.each([
    ['the graph shows no code target for the bundle', (log: string) => log.replace(/Target 'Screens' in project 'Modules'\n( +➜ .*\n)+/, "Target 'Screens' in project 'Modules' (no dependencies)\n"), undefined],
    ['the code target left no folder', undefined, 'Screens'],
  ])('when %s, the package catalog is an error saying this version can\'t judge it', async (_, edit, drop) => {
    const root = probeRepo();
    const replay = replayProbe(root, edit === undefined ? {} : { edit });
    const { exec, calls } = tools(root, {
      replay: (dd) => {
        const log = replay(dd);
        if (drop !== undefined) renameSync(path.join(dd, 'Build/Intermediates.noindex', FOLDERS.Screens), path.join(dd, 'Build/Intermediates.noindex/elsewhere'));
        return log;
      },
    });
    const units = await runCatalogGate(probeCtx(root), deps(exec));
    const screens = units.find((u) => u.unit.endsWith(PROBE.screens))!;
    expect(screens.outcome).toBe('error');
    expect(screens.detail).toContain(PROBE.screens);
    expect(screens.detail).toContain('local Swift package');
    expect(screens.detail).not.toContain('.stringsdata');
    expect(syncedFor(calls)[indexOfCopy(PROBE.screens)]).toBeUndefined();
    expect(units.find((u) => u.unit.endsWith(PROBE.settings))!.outcome).toBe('pass');
  });
});

describe('the extraction files (I09, I21)', () => {
  it('a .stringsdata whose source leads outside the repository through a link is skipped', async () => {
    const root = repo();
    const outside = tempDir('izzy-ds-ios-outside-');
    writeFileSync(path.join(outside, 'Out.swift'), '// test input\n');
    symlinkSync(outside, path.join(root, 'ios/Linked'));
    const { exec, calls } = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG], stringsdata: { App: 'ios/App/App.swift', Out: 'ios/Linked/Out.swift' } }] });
    await runCatalogGate(ctx(root), deps(exec));
    expect(syncedData(syncs(calls)[0]!)).toEqual(['App.stringsdata']);
  });

  it.each([
    ['malformed', '{'],
    ['without a source', '{"tables":{}}'],
  ])('a %s .stringsdata in an owner target is an error naming the file', async (_n, text) => {
    const root = repo();
    const base = tools(root);
    const exec: Exec = async (file, args, o) => {
      const r = await base.exec(file, args, o);
      if (path.basename(file) === 'xcodebuild') {
        const dd = args[args.indexOf('-derivedDataPath') + 1]!;
        writeFileSync(path.join(dd, 'Build/Intermediates.noindex/App.build/Debug-iphonesimulator/App.build/Objects-normal/arm64/Bad.stringsdata'), text);
      }
      return r;
    };
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(units[0]!.detail).toContain('Bad.stringsdata');
    expect(syncs(base.calls)).toEqual([]);
  });

  it('an owner target that left no .stringsdata fails closed, naming the catalog and the target folder', async () => {
    const root = repo();
    const { exec, calls } = tools(root, { targets: [{ name: 'App', catalogs: [CATALOG], stringsdata: {} }] });
    const [u] = await runCatalogGate(ctx(root), deps(exec));
    expect(u).toMatchObject({ unit: UNIT, outcome: 'error' });
    expect(u!.detail).toContain('App.build');
    expect(u!.detail).toContain('no .stringsdata');
    expect(syncs(calls)).toEqual([]);
  });
});

describe('containment and platform (I09, I11)', () => {
  it('off macOS: one error unit after listing the catalogs, before any discovery or spawn', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec, 'linux'));
    expect(units).toEqual([{ unit: BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'error', findings: [], detail: expect.stringContaining('macOS') }]);
    expect(calls).toEqual([]);
    expect(existsSync(path.join(root, '.izzy-ds'))).toBe(false);
  });

  it('a project that leads outside the repository through a link is refused before anything is spawned', async () => {
    const root = repo();
    const outside = tempDir('izzy-ds-ios-outside-');
    mkdirSync(path.join(outside, 'App.xcodeproj'));
    symlinkSync(outside, path.join(root, 'ext'));
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root, ['en'], { ...OPTIONS, project: 'ext/App.xcodeproj' }), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(calls).toEqual([]);
  });
});

describe('offline packages (I07)', () => {
  const RESOLVED = 'ios/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';
  const pin = { identity: 'swift-tagged', kind: 'remoteSourceControl', location: 'https://github.com/pointfreeco/swift-tagged', state: { revision: '3907a9438f5b57d317001dc99f3f11b46882272b', version: '0.10.0' } };
  function pinned(): string {
    const root = repo();
    mkdirSync(path.dirname(path.join(root, RESOLVED)), { recursive: true });
    writeFileSync(path.join(root, RESOLVED), JSON.stringify({ originHash: 'x', pins: [pin], version: 3 }));
    return root;
  }
  function resolved(root: string, revision = pin.state.revision): void {
    const sp = path.join(root, CATALOG_SOURCE_PACKAGES);
    mkdirSync(path.join(sp, 'checkouts/swift-tagged'), { recursive: true });
    writeFileSync(path.join(sp, 'workspace-state.json'), JSON.stringify({
      object: { artifacts: [], dependencies: [{ basedOn: null, packageRef: { identity: 'swift-tagged', kind: 'remoteSourceControl', location: pin.location, name: 'swift-tagged' }, state: { checkoutState: { revision, version: '0.10.0' }, name: 'sourceControlCheckout' }, subpath: 'swift-tagged' }], prebuilts: [] },
      version: 7,
    }));
  }

  it('a pinned package not resolved in the gate\'s package folder is refused with the command to run, and nothing is spawned', async () => {
    const root = pinned();
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: BUILD_UNIT, outcome: 'error' });
    expect(units[0]!.detail).toContain('swift-tagged');
    expect(units[0]!.detail).toContain(`xcodebuild -resolvePackageDependencies -project ios/App.xcodeproj -clonedSourcePackagesDirPath ${CATALOG_SOURCE_PACKAGES}`);
    expect(calls).toEqual([]);
  });

  it('(J11) the printed command quotes a path with spaces, names the scheme a workspace needs, and runs the gate\'s Xcode', async () => {
    const root = repo();
    mkdirSync(path.join(root, 'ios/My App.xcworkspace/xcshareddata/swiftpm'), { recursive: true });
    writeFileSync(path.join(root, 'ios/My App.xcworkspace/xcshareddata/swiftpm/Package.resolved'), JSON.stringify({ originHash: 'x', pins: [pin], version: 3 }));
    const d = deps(tools(root).exec);
    const options: IosOptions = { ...OPTIONS, workspace: 'ios/My App.xcworkspace', catalogBuilds: [{ scheme: "My App's scheme", destination: 'generic/platform=iOS Simulator' }] };
    const units = await runCatalogGate(ctx(root, ['en'], options), d);
    expect(units[0]!.detail).toContain(`\`env DEVELOPER_DIR=${shellWord(realpathSync(d.env.DEVELOPER_DIR!))} xcodebuild -resolvePackageDependencies -workspace 'ios/My App.xcworkspace' -scheme 'My App'\\''s scheme' -clonedSourcePackagesDirPath ${CATALOG_SOURCE_PACKAGES}\``);
    // #147: the installed CI workflow runs the same words, from the same function
    expect(units[0]!.detail).toContain(`\`env DEVELOPER_DIR=${shellWord(realpathSync(d.env.DEVELOPER_DIR!))} ${catalogResolveCommand(options)}\``);
  });

  it('a checkout at another revision is refused', async () => {
    const root = pinned();
    resolved(root, '0000000000000000000000000000000000000000');
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units[0]!.detail).toContain('swift-tagged');
    expect(calls).toEqual([]);
  });

  it('every pin resolved on disk: the build runs', async () => {
    const root = pinned();
    resolved(root);
    const units = await runCatalogGate(ctx(root), deps(tools(root).exec));
    expect(units.map((u) => u.outcome)).toEqual(['pass']);
  });

  it('a remote package reference without a Package.resolved is refused', async () => {
    const root = repo();
    writeFileSync(path.join(root, 'ios/App.xcodeproj/project.pbxproj'), '/* test input */ isa = XCRemoteSwiftPackageReference;\n');
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(units[0]!.detail).toContain('Package.resolved');
    expect(calls).toEqual([]);
  });
});

describe('bounded reads and output (I20, I22)', () => {
  it('a failed build with huge, newline-heavy output and one endless line gives a bounded tail', () => {
    const many = 'x\n'.repeat(2_000_000);
    const endless = 'y'.repeat(5_000_000);
    const detail = buildFailure('xcodebuild build', { code: 65, signal: null, stdout: many + endless, stderr: `${many}** BUILD FAILED **`, timedOut: false, overflowed: false }, 20, ownOf([], {}));
    expect(detail.length).toBeLessThan(10_000);
    expect(detail).toContain('** BUILD FAILED **');
    expect(detail).toContain('yyy');
  });

  it('a failed build\'s variables are not among the last lines it keeps, and do not use up their count (test input)', () => {
    const settings = 'export TEST_INPUT_TOKEN=not-a-real-token\n'.repeat(50);
    const detail = buildFailure('xcodebuild build', { code: 65, signal: null, stdout: `test input: the error\n${settings}`, stderr: '', timedOut: false, overflowed: false }, 20, ownOf([], {}));
    expect(detail).toBe('xcodebuild build exited 65:\ntest input: the error');
  });

  it('a line of the build log that it cannot read is quoted without the home folder and the checkout (test input)', async () => {
    const root = repo();
    const line = (at: string) => `ExecuteExternalTool xcstringstool compile --output-directory /nonexistent ${at}/x.xcstrings /Users/test-input/y`;
    const d = deps(tools(root, { replay: () => line(realpathSync(root)) }).exec);
    const units = await runCatalogGate(ctx(root), { ...d, env: { ...d.env, HOME: '/Users/test-input' } });
    expect(units[0]!.detail).toContain('--output-directory /nonexistent x.xcstrings ~/y');
  });

  it('an oversized or too deeply nested committed catalog is its own error unit naming it; the other catalog goes on', async () => {
    const root = repo();
    const BIG = 'ios/Big/Localizable.xcstrings';
    const DEEP = 'ios/Deep/Localizable.xcstrings';
    mkdirSync(path.join(root, 'ios/Big'));
    mkdirSync(path.join(root, 'ios/Deep'));
    writeFileSync(path.join(root, BIG), `{"sourceLanguage":"en","strings":{},"version":"1.0","pad":"${'p'.repeat(65 * 1024 * 1024)}"}`);
    writeFileSync(path.join(root, DEEP), `{"sourceLanguage":"en","strings":{"k":${'{"a":'.repeat(100)}1${'}'.repeat(100)}},"version":"1.0"}`);
    const units = await runCatalogGate(ctx(root), deps(tools(root).exec));
    const byUnit = Object.fromEntries(units.map((u) => [u.unit, u]));
    expect(byUnit[UNIT]!.outcome).toBe('pass');
    expect(byUnit[`ios:source:catalog:${BIG}`]).toMatchObject({ outcome: 'error', detail: expect.stringContaining(BIG) });
    expect(byUnit[`ios:source:catalog:${DEEP}`]).toMatchObject({ outcome: 'error', detail: expect.stringContaining('nested') });
  });
});

// Issue #172: `doctor` runs the gate with a context that says `readOnly`.
describe('the gate in a read-only run', () => {
  const entries = (root: string) => readdirSync(root, { recursive: true }).map(String).sort();

  it('starts no build and writes nothing: one not-run unit with the reason and the command that runs it', async () => {
    const root = repo();
    const before = entries(root);
    const { exec, calls } = tools(root);
    expect(await runCatalogGate({ ...ctx(root), readOnly: true }, deps(exec))).toEqual([{
      unit: BUILD_UNIT, scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], requires: 'build',
      detail: expect.stringMatching(/^the String Catalog gate builds the project with Xcode, which writes into it, and this run writes nothing there \(1 catalog not compared\); run npx izzy-ds@\S+ check$/),
    }]);
    expect(builds(calls)).toEqual([]);
    expect(entries(root)).toEqual(before);
  });

  it('an ordinary check is not weaker for it: the build runs and no unit is left out for it', async () => {
    const root = repo();
    const { exec, calls } = tools(root);
    const units = await runCatalogGate(ctx(root), deps(exec));
    expect(builds(calls)).toHaveLength(1);
    expect(units.map((u) => [u.unit, u.outcome, u.requires])).toEqual([[UNIT, 'pass', undefined]]);
  });

  it('a catalog that can\'t be read is still its own error; with no catalog there is no unit; a dead run\'s folder stays', async () => {
    const root = repo();
    writeFileSync(path.join(root, 'ios/App/Broken.xcstrings'), '{ (test input)');
    const units = await runCatalogGate({ ...ctx(root), readOnly: true }, deps(tools(root).exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([[BUILD_UNIT, 'not-run'], ['ios:source:catalog:ios/App/Broken.xcstrings', 'error']]);

    const none = repo(false);
    const host = await hostOf(repo());
    const stale = `${CATALOG_GATE_DIR}/run-${host}-999999999-00000000`;
    mkdirSync(path.join(none, stale), { recursive: true });
    expect(await runCatalogGate({ ...ctx(none), readOnly: true }, deps(tools(none).exec))).toEqual([]);
    expect(existsSync(path.join(none, stale))).toBe(true);
  });
});
