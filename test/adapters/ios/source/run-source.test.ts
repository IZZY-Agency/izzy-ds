import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../helpers/temp.js';
import type { ExecResult } from '../../../../src/adapters/ios/exec.js';
import { runIosSource, SWIFTLINT_PATHS_UNIT } from '../../../../src/adapters/ios/source/run-source.js';
import { IZZY_SWIFTLINT_RULES } from '../../../../src/adapters/ios/source/swiftlint-config.js';
import { SWIFTLINT_CONFIG } from '../../../../src/adapters/ios/source/swiftlint.js';
import { checkerAnswer, ctx, deps, fakeXcode, isChecker, isSwiftLint, lintFiles, repo, tools, violation } from './support.js';
import { limit } from '../../../helpers/limits.js';

const A = '// test input\nimport SwiftUI\n\nstruct A: View {\n    var body: some View {\n        Text("b").padding(13)\n    }\n}\n';
const SWIFT = { 'ios/App/A.swift': A, 'ios/App/B.swift': '// test input\nlet b = 1\n' };

describe('runIosSource', () => {
  it('maps SwiftLint JSON', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ lint: () => ({ code: 2, stdout: JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding', 'A literal padding')]) }) });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'fail'], ['ios:source:ios/App/B.swift', 'pass']]);
    expect(units[0]!.findings).toEqual([{
      rule: 'ios/lint-raw-padding', file: 'ios/App/A.swift', line: 6, scope: 'ios', stage: 'source', snippet: 'Text("b").padding(13)', message: 'A literal padding',
    }]);
  });

  it('runs SwiftLint with the fixed argument list, the kit config and DEVELOPER_DIR', async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools();
    const d = deps(exec);
    await runIosSource(ctx(root), d);
    const lint = calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint');
    expect(lint).toHaveLength(1);
    expect(lint[0]!.args).toEqual([
      'lint', '--strict', '--no-cache', '--quiet', '--reporter', 'json', '--config', SWIFTLINT_CONFIG,
      ...IZZY_SWIFTLINT_RULES.flatMap((r) => ['--only-rule', r.id]), '--', 'ios/App/A.swift', 'ios/App/B.swift',
    ]);
    expect(lint[0]!.opts.cwd).toBe(root);
    expect(lint[0]!.opts.timeoutMs).toBe(300_000);
    expect(lint[0]!.opts.env.DEVELOPER_DIR).toMatch(/Xcode\.app\/Contents\/Developer$/);
    expect(readFileSync(path.join(root, SWIFTLINT_CONFIG), 'utf8')).toContain('izzy_ds_raw_padding:');
  });

  it('cleans SwiftLint\'s stderr before it cuts a line, so that no part of the home folder is left at the cut (test input)', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ lint: () => ({ code: 133, stderr: `${'x'.repeat(490)} /Users/test-input/y\n` }) });
    const d = deps(exec);
    const units = await runIosSource(ctx(root), { ...d, env: { ...d.env, HOME: '/Users/test-input' } });
    expect(units[0]!.detail).toContain('~/y');
    expect(units[0]!.detail).not.toContain('/Users/');
  });

  for (const crash of [{ code: null, signal: 'SIGTRAP' }, { code: 133, signal: null }]) {
    it(`a SwiftLint crash (${JSON.stringify(crash)}) → exactly one error unit 'ios:source:swiftlint' and no file units`, async () => {
      const root = await repo(SWIFT);
      const { exec } = tools({ lint: () => ({ ...crash, stderr: 'SourceKittenFramework/library_wrapper.swift:63: Fatal error: Loading sourcekitdInProc.framework failed\n' }) });
      const units = await runIosSource(ctx(root), deps(exec));
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ unit: 'ios:source:swiftlint', outcome: 'error' });
      expect(units[0]!.detail).toContain('Fatal error: Loading sourcekitdInProc.framework failed');
      expect(units[0]!.detail).toContain(crash.signal ?? 'exited 133');
    });
  }

  it('anything on SwiftLint\'s stderr makes an exit 0 or 2 an error (a rule it could not load)', async () => {
    const root = await repo(SWIFT);
    const stderr = "warning: Invalid configuration for 'izzy_ds_raw_spacing' rule. Falling back to default.\nwarning: 'izzy_ds_raw_spacing' is not a valid rule identifier\n";
    for (const code of [0, 2]) {
      const { exec } = tools({ lint: () => ({ code, stderr, stdout: code === 2 ? JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding')]) : '[]' }) });
      const units = await runIosSource(ctx(root), deps(exec));
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ unit: 'ios:source:swiftlint', outcome: 'error' });
      expect(units[0]!.detail).toContain('is not a valid rule identifier');
    }
  });

  const failures: [string, Partial<ExecResult>][] = [
    ['exit 1 (no lintable files)', { code: 1, stderr: "Error: No lintable files found at paths: 'ios/App/A.swift'\n" }],
    ['a timeout', { code: null, signal: 'SIGTERM', timedOut: true }],
    ['an overflow', { code: null, signal: 'SIGTERM', overflowed: true }],
    ['stdout that is not JSON', { code: 2, stdout: 'Linting A.swift' }],
    ['JSON that is not a violation list', { code: 2, stdout: '{"file":"x"}' }],
    ['exit 2 with no violation', { code: 2, stdout: '[]' }],
    ['exit 0 with violations', { code: 0, stdout: 'VIOLATION' }],
    ['a rule it was not asked for', { code: 2, stdout: 'FOREIGN' }],
  ];
  for (const [what, r] of failures) {
    it(`SwiftLint with ${what} → one error unit`, async () => {
      const root = await repo(SWIFT);
      const fill = (s: string | undefined) => s === 'VIOLATION' ? JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding')])
        : s === 'FOREIGN' ? JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'force_cast')]) : s;
      const { exec } = tools({ lint: () => ({ ...r, stdout: fill(r.stdout) ?? '' }) });
      const units = await runIosSource(ctx(root), deps(exec));
      expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:swiftlint', 'error']]);
    });
  }

  it('a SwiftLint that is not 0.65.1 → one error unit that says how to resolve the pinned one, and no lint', async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools({ version: () => ({ stdout: '0.63.2\n' }) });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'ios:source:swiftlint', outcome: 'error' });
    expect(units[0]!.detail).toContain('0.63.2');
    expect(units[0]!.detail).toContain('swift package --package-path .izzy-ds/ios/tools resolve');
    expect(calls.some((c) => c.args[0] === 'lint' || isChecker(c))).toBe(false);
  });

  it("no full Xcode → exactly one error unit 'ios:source:xcode' naming DEVELOPER_DIR, and nothing is spawned", async () => {
    const root = await repo(SWIFT);
    const clt = path.join(fakeXcode(), '..', '..', '..', 'CommandLineTools'); // a folder that is not a full Xcode
    for (const env of [{ DEVELOPER_DIR: clt }, {}]) {
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root), deps(exec, { env, defaultDeveloperDir: '/nonexistent/Xcode.app/Contents/Developer' }));
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ unit: 'ios:source:xcode', outcome: 'error' });
      expect(units[0]!.detail).toContain('DEVELOPER_DIR');
      expect(calls).toEqual([]);
    }
  });

  it("a checker that is missing or fails its integrity check → one error unit 'ios:source:checker'", async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root), deps(exec, { pkgRoot: path.join(fakeXcode(), 'no-package') }));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:checker', 'error']]);
    expect(units[0]!.detail).toContain('native-dist/ios/izzy-ds-swift-check');
    expect(calls.some((c) => isChecker(c) || c.args[0] === 'lint')).toBe(false);
  });

  it("checker exit 2 → exactly one error unit 'ios:source:checker' with its stderr line; the same for unparsable stdout", async () => {
    const root = await repo(SWIFT);
    const runs = [
      tools({ checker: () => ({ code: 2, stderr: 'izzy-ds-swift-check: request: unsupported version 2\n' }) }),
      tools({ checker: () => ({ stdout: 'not json' }) }),
      tools({ checker: () => ({ code: null, signal: 'SIGKILL' }) }),
      tools({ checker: () => ({ code: null, signal: 'SIGTERM', timedOut: true }) }),
    ];
    const details: string[] = [];
    for (const { exec } of runs) {
      const units = await runIosSource(ctx(root), deps(exec));
      expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:checker', 'error']]);
      details.push(units[0]!.detail!);
    }
    expect(details[0]).toContain('izzy-ds-swift-check: request: unsupported version 2');
    expect(details[1]).toContain('not JSON');
    expect(details[2]).toContain('SIGKILL');
    expect(details[3]).toContain('timed out');
  });

  it('a checker answer off its contract, or about a file it was not asked about, is an error', async () => {
    const root = await repo(SWIFT);
    const finding = (file: string) => ({ rule: 'ios/registry-only', scope: 'ios', stage: 'source', message: 'm', file, line: 6, symbol: 's', snippet: 'x' });
    for (const answer of [
      () => ({ findings: [finding('ios/App/Other.swift')] }),
      () => ({ findings: [finding('/abs/A.swift')] }),
      () => ({ findings: [{ ...finding('ios/App/A.swift'), extra: 1 }] }),
      () => ({ version: 2 }),
      () => ({ usage: { 'ios/App/Other.swift': [] } }),
      () => ({ gallery: [{ component: 'Button', state: 'default', file: 'elsewhere/G.swift', line: 1 }] }),
    ]) {
      const { exec } = tools({ checker: checkerAnswer(answer) });
      const units = await runIosSource(ctx(root), deps(exec));
      expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:checker', 'error']]);
    }
  });

  it('a checker finding on the same line hides the SwiftLint one', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({
      lint: () => ({ code: 2, stdout: JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding'), violation(root, 'ios/App/B.swift', 2, 'izzy_ds_raw_spacing')]) }),
      checker: checkerAnswer(() => ({ findings: [{ rule: 'ios/registry-only', scope: 'ios', stage: 'source', message: 'a raw value', file: 'ios/App/A.swift', line: 6, symbol: 'A.body', snippet: '13' }] })),
    });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units[0]!.findings.map((f) => f.rule)).toEqual(['ios/registry-only']);
    expect(units[1]!.findings.map((f) => f.rule)).toEqual(['ios/lint-raw-spacing']);
  });

  it('a checker finding of another meaning on the same line hides nothing (V04)', async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({
      lint: () => ({ code: 2, stdout: JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_color_literal'), violation(root, 'ios/App/A.swift', 6, 'izzy_ds_text_verbatim')]) }),
      checker: checkerAnswer(() => ({ findings: [{ rule: 'ios/text-verbatim', scope: 'ios', stage: 'source', message: 'verbatim', file: 'ios/App/A.swift', line: 6, symbol: 'A.body', snippet: 'x' }] })),
    });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units[0]!.findings.map((f) => f.rule)).toEqual(['ios/lint-color-literal', 'ios/text-verbatim']);
  });

  it('keeps suppression findings in their unit', async () => {
    const root = await repo(SWIFT);
    const suppression = { rule: 'ios/inline-suppression', scope: 'ios', stage: 'source', message: 'suppressed', file: 'ios/App/B.swift', line: 1, symbol: '', snippet: '// swiftlint:disable:next izzy_ds_raw_padding', suppression: { marker: 'swiftlint:disable:next izzy_ds_raw_padding', reason: 'test input' } };
    const { exec } = tools({ checker: checkerAnswer(() => ({ findings: [suppression] })) });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units[1]).toMatchObject({ unit: 'ios:source:ios/App/B.swift', outcome: 'fail', findings: [suppression] });
  });

  it("a SwiftLint path outside the repository is reported as such, and its chunk's files are not judged (V05)", async () => {
    const root = await repo(SWIFT);
    const { exec } = tools({ lint: () => ({ code: 2, stdout: JSON.stringify([violation('/elsewhere', 'ios/App/A.swift', 6, 'izzy_ds_raw_padding'), violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding')]) }) });
    const units = await runIosSource(ctx(root), deps(exec));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'error'], ['ios:source:ios/App/B.swift', 'error'], [SWIFTLINT_PATHS_UNIT, 'error']]);
    expect(units[2]!.detail).toContain('/elsewhere/ios/App/A.swift');
    expect(units[2]!.detail).toContain('does not exist');
    expect(units[1]!.detail).toContain(SWIFTLINT_PATHS_UNIT);
  });

  for (const [name, env] of [['DEVELOPER_DIR set', 'set'], ['neither option nor DEVELOPER_DIR set', 'default']] as const) {
    it(`edit tier spawns only swiftlint and the checker (${name})`, async () => {
      const root = await repo({ ...SWIFT, 'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{},"version":"1.0"}' });
      const { exec, calls } = tools();
      const d = env === 'set' ? deps(exec) : deps(exec, { env: { PATH: '/usr/bin' }, defaultDeveloperDir: fakeXcode() });
      const units = await runIosSource(ctx(root, { translations: ['ios/**/*.xcstrings'] }), d);
      expect(units.map((u) => u.outcome)).not.toContain('error');
      expect(calls.length).toBeGreaterThan(0);
      for (const c of calls) expect(isSwiftLint(c) || isChecker(c)).toBe(true);
      expect(calls.every((c) => !/xcode-select|xcodebuild|xcrun|simctl/.test(c.file))).toBe(true);
    });
  }

  it('201 in-scope files → two SwiftLint lint spawns, of 200 and 1 files, each file once', async () => {
    const files = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`ios/App/F${String(i).padStart(3, '0')}.swift`, '// test input\n']));
    const root = await repo(files);
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root), deps(exec));
    const lint = calls.filter((c) => isSwiftLint(c) && c.args[0] === 'lint');
    expect(lint.map((c) => lintFiles(c).length)).toEqual([200, 1]);
    expect(lint.flatMap(lintFiles)).toEqual(Object.keys(files).sort());
    expect(units).toHaveLength(201);
  }, limit(30_000)); // 201 files written and read: about 2.5 s alone, more under the shared machine's load

  it("the request's registry drops symbols of non-emitted types", async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools();
    await runIosSource(ctx(root), deps(exec));
    const req = JSON.parse(calls.find(isChecker)!.opts.input!) as Record<string, unknown>;
    expect(req.registry).toEqual(['Color.ds.textDefault']);
    expect(calls.find(isChecker)!.args).toEqual(['check', '--request', '-']);
  });

  it("scope {all:false, files:['ios/App/A.swift','web/x.css']}", async () => {
    const root = await repo(SWIFT);
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { scope: { all: false, files: ['ios/App/A.swift', 'web/x.css'], components: [] } }), deps(exec));
    expect(units.map((u) => u.unit)).toEqual(['ios:source:ios/App/A.swift']);
    const req = JSON.parse(calls.find(isChecker)!.opts.input!) as Record<string, unknown>;
    expect(req.files).toEqual(['ios/App/A.swift']);
    expect(req.contextFiles).toEqual(['ios/App/A.swift', 'ios/App/B.swift']);
    expect(req.version).toBe(1);
    expect(path.isAbsolute(req.root as string)).toBe(true);
    expect(req.rules).toMatch(/native-dist\/ios\/rules\.json$/);
    expect(calls.filter((c) => c.args[0] === 'lint').flatMap(lintFiles)).toEqual(['ios/App/A.swift']);
  });

  it('generated and kit files are never linted', async () => {
    const root = await repo({
      ...SWIFT,
      'ios/Generated/Tokens.swift': '// test input\n',
      '.izzy-ds/ios/IzzyDSTestKit/Sources/X.swift': '// test input\n',
      'ios/.build/checkouts/P/Y.swift': '// test input\n',
      'ios/DerivedData/Z.swift': '// test input\n',
      'Pods/Q/Q.swift': '// test input\n',
      'tokens-dist/ios/izzy/DSTokens/Sources/DSTokens/Color.swift': '// test input\n',
    });
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, {
      source: ['**/*.swift'], generated: ['ios/Generated/**'], registryIos: ['tokens-dist/ios/izzy/DSTokens/Sources/DSTokens/Color.swift'],
    }), deps(exec));
    expect(units.map((u) => u.unit)).toEqual(['ios:source:ios/App/A.swift', 'ios:source:ios/App/B.swift']);
    const req = JSON.parse(calls.find(isChecker)!.opts.input!) as { contextFiles: string[] };
    expect(req.contextFiles).toEqual(['ios/App/A.swift', 'ios/App/B.swift']);
    expect(calls.filter((c) => c.args[0] === 'lint').flatMap(lintFiles)).toEqual(['ios/App/A.swift', 'ios/App/B.swift']);
  });

  it("'ios/App/Écran Test.swift' is one argv element and unit 'ios:source:ios/App/Écran Test.swift'", async () => {
    const root = await repo({ 'ios/App/Écran Test.swift': '// test input\nText(verbatim: "x")\n', 'ios/App/-dash.swift': '// test input\n' });
    const { exec, calls } = tools({ lint: () => ({ code: 2, stdout: JSON.stringify([violation(root, 'ios/App/Écran Test.swift', 2, 'izzy_ds_text_verbatim')]) }) });
    const units = await runIosSource(ctx(root), deps(exec));
    const lint = calls.find((c) => c.args[0] === 'lint')!;
    expect(lintFiles(lint)).toEqual(['ios/App/-dash.swift', 'ios/App/Écran Test.swift']);
    expect(lint.args.at(-1)).toBe('ios/App/Écran Test.swift');
    expect(units.map((u) => u.unit)).toEqual(['ios:source:ios/App/-dash.swift', 'ios:source:ios/App/Écran Test.swift']);
    expect(units[1]!.findings[0]).toMatchObject({ file: 'ios/App/Écran Test.swift', line: 2, snippet: 'Text(verbatim: "x")' });
  });

  it('no Swift file in scope → no tool is resolved or spawned', async () => {
    const root = await repo({ 'web/x.css': 'a{}' });
    const { exec, calls } = tools();
    expect(await runIosSource(ctx(root), deps(exec, { env: {} }))).toEqual([]);
    expect(calls).toEqual([]);
  });

  it('off macOS nothing is spawned and the stage is not-run, needing the CI environment', async () => {
    const root = await repo({ ...SWIFT, 'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{"Hi!":{}},"version":"1.0"}' });
    for (const os of ['linux', 'win32'] as const) {
      const { exec, calls } = tools();
      const units = await runIosSource(ctx(root, { tier: 'pr', translations: ['ios/**/*.xcstrings'] }), deps(exec, { os }));
      expect(units).toEqual([expect.objectContaining({ unit: 'ios:source', outcome: 'not-run', requires: 'ci-environment' })]);
      expect(units[0]!.detail).toContain('macOS');
      expect(calls).toEqual([]);
    }
  });
});

