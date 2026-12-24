// The source stage with the real SwiftLint 0.65.1 and the real Swift checker, on a copy of test/fixtures/ios/source/.
// Mac only, on request: IZZY_DS_IOS_E2E=1 and DEVELOPER_DIR naming a full Xcode. `beforeAll` resolves the fixture's
// tools package (it downloads the checksum-pinned SwiftLint artifact), so nothing else needs to. The checker is
// native-dist/ios/izzy-ds-swift-check when this checkout has one (Plan 5 Task 4), else the binary IZZY_DS_IOS_CHECKER
// names (a `swift build -c release` of native/ios/IzzyDSSwiftCheck); the test copies it with native/ios/rules.json into
// a package of its own whose manifest holds their digests, so the stage verifies them as it does in a release.
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultIosDeps, type IosDeps } from '../../../../src/adapters/ios/deps.js';
import { checkerRequest, runCheckerRequest } from '../../../../src/adapters/ios/source/checker.js';
import { dedupe, runIosSource, SAME_MEANING } from '../../../../src/adapters/ios/source/run-source.js';
import { lintFiles, pinnedSwiftLint, type SwiftLintTool } from '../../../../src/adapters/ios/source/swiftlint.js';
import { CHECKER_BIN } from '../../../../src/adapters/ios/toolchain.js';
import type { Finding } from '../../../../src/core/types.js';
import { sha256 } from '../../../../src/core/safe-fs.js';
import { canRun } from '../../../helpers/mac-only.js';
import { tempDir } from '../../../helpers/temp.js';
import { CHECKER, ctx, RULES } from './support.js';

// The checker's own fixtures (test inputs) and the registry its tests check them with (TestSupport.swift).
const CHECKER_FIXTURES = 'native/ios/IzzyDSSwiftCheck/Tests/IzzyDSSwiftCheckCoreTests/Fixtures';
const CHECKER_TEST_REGISTRY = [
  'Color.ds.actionPrimary', 'Color.ds.surfaceRaised', 'Color.ds.textDefault', 'DS.Motion.quick', 'DS.Opacity.muted',
  'DS.Radius.control', 'DS.Space.inlineMd', 'Font.ds.body', 'Font.ds.headline', 'Font.ds.title',
];
const swiftFiles = (dir: string, rel = ''): string[] => readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
  const r = rel === '' ? e.name : `${rel}/${e.name}`;
  return e.isDirectory() ? swiftFiles(dir, r) : e.name.endsWith('.swift') ? [r] : [];
});
const E2E = process.env.IZZY_DS_IOS_E2E === '1';
const checkerSource = existsSync(CHECKER_BIN) ? path.resolve(CHECKER_BIN) : process.env.IZZY_DS_IOS_CHECKER;
const ready = canRun(E2E && process.platform === 'darwin' && checkerSource !== undefined && existsSync(checkerSource), `there is no checker (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER)`);
if (E2E && !ready) {
  console.warn(`source.e2e skipped: needs macOS and a checker binary (${CHECKER_BIN} or IZZY_DS_IOS_CHECKER); platform ${process.platform}, checker ${checkerSource ?? 'unset'}`);
}

