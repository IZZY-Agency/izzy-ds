// The source stage with the real SwiftLint 0.65.1 and the real Swift checker, on a copy of test/fixtures/ios/source/.
// Mac only, on request: IZZY_DS_IOS_E2E=1 and DEVELOPER_DIR naming a full Xcode. `beforeAll` resolves the fixture's
// tools package (it downloads the checksum-pinned SwiftLint artifact), so nothing else needs to. The checker is
// native-dist/ios/izzy-ds-swift-check when this checkout has one (Plan 5 Task 4), else the binary IZZY_DS_IOS_CHECKER
// names (a `swift build -c release` of native/ios/IzzyDSSwiftCheck); the test copies it with native/ios/rules.json into
// a package of its own whose manifest holds their digests, so the stage verifies them as it does in a release.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultIosDeps, type IosDeps } from '../../../../src/adapters/ios/deps.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { CHECKER_BIN } from '../../../../src/adapters/ios/toolchain.js';
import { sha256 } from '../../../../src/core/safe-fs.js';
import { tempDir } from '../../../helpers/temp.js';
import { CHECKER, ctx, RULES } from './support.js';

const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const checkerSource = existsSync(CHECKER_BIN) ? path.resolve(CHECKER_BIN) : process.env.IZZY_DS_IOS_CHECKER;
const ready = E2E && process.platform === 'darwin' && checkerSource !== undefined && existsSync(checkerSource);
if (E2E && !ready) {
  console.warn(`source.e2e skipped: needs macOS and a checker binary (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER); platform ${process.platform}, checker ${checkerSource ?? 'unset'}`);
}

describe.runIf(ready)('the iOS source stage with the real SwiftLint and checker (IZZY_DS_IOS_E2E)', () => {
  let root: string;
  let deps: IosDeps;

  beforeAll(async () => {
    root = tempDir('izzy-ds-ios-source-e2e-');
    cpSync('test/fixtures/ios/source', root, { recursive: true });
    const pkg = tempDir('izzy-ds-ios-source-pkg-');
    mkdirSync(path.join(pkg, 'native-dist/ios'), { recursive: true });
    cpSync(checkerSource!, path.join(pkg, CHECKER));
    cpSync('native/ios/rules.json', path.join(pkg, RULES));
    const digest = (rel: string) => sha256(readFileSync(path.join(pkg, rel)));
    writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files: { [CHECKER]: digest(CHECKER), [RULES]: digest(RULES) } }));
    deps = { ...defaultIosDeps(), pkgRoot: pkg };
    const developerDir = deps.env.DEVELOPER_DIR ?? deps.defaultDeveloperDir;
    const r = await deps.exec('/usr/bin/swift', ['package', '--package-path', path.join(root, '.izzy-ds/ios/tools'), 'resolve'], {
      cwd: root, env: { ...Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)), DEVELOPER_DIR: developerDir }, timeoutMs: 600_000,
    });
    if (r.code !== 0) throw new Error(`swift package resolve failed: ${r.stderr}`);
  }, 620_000);

  it('reports exactly the expected (file, rule) pairs; SwiftLint ran (Legacy.swift) and the dedupe hid its same-line findings', async () => {
    const units = await runIosSource(ctx(root, { tokens: [{ name: 'color.text.default', type: 'color', ios: 'Color.ds.textDefault' }] }), deps);
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['ios:source:ios/App/A.swift', 'fail'], ['ios:source:ios/App/Legacy.swift', 'fail'], ['ios:source:ios/App/Écran Test.swift', 'fail'],
    ]);
    expect(units.flatMap((u) => u.findings.map((f) => [f.file, f.rule]))).toEqual([
      ['ios/App/A.swift', 'ios/registry-only'],
      ['ios/App/Legacy.swift', 'ios/lint-color-literal'],
      ['ios/App/Écran Test.swift', 'ios/text-verbatim'],
    ]);
    expect(units[1]!.findings[0]).toMatchObject({ line: 4, snippet: 'let tint = #colorLiteral(red: 1, green: 0, blue: 0, alpha: 1)' });
  }, 120_000);
});