// Issue #172: `doctor` runs the stage with a context that says `readOnly`.
describe('runIosSource: a read-only run', () => {
  afterEach(() => void vi.unstubAllEnvs());

  it('a temp folder inside the project: SwiftLint is an error that says what to set, and nothing is created there (review 1, 1)', async () => {
    const root = await repo({ ...SWIFT, 'tmp/keep.txt': 'x' }); // test input
    const entries = () => readdirSync(root, { recursive: true }).map(String).sort();
    const before = entries();
    const { exec, calls } = tools();
    const d = deps(exec);
    vi.stubEnv('TMPDIR', path.join(root, 'tmp'));
    const units = await runIosSource({ ...ctx(root), readOnly: true }, d);
    expect(units).toContainEqual(expect.objectContaining({ unit: 'ios:source:swiftlint', outcome: 'error', detail: expect.stringMatching(/temp folder is inside the project.*set TMPDIR/) }));
    expect(calls.filter((c) => c.args[0] === 'lint')).toEqual([]);
    expect(entries()).toEqual(before);
  });

  it('writes nothing into the project: SwiftLint reads its config from a temp folder that is gone afterwards', async () => {
    const temp = realpathSync(tempDir('izzy-ds-ios-temp-'));
    const root = await repo(SWIFT);
    const entries = () => readdirSync(root, { recursive: true }).map(String).sort();
    const before = entries();
    const seen: { config: string; text: string; entries: string[] }[] = [];
    const { exec } = tools({
      lint: (c) => {
        const config = c.args[c.args.indexOf('--config') + 1]!;
        seen.push({ config, text: readFileSync(path.resolve(root, config), 'utf8'), entries: entries() });
        return { code: 2, stdout: JSON.stringify([violation(root, 'ios/App/A.swift', 6, 'izzy_ds_raw_padding')]) };
      },
    });
    const d = deps(exec);
    vi.stubEnv('TMPDIR', temp);
    const units = await runIosSource({ ...ctx(root), readOnly: true }, d);
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([['ios:source:ios/App/A.swift', 'fail'], ['ios:source:ios/App/B.swift', 'pass']]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.config.startsWith(`${temp}${path.sep}`), seen[0]!.config).toBe(true);
    expect(seen[0]!.text).toContain('izzy_ds_raw_padding:');
    expect(seen[0]!.entries).toEqual(before);
    expect(entries()).toEqual(before);
    expect(readdirSync(temp)).toEqual([]);
  });
});