describe.runIf(ready)('the iOS source stage with the real SwiftLint and checker (IZZY_DS_IOS_E2E)', () => {
  let root: string;
  let deps: IosDeps;
  let tool: SwiftLintTool;
  let realRoot: string;

  // Both real tools over `files` (each file checked with itself as context), then the stage's dedupe: what a user sees.
  async function judge(files: string[], each = true): Promise<{ checker: Finding[]; swiftlint: Finding[]; kept: Finding[] }> {
    const checker: Finding[] = [];
    for (const group of each ? files.map((f) => [f]) : [files]) {
      const request = await checkerRequest(realRoot, { inScope: group, all: group }, CHECKER_TEST_REGISTRY, deps);
      checker.push(...(await runCheckerRequest(request, deps, root)).findings);
    }
    const linted = await lintFiles({ root }, files, tool, deps, realRoot);
    expect(linted.unplaced).toEqual([]);
    expect([...linted.unproven]).toEqual([]);
    return { checker, swiftlint: linted.findings, kept: dedupe(checker, linted.findings) };
  }
  const at = (fs: Finding[]) => fs.map((f) => [f.line, f.rule]).sort((a, b) => Number(a[0]) - Number(b[0]) || String(a[1]).localeCompare(String(b[1])));
  function write(rel: string, text: string): string {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
    return rel;
  }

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
    realRoot = realpathSync(root);
    tool = await pinnedSwiftLint(root, developerDir, deps);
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

  // Review codex-1 V11-V14: a SwiftLint rule never flags what the checker accepts. Every SwiftLint finding on the
  // checker's own fixtures must sit on a line where the checker reports the same meaning (dedupe's table), so nothing
  // is left once the stage dedupes.
  it("the checker's fixtures through the real SwiftLint: no finding the checker does not also make", async () => {
    cpSync(CHECKER_FIXTURES, path.join(root, 'checker-fixtures'), { recursive: true });
    const files = swiftFiles(root, 'checker-fixtures').sort();
    expect(files.length).toBeGreaterThan(50);
    const { checker, swiftlint } = await judge(files);
    const show = (f: Finding) => `${f.file}:${f.line} ${f.rule}`;
    const flagged = new Set(checker.map((f) => `${f.file}:${f.line}`));
    // (1) the accepted examples, every line the checker reports nothing on: SwiftLint's raw output has no finding there
    expect(swiftlint.filter((f) => !flagged.has(`${f.file}:${f.line}`)).map(show)).toEqual([]);
    // (2) the rejected examples: each SwiftLint finding has a checker finding of the table's meaning on its line
    const rejected = swiftlint.filter((f) => flagged.has(`${f.file}:${f.line}`));
    expect(rejected.length).toBeGreaterThan(0);
    const unmatched = rejected.filter((f) => !checker.some((c) => c.file === f.file && c.line === f.line && (SAME_MEANING[f.rule] ?? []).includes(c.rule)));
    expect(unmatched.map(show)).toEqual([]);
  }, 600_000);

  it('the kit rules on ordinary code: zero, non-UI labels and string lookalikes are not flagged; a named font is (V11-V13)', async () => {
    const file = write('probe/Rules.swift', [
      '// test input: probes for the kit SwiftLint rules',
      'import SwiftUI',
      'let a = Text("x").font(.custom("Inter", size: 12))',
      'let b = "….font(.custom(\\"Inter\\", size: 12))…"',
      'let c = Text("x").padding(0).frame(width: 0, height: 0.0)',
      'let d = VStack(spacing: 0) { Text("x") }',
      'let e = samplePoints(spacing: 8)',
      'let f = Text("x").frame(width: 12)',
      'let g = HStack(alignment: .top, spacing: 8) { Text("x") }',
      'let h = RoundedRectangle(cornerRadius: 8)',
      'let i = makeShape(cornerRadius: 8)',
      'let j = Text("x").cornerRadius(0).padding(.horizontal, 0.0)',
      'func k() -> Font { .system(size: 17) } // the checker reports it where k() is used',
      '// .frame(width: 12) in a comment',
      '',
    ].join('\n'));
    const { swiftlint } = await judge([file]);
    expect(at(swiftlint)).toEqual([
      [3, 'ios/lint-font-size'], [8, 'ios/lint-raw-frame'], [9, 'ios/lint-raw-spacing'], [10, 'ios/lint-raw-radius'],
    ]);
  }, 120_000);

  it('a number counts only as the whole argument: an expression or another spelling is the checker\'s (W06)', async () => {
    const file = write('probe/Standalone.swift', [
      '// test input: probes for the standalone-literal rule',
      'import SwiftUI',
      'let a = Text("x").frame(width: 0.5 * geometry.size.width)',
      'let b = Text("x").frame(width: geometry.size.width * 0.5)',
      'let c = Text("x").frame(width: 12)',
      'let d = Text("x").frame(width: 12, height: 8)',
      'let e = Text("x").frame(',
      '    width: 12',
      ')',
      'let f = Text("x").frame(width: 1e3).padding(0x10).padding(1_000)',
      'let g = Text("x").padding(8 + inset).cornerRadius(4 * scale)',
      'let h = Text("x").padding(.horizontal, 8).cornerRadius(4)',
      'let i = VStack(spacing: 2 * gap) { Text("x") }',
      '',
    ].join('\n'));
    const { swiftlint } = await judge([file]);
    expect(at(swiftlint)).toEqual([
      [5, 'ios/lint-raw-frame'], [6, 'ios/lint-raw-frame'], [6, 'ios/lint-raw-frame'], [8, 'ios/lint-raw-frame'],
      [12, 'ios/lint-raw-padding'], [12, 'ios/lint-raw-radius'],
    ]);
  }, 120_000);

  it('a violation in a file whose on-disk name is decomposed is placed on that file (W04)', async () => {
    const file = write('probe/E\u0301cran Probe.swift', '// test input\nimport SwiftUI\nlet t = Text(verbatim: "x")\n');
    expect(readdirSync(path.join(root, 'probe'))).toContain('E\u0301cran Probe.swift'); // APFS keeps the form it was given
    const reported: string[] = [];
    const exec: IosDeps['exec'] = async (bin, args, opts) => {
      const r = await deps.exec(bin, args, opts);
      if (args[0] === 'lint') reported.push(...(JSON.parse(r.stdout) as { file: string }[]).map((v) => v.file));
      return r;
    };
    const linted = await lintFiles({ root }, [file], tool, { ...deps, exec }, realRoot);
    expect(linted.unplaced).toEqual([]);
    expect(linted.findings.map((f) => [f.file, f.line, f.rule])).toEqual([[file, 3, 'ios/lint-text-verbatim']]);
    const form = (s: string) => (s === s.normalize('NFC') ? 'NFC' : s === s.normalize('NFD') ? 'NFD' : 'mixed');
    // SwiftLint 0.65.1 reports the file in the form it was given and lies on disk (NFD here); realpath places it
    expect(reported.map((f) => form(path.basename(f)))).toEqual(['NFD']);
  }, 120_000);

  it('a value defined in a file that cannot be read: the checker unit says the others were judged without it (W02)', async () => {
    write('w02/Sizes.swift', '// test input\nimport SwiftUI\nfunc cardWidth() -> CGFloat { 12 }\n');
    write('w02/Card.swift', '// test input\nimport SwiftUI\nstruct Card: View {\n    var body: some View {\n        Text("x").frame(width: cardWidth())\n    }\n}\n');
    const c = ctx(root, { source: ['w02/**/*.swift'] });
    // with its context the checker follows cardWidth() to the raw 12 and reports it at its use
    const full = await runIosSource(c, deps);
    expect(full.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:w02/Card.swift', 'fail'], ['ios:source:w02/Sizes.swift', 'pass']]);
    chmodSync(path.join(root, 'w02/Sizes.swift'), 0o000);
    try {
      const units = await runIosSource(c, deps);
      expect(units.map((u) => [u.unit, u.outcome])).toEqual([
        ['ios:source:checker', 'error'], ['ios:source:w02/Card.swift', 'pass'], ['ios:source:w02/Sizes.swift', 'error'],
      ]);
      expect(units[0]!.detail).toContain('w02/Sizes.swift');
    } finally {
      chmodSync(path.join(root, 'w02/Sizes.swift'), 0o644);
    }
  }, 120_000);

  it('a long line with no closing parenthesis is linted in linear time (V14)', async () => {
    const file = write('probe/Long.swift', `// test input: one 520 kB line\nlet s = "${'.frame(width .custom(size '.repeat(20_000)}"\nlet f = Text("x").frame(width: 12)\n`);
    const started = Date.now();
    const { swiftlint } = await judge([file]);
    // the rules before review codex-1 took 313 s on this line, these 0.63 s (evidence/codex-1/V14-long-line.txt)
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(at(swiftlint)).toEqual([[3, 'ios/lint-raw-frame']]);
  }, 120_000);

  it('a checker finding and a SwiftLint finding of other meanings on one line both stay (V04)', async () => {
    const file = write('probe/Pair.swift', '// test input\nimport SwiftUI\n\n\nlet tint = #colorLiteral(red: 1, green: 0, blue: 0, alpha: 1); let t = Text(verbatim: "x")\n');
    const { checker, kept } = await judge([file]);
    expect(checker.filter((f) => f.line === 5).map((f) => f.rule)).toContain('ios/text-verbatim');
    expect(at(kept).filter(([line]) => line === 5).map(([, rule]) => rule)).toContain('ios/lint-color-literal');
  }, 120_000);

  // What the look-behind misses on purpose, left to the native checker: a label after a nested parenthesis in its call,
  // and a label more than 300 characters into its call.
  it('a label after nested parentheses: no SwiftLint finding, the checker reports it', async () => {
    const file = write('probe/Nested.swift', '// test input\nimport SwiftUI\nstruct N: View {\n    let w: CGFloat = 0\n    var body: some View {\n        Text("x").frame(width: max(w, w), height: 12)\n    }\n}\n');
    const { checker, swiftlint } = await judge([file]);
    expect(swiftlint).toEqual([]);
    expect(at(checker)).toContainEqual([6, 'ios/registry-only']);
  }, 120_000);

  it('a label more than 300 characters into its call: no SwiftLint finding, the checker reports it', async () => {
    const long = `w${'x'.repeat(320)}`;
    const file = write('probe/Far.swift', `// test input\nimport SwiftUI\nstruct F: View {\n    let ${long}: CGFloat = 0\n    var body: some View {\n        Text("x").frame(minWidth: ${long}, maxHeight: 12)\n    }\n}\n`);
    const { checker, swiftlint } = await judge([file]);
    expect(swiftlint).toEqual([]);
    expect(at(checker)).toContainEqual([6, 'ios/registry-only']);
  }, 120_000);
});
