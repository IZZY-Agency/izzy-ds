// Doctor writes nothing in an iOS project when the iOS adapter really runs (issue #172), and the String Catalog gate it
// leaves out is what an ordinary check runs. Mac only, on request: IZZY_DS_IOS_E2E=1, DEVELOPER_DIR naming a full Xcode,
// and this checkout's native payload (`npm run build:native:ios`). The project is a temp copy of the `sync` install
// fixture (a test input: its app folder is a synchronized group, so a catalog put there is the app's) with a String
// Catalog, tokens from the adapter's own generator, and the kit's tools package, resolved here (it downloads the
// checksum-pinned SwiftLint). The gate builds for the simulator SDK; nothing boots a simulator.
import { cpSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultIosDeps } from '../../../src/adapters/ios/deps.js';
import { iosAdapter } from '../../../src/adapters/ios/index.js';
import { CHECKER_BIN, DEFAULT_DEVELOPER_DIR, toolEnv } from '../../../src/adapters/ios/toolchain.js';
import { iosTokenOutput } from '../../../src/adapters/ios/tokens/output.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { parseConfig } from '../../../src/core/config.js';
import { REGISTRY_PATH } from '../../../src/core/registry.js';
import { runDoctor } from '../../../src/lifecycle/doctor.js';
import { buildRegistry } from '../../../src/tokens/registry-build.js';
import { canRun } from '../../helpers/mac-only.js';
import { tempDir } from '../../helpers/temp.js';
import { changes, digestTree } from '../../helpers/tree.js';
import { initRepo, isolateGit } from '../../support/git.js';
import { foldSet } from './tokens/sets.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const ready = canRun(E2E && process.platform === 'darwin' && existsSync(CHECKER_BIN), `there is no ${CHECKER_BIN}`);
if (E2E && !ready) console.warn(`doctor-read-only.e2e skipped: needs macOS and ${CHECKER_BIN} (npm run build:native:ios); platform ${process.platform}`);
const MINUTES = 60_000;
const DEVELOPER_DIR = process.env.DEVELOPER_DIR || DEFAULT_DEVELOPER_DIR;
// removing a build's DerivedData (temp.ts's cleanup hook) can take longer than the default 10 s
vi.setConfig({ hookTimeout: 5 * MINUTES });

const VIEW = 'ios:source:FixtureApp/ContentView.swift';
const GATE = 'ios:source:catalog-build';
const CATALOG = 'FixtureApp/Localizable.xcstrings';

/** The fixture app showing "Fixture" from its catalog, which lacks that key (test inputs), committed. */
async function project(): Promise<string> {
  const root = realpathSync.native(tempDir('izzy-ds-doctor-ios-'));
  const write = (rel: string, contents: string | Uint8Array) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), contents);
  };
  cpSync('test/fixtures/ios/install/sync', root, { recursive: true });
  cpSync('test/fixtures/ios/source/.izzy-ds/ios/tools', path.join(root, '.izzy-ds/ios/tools'), { recursive: true });
  write('FixtureApp/ContentView.swift', '// test input\nimport SwiftUI\n\nstruct ContentView: View {\n    var body: some View {\n        Text("Fixture")\n    }\n}\n');
  write(CATALOG, `${JSON.stringify({ sourceLanguage: 'en', strings: {}, version: '1.0' }, null, 2)}\n`);
  const text = JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' }, outputs: ['ios'],
    platforms: {
      ios: {
        level: 'strict', source: ['FixtureApp/**/*.swift'], translations: [CATALOG],
        options: {
          project: 'FixtureApp.xcodeproj', scheme: 'FixtureApp', appTarget: 'FixtureApp', bundleId: 'agency.izzy.test-input.fixture-app',
          catalogBuilds: [{ scheme: 'FixtureApp', destination: 'generic/platform=iOS Simulator' }], snapshots: 'Snapshots',
        },
      },
    },
  });
  const set = foldSet();
  const files = await iosTokenOutput.generate(set, parseConfig(text));
  for (const f of files) write(f.path, f.contents);
  write(REGISTRY_PATH, JSON.stringify(buildRegistry(set, 'fx', { web: {} }, { web: [], ios: files.map((f) => f.path), android: [] })));
  write('.izzy-ds/config.json', text);
  initRepo(root);
  const r = await defaultIosDeps().exec('/usr/bin/swift', ['package', '--package-path', path.join(root, '.izzy-ds/ios/tools'), 'resolve'], {
    cwd: root, env: toolEnv(DEVELOPER_DIR, process.env), timeoutMs: 10 * MINUTES,
  });
  if (r.code !== 0) throw new Error(`swift package resolve failed: ${r.stderr}`);
  return root;
}
const outcomes = (report: CheckReport | undefined) =>
  Object.fromEntries((report?.results ?? []).filter((r) => r.unit.startsWith('ios:')).map((r) => [r.unit, r.outcome]));

describe.runIf(ready)('doctor on an iOS project with the real Xcode, SwiftLint and checker (IZZY_DS_IOS_E2E)', () => {
  beforeAll(() => isolateGit());
  afterEach(() => void vi.unstubAllEnvs());

  it('writes nothing, ignored files and .git included, and says the String Catalog gate was not run; an ordinary check runs it', async () => {
    const root = await project();
    const env = { XDG_CONFIG_HOME: tempDir('izzy-ds-doctor-ios-user-') };
    const temp = tempDir('izzy-ds-doctor-ios-temp-'); // the run's system temp folder, so that nothing else writes there
    for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temp);
    const before = digestTree(root);
    const reports: CheckReport[] = [];
    const items = await runDoctor(root, { rendered: false, offline: true }, {
      adapters: [iosAdapter], env,
      runCheck: async (opts, extras) => {
        const report = await runCheck(opts, extras);
        reports.push(report);
        return report;
      },
    });
    expect(changes(before, digestTree(root))).toEqual([]);
    expect(digestTree(env.XDG_CONFIG_HOME).size).toBe(0);
    expect([...digestTree(temp).keys()]).toEqual([]);
    // SwiftLint and the checker judged the view for real; only the gate, which builds, was left out
    expect(outcomes(reports[0])).toMatchObject({ [VIEW]: 'pass', [GATE]: 'not-run' });
    expect(Object.values(outcomes(reports[0]))).not.toContain('error');
    expect(items.filter((i) => i.message.startsWith(GATE))).toEqual([
      { area: 'platforms', status: 'info', message: expect.stringMatching(/not verified \(.*builds the project with Xcode.* check\)$/) },
    ]);
    vi.unstubAllEnvs();

    const ordinary = await runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'] }, { env });
    expect(ordinary.results.filter((r) => r.requires === 'build')).toEqual([]);
    expect(outcomes(ordinary)).toMatchObject({ [VIEW]: 'pass', [`ios:source:catalog:${CATALOG}`]: 'fail' });
    expect(outcomes(ordinary)).not.toHaveProperty([GATE]);
  }, 40 * MINUTES);
});
