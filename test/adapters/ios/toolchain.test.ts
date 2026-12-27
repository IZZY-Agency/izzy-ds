import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { IosDeps } from '../../../src/adapters/ios/deps.js';
import { KILL_GRACE_MS, execFileExec, type Exec, type ExecResult } from '../../../src/adapters/ios/exec.js';
import {
  DEFAULT_DEVELOPER_DIR, editDeveloperDirRefused, IosToolError, PINNED_DEVELOPER_DIR, PINNED_XCODE, SWIFTLINT_BIN, iosCompatVersions, resolveChecker,
  resolveDeveloperDir, resolveSwiftLint, SWIFTLINT_SHA256, toolEnv, xcodeVersion,
} from '../../../src/adapters/ios/toolchain.js';
import { ToolRefusals } from '../../../src/check/tool-refusals.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';
import { limit } from '../../helpers/limits.js';

// Every path and file below is a test input: a temp tree shaped like the parts of Xcode 27.0 the adapter checks
// (verified on /Applications/Xcode.app), not a real Xcode.
const XCODEBUILD = 'usr/bin/xcodebuild';
const SOURCEKITD = 'Toolchains/XcodeDefault.xctoolchain/usr/lib/sourcekitdInProc.framework';

const plist = (version: string) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  '<dict>',
  '\t<key>BuildVersion</key>',
  '\t<string>2</string>',
  '\t<key>CFBundleShortVersionString</key>',
  `\t<string>${version}</string>`,
  '\t<key>ProductBuildVersion</key>',
  '\t<string>27A266a</string>',
  '</dict>',
  '</plist>',
  '',
].join('\n');

/** A temp `<name>.app/Contents/Developer` holding xcodebuild and sourcekitd (each part optional), and version.plist beside it. */
function fakeXcode(name = 'Xcode', parts: { xcodebuild?: boolean; sourcekitd?: boolean; version?: string | null } = {}): string {
  const contents = path.join(tempDir('izzy-ds-ios-xcode-'), `${name}.app`, 'Contents');
  const dev = path.join(contents, 'Developer');
  mkdirSync(dev, { recursive: true });
  if (parts.xcodebuild !== false) {
    mkdirSync(path.join(dev, 'usr/bin'), { recursive: true });
    writeFileSync(path.join(dev, XCODEBUILD), '');
  }
  if (parts.sourcekitd !== false) mkdirSync(path.join(dev, SOURCEKITD), { recursive: true });
  if (parts.version !== null) writeFileSync(path.join(contents, 'version.plist'), plist(parts.version ?? '27.0'));
  return dev;
}

const ok = (stdout: string): ExecResult => ({ code: 0, signal: null, stdout, stderr: '', timedOut: false, overflowed: false });
interface Call { file: string; args: string[]; env: Record<string, string> }
function recording(reply: (file: string, args: string[]) => ExecResult = () => ok('')): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  return { calls, exec: async (file, args, opts) => { calls.push({ file, args, env: opts.env }); return reply(file, args); } };
}
const throwing: Exec = () => { throw new Error('nothing may be spawned'); };
// The test SwiftLint binary is an empty file (test input), so the digest the tests pin is that of no bytes.
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const deps = (over: Partial<IosDeps> = {}): IosDeps => ({
  exec: throwing, env: {}, os: 'darwin', pkgRoot: tempDir('izzy-ds-ios-pkg-'), defaultDeveloperDir: path.join(tempDir('izzy-ds-ios-none-'), 'missing'),
  swiftlintSha256: EMPTY_SHA256, ...over,
});

describe('pins', () => {
  it('pins Xcode 27.0 and derives the CI developer dir from it', () => {
    expect(PINNED_XCODE).toBe('27.0');
    expect(PINNED_DEVELOPER_DIR).toBe('/Applications/Xcode_27.0.app/Contents/Developer');
    expect(DEFAULT_DEVELOPER_DIR).toBe('/Applications/Xcode.app/Contents/Developer');
  });
});

describe('resolveDeveloperDir', () => {
  it('prefers options.developerDir, then env.DEVELOPER_DIR, then deps.defaultDeveloperDir', async () => {
    const [a, b, c] = [fakeXcode('A'), fakeXcode('B'), fakeXcode('C')];
    expect(await resolveDeveloperDir({ developerDir: a }, deps({ env: { DEVELOPER_DIR: b }, defaultDeveloperDir: c }))).toBe(realpathSync(a));
    expect(await resolveDeveloperDir({}, deps({ env: { DEVELOPER_DIR: b }, defaultDeveloperDir: c }))).toBe(realpathSync(b));
    expect(await resolveDeveloperDir({}, deps({ defaultDeveloperDir: c }))).toBe(realpathSync(c));
  });

  // I12: a set DEVELOPER_DIR is the source even when empty; it never falls through to the default.
  it.each([['empty', ''], ['relative', 'Xcode.app/Contents/Developer']])('refuses a set but %s DEVELOPER_DIR', async (_, value) => {
    const err = await resolveDeveloperDir({}, deps({ env: { DEVELOPER_DIR: value }, defaultDeveloperDir: fakeXcode() })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as Error).message).toContain('DEVELOPER_DIR');
    expect((err as Error).message).toContain('platforms.ios.options.developerDir');
  });

  it('refuses a relative options.developerDir', async () => {
    const err = await resolveDeveloperDir({ developerDir: 'Xcode.app/Contents/Developer' }, deps({ env: { DEVELOPER_DIR: fakeXcode() } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as Error).message).toContain('platforms.ios.options.developerDir');
  });

  it('gives the canonical path of a developer dir reached through a link, so version.plist is found beside the real one', async () => {
    const dev = fakeXcode('Linked', { version: '27.1' });
    const link = path.join(tempDir('izzy-ds-ios-link-'), 'Developer');
    symlinkSync(dev, link);
    const resolvedDir = await resolveDeveloperDir({}, deps({ env: { DEVELOPER_DIR: link } }));
    expect(resolvedDir).toBe(realpathSync(dev));
    expect(await xcodeVersion(resolvedDir)).toBe('27.1');
  });

  it('rejects CommandLineTools', async () => {
    const clt = path.join(tempDir('izzy-ds-ios-clt-'), 'CommandLineTools');
    mkdirSync(path.join(clt, 'usr/bin'), { recursive: true });
    const err = await resolveDeveloperDir({}, deps({ env: { DEVELOPER_DIR: clt }, defaultDeveloperDir: fakeXcode() })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('xcode');
    expect((err as Error).message).toContain('DEVELOPER_DIR');
    expect((err as Error).message).toContain('CommandLineTools');
  });

  it('no option, no env, and no Xcode at the default', async () => {
    const err = await resolveDeveloperDir({}, deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('xcode');
    expect((err as Error).message).toContain('DEVELOPER_DIR');
    expect((err as Error).message).toContain('platforms.ios.options.developerDir');
  });

  it('a set but invalid options.developerDir is an error even when env.DEVELOPER_DIR is valid', async () => {
    const bad = path.join(tempDir('izzy-ds-ios-bad-'), 'Nope');
    const err = await resolveDeveloperDir({ developerDir: bad }, deps({ env: { DEVELOPER_DIR: fakeXcode() } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as Error).message).toContain('platforms.ios.options.developerDir');
    expect((err as Error).message).toContain(bad);
  });

  it.each([
    ['sourcekitdInProc.framework', { sourcekitd: false }],
    ['usr/bin/xcodebuild', { xcodebuild: false }],
  ])('rejects a dir lacking %s', async (missing, parts) => {
    const err = await resolveDeveloperDir({}, deps({ env: { DEVELOPER_DIR: fakeXcode('Xcode', parts) } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as Error).message).toContain(missing);
  });
});

describe('toolEnv', () => {
  it('adds DEVELOPER_DIR and drops unset variables', () => {
    expect(toolEnv('/X/Developer', { PATH: '/usr/bin', DEVELOPER_DIR: '/old', EMPTY: undefined }))
      .toEqual({ PATH: '/usr/bin', DEVELOPER_DIR: '/X/Developer' });
  });
});

describe('xcodeVersion', () => {
  it('reads CFBundleShortVersionString from version.plist beside the developer dir', async () => {
    expect(await xcodeVersion(fakeXcode('Xcode', { version: '27.0' }))).toBe('27.0');
    expect(await xcodeVersion(fakeXcode('Xcode', { version: '27.0.1' }))).toBe('27.0.1');
  });

  it('a missing version.plist is an xcode error', async () => {
    const err = await xcodeVersion(fakeXcode('Xcode', { version: null })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('xcode');
  });
});

/** A temp repo holding a SwiftLint binary placeholder at SWIFTLINT_BIN (the fake Exec answers for it). */
function repoWithSwiftLint(): string {
  const root = tempDir('izzy-ds-ios-repo-');
  mkdirSync(path.dirname(path.join(root, SWIFTLINT_BIN)), { recursive: true });
  writeFileSync(path.join(root, SWIFTLINT_BIN), '');
  return root;
}

describe('resolveSwiftLint', () => {
  it('a missing binary names the resolve command', async () => {
    const dev = fakeXcode();
    const err = await resolveSwiftLint(tempDir('izzy-ds-ios-repo-'), dev, deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('swiftlint');
    expect((err as Error).message).toContain('swift package --package-path .izzy-ds/ios/tools resolve');
  });

  it('a present binary gives its path and version, run with DEVELOPER_DIR', async () => {
    const dev = fakeXcode();
    const root = repoWithSwiftLint();
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    expect(await resolveSwiftLint(root, dev, deps({ exec, env: { PATH: '/usr/bin' } }))).toEqual({ path: path.join(realpathSync(root), SWIFTLINT_BIN), version: '0.65.1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args).toEqual(['version']);
    for (const c of calls) expect(c.env.DEVELOPER_DIR).toBe(dev);
  });

  // V08: the executable is the one the kit pinned, by digest, before it is ever run.
  it('pins the digest of the 0.65.1 macOS binary', () => {
    expect(SWIFTLINT_SHA256).toBe('52112ece2dfa99c2442a1367f9a365d43784714cf224c3675bf8bc2f18ebd7c8');
  });

  it('a binary whose digest differs is refused before anything is executed', async () => {
    const root = repoWithSwiftLint();
    writeFileSync(path.join(root, SWIFTLINT_BIN), 'test input: a replaced binary');
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    const err = await resolveSwiftLint(root, fakeXcode(), deps({ exec })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('swiftlint');
    expect((err as Error).message).toContain('is not the SwiftLint 0.65.1 izzy-ds pinned');
    expect(calls).toHaveLength(0);
    // with no override, the pinned digest is the one checked
    const unpinned = await resolveSwiftLint(repoWithSwiftLint(), fakeXcode(), deps({ exec, swiftlintSha256: undefined })).catch((e: unknown) => e);
    expect((unpinned as Error).message).toContain('is not the SwiftLint 0.65.1 izzy-ds pinned');
    expect(calls).toHaveLength(0);
  });

  it('a binary that fails is a swiftlint error', async () => {
    const { exec } = recording(() => ({ code: null, signal: 'SIGTRAP', stdout: '', stderr: 'sourcekitd not found', timedOut: false, overflowed: false }));
    const err = await resolveSwiftLint(repoWithSwiftLint(), fakeXcode(), deps({ exec })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('swiftlint');
    expect((err as Error).message).toContain('SIGTRAP');
  });

  // I10: an ancestor of the artifact that links outside the repository is refused before anything runs.
  it('refuses a binary reached through a folder that links outside the repository, spawning nothing', async () => {
    const root = tempDir('izzy-ds-ios-repo-');
    const outside = tempDir('izzy-ds-ios-outside-');
    const rest = SWIFTLINT_BIN.split('/').slice(3).join('/'); // below .izzy-ds/ios/tools/.build
    mkdirSync(path.join(outside, path.dirname(rest)), { recursive: true });
    writeFileSync(path.join(outside, rest), '');
    mkdirSync(path.join(root, '.izzy-ds/ios/tools'), { recursive: true });
    symlinkSync(outside, path.join(root, '.izzy-ds/ios/tools/.build'));
    const err = await resolveSwiftLint(root, fakeXcode(), deps()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('swiftlint');
    expect((err as Error).message).toContain('outside the repository');
  });
});

const CHECKER = 'native-dist/ios/izzy-ds-swift-check';
function pkgWithChecker(bytes: Uint8Array | null, digestOf: Uint8Array): string {
  const pkg = tempDir('izzy-ds-ios-pkg-');
  mkdirSync(path.join(pkg, 'native-dist/ios'), { recursive: true });
  if (bytes !== null) writeFileSync(path.join(pkg, CHECKER), bytes);
  writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files: { [CHECKER]: sha256(digestOf) } }));
  return pkg;
}

describe('resolveChecker', () => {
  const binary = new TextEncoder().encode('test input: checker bytes\n');
  it('a matching digest gives the path', async () => {
    const pkg = pkgWithChecker(binary, binary);
    expect(await resolveChecker(deps({ pkgRoot: pkg }))).toBe(realpathSync(path.join(pkg, CHECKER)));
  });

  it('one flipped byte is a checker error mentioning the digest', async () => {
    const flipped = binary.slice();
    flipped[0] = flipped[0]! ^ 1;
    const err = await resolveChecker(deps({ pkgRoot: pkgWithChecker(flipped, binary) })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('checker');
    expect((err as Error).message).toContain('digest');
  });

  it('no binary is a checker error naming the missing file', async () => {
    for (const pkg of [pkgWithChecker(null, binary), tempDir('izzy-ds-ios-pkg-')]) {
      const err = await resolveChecker(deps({ pkgRoot: pkg })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosToolError);
      expect((err as IosToolError).tool).toBe('checker');
      expect((err as Error).message).toContain(`${CHECKER} is not in this izzy-ds package`);
    }
  });
});

const RESOLVED = 'Runner/IzzyDSRunner.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';
// test input: a Package.resolved (version 3, as Xcode 27.0 writes it) pinning swift-snapshot-testing 1.19.7
const resolved = JSON.stringify({
  originHash: 'test-input',
  pins: [
    { identity: 'swift-custom-dump', kind: 'remoteSourceControl', location: 'https://github.com/pointfreeco/swift-custom-dump', state: { revision: 'test-input', version: '1.3.3' } },
    { identity: 'swift-snapshot-testing', kind: 'remoteSourceControl', location: 'https://github.com/pointfreeco/swift-snapshot-testing', state: { revision: 'test-input', version: '1.19.7' } },
  ],
  version: 3,
}, null, 2);
function writeResolved(root: string, testKit: string): void {
  const file = path.join(root, testKit, RESOLVED);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, resolved);
}

// Task 11 real run: with DEVELOPER_DIR=/nonexistent, `check` said "swiftlint is not installed; compat.json requires 0.65.1"
// while SwiftLint was there: the versions turned the developer dir's error into a null. What compat compares is the
// pinned tools only, and a tool that can't be read is that tool's refusal with the reason and the fix.
describe('iosCompatVersions', () => {
  const refusalOf = (p: Promise<unknown>) =>
    p.then(
      (v) => { throw new Error(`expected a refusal, got ${JSON.stringify(v)}`); },
      (e: unknown) => {
        expect(e).toBeInstanceOf(ToolRefusals);
        return e as ToolRefusals;
      },
    );

  it('gives the pinned tools, swiftlint and swift-snapshot-testing', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const { exec } = recording(() => ok('0.65.1\n'));
    expect(await iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: fakeXcode() } })))
      .toEqual({ swiftlint: '0.65.1', 'swift-snapshot-testing': '1.19.7' });
  });

  it('a DEVELOPER_DIR that is no Xcode is the xcode refusal naming it; SwiftLint is neither run nor called missing', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    const r = await refusalOf(iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: '/nonexistent' } })));
    expect([...r.refusals.keys()]).toEqual(['xcode']);
    expect(r.refusals.get('xcode')).toMatch(/^DEVELOPER_DIR is \/nonexistent, which is not a full Xcode .*set DEVELOPER_DIR or /);
    expect(r.versions).toEqual({ 'swift-snapshot-testing': '1.19.7' });
    expect(calls).toEqual([]);
  });

  // this refusal becomes a unit of the check itself, past no stage's cleaning
  it('a SwiftLint that cannot say its version is a refusal without the home folder and the checkout in it (test input)', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const { exec } = recording(() => ({ ...ok(''), code: 1, stderr: `error: no ${root}/x in /Users/test-input/y\n` }));
    const r = await refusalOf(iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: fakeXcode(), HOME: '/Users/test-input' } })));
    expect(r.refusals.get('swiftlint')).toContain('error: no x in ~/y');
  });

  it('a SwiftLint that is not resolved is the swiftlint refusal saying how to resolve it', async () => {
    const root = tempDir('izzy-ds-ios-repo-');
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const r = await refusalOf(iosCompatVersions(root, deps({ env: { DEVELOPER_DIR: fakeXcode() } })));
    expect([...r.refusals.keys()]).toEqual(['swiftlint']);
    expect(r.refusals.get('swiftlint')).toContain('SwiftLint is not resolved');
    expect(r.refusals.get('swiftlint')).toContain('resolve');
    expect(r.versions).toEqual({ 'swift-snapshot-testing': '1.19.7' });
  });

  it('reads the pin from the given testKit', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, 'kit');
    const { exec } = recording(() => ok('0.65.1\n'));
    expect((await iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: fakeXcode() } }), 'kit'))['swift-snapshot-testing']).toBe('1.19.7');
  });

  // Ruling after the report: compat honours platforms.ios.options.developerDir, the fix SET_ONE advises, but toolVersions
  // runs at edit too, where nothing is started with a developer dir the repository names: SwiftLint's `version` runs with
  // DEVELOPER_DIR left out of its environment (it reads no sourcekitd; verified on 0.65.1 with the Command Line Tools
  // selected).
  it('with a configured developerDir, valid, no DEVELOPER_DIR and no default Xcode: the versions, no refusal', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const { exec } = recording(() => ok('0.65.1\n'));
    expect(await iosCompatVersions(root, deps({ exec, env: {} }), undefined, { developerDir: fakeXcode('Configured') }))
      .toEqual({ swiftlint: '0.65.1', 'swift-snapshot-testing': '1.19.7' });
  });

  it('a configured developerDir that is no full Xcode is the xcode refusal naming the option', async () => {
    const r = await refusalOf(iosCompatVersions(repoWithSwiftLint(), deps({ env: {} }), undefined, { developerDir: '/nonexistent' }));
    expect(r.refusals.get('xcode')).toMatch(/^platforms\.ios\.options\.developerDir is \/nonexistent, which is not a full Xcode/);
  });

  it("never starts SwiftLint with the configured dir in DEVELOPER_DIR, nor with the environment's", async () => {
    const root = repoWithSwiftLint();
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    await iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: fakeXcode('Env', { version: '26.4' }), PATH: '/usr/bin' } }), undefined, { developerDir: fakeXcode('Configured', { version: '27.1' }) });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.env.DEVELOPER_DIR).toBeUndefined();
    expect(calls[0]!.env.PATH).toBe('/usr/bin');
  });

  it('starts SwiftLint with DEVELOPER_DIR from the environment when no option names one', async () => {
    const root = repoWithSwiftLint();
    const env = fakeXcode('Env');
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    await iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: env } }));
    expect(calls.map((c) => c.env.DEVELOPER_DIR)).toEqual([realpathSync(env)]);
  });

  // review codex-1 R03: at edit, the source stage's policy (tierDeveloperDir), so the developer gets one error and its
  // advice works: DEVELOPER_DIR when it is set; else, with the option set, the edit refusal and nothing started
  it('at edit, a stale configured dir with a good DEVELOPER_DIR: the versions, with DEVELOPER_DIR', async () => {
    const root = repoWithSwiftLint();
    writeResolved(root, '.izzy-ds/ios/IzzyDSTestKit');
    const env = fakeXcode('Env');
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    expect(await iosCompatVersions(root, deps({ exec, env: { DEVELOPER_DIR: env } }), undefined, { developerDir: '/nonexistent' }, { tier: 'edit' }))
      .toEqual({ swiftlint: '0.65.1', 'swift-snapshot-testing': '1.19.7' });
    expect(calls.map((c) => c.env.DEVELOPER_DIR)).toEqual([realpathSync(env)]);
  });

  it('at edit, a configured dir and no DEVELOPER_DIR: the edit refusal, and nothing started', async () => {
    const dir = fakeXcode('Configured');
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    const r = await refusalOf(iosCompatVersions(repoWithSwiftLint(), deps({ exec, env: {} }), undefined, { developerDir: dir }, { tier: 'edit' }));
    expect([...r.refusals.keys()]).toEqual(['xcode']);
    expect(r.refusals.get('xcode')).toBe(editDeveloperDirRefused(dir).message);
    expect(calls).toEqual([]);
  });

  it('at pr, the option comes first, as it is', async () => {
    const r = await refusalOf(iosCompatVersions(repoWithSwiftLint(), deps({ env: { DEVELOPER_DIR: fakeXcode('Env') } }), undefined, { developerDir: '/nonexistent' }, { tier: 'pr' }));
    expect(r.refusals.get('xcode')).toMatch(/^platforms\.ios\.options\.developerDir is \/nonexistent, which is not a full Xcode/);
  });

  // review codex-1 R15: the snapshot runner's pin is compared only when the rendered stage runs (or no stage is named)
  it('asks for the snapshot-testing pin only when the rendered stage is selected or the stages are not named', async () => {
    const root = repoWithSwiftLint(); // test input: no test kit, so a compared pin would be missing
    const { exec } = recording(() => ok('0.65.1\n'));
    const d = deps({ exec, env: { DEVELOPER_DIR: fakeXcode() } });
    expect(await iosCompatVersions(root, d, undefined, {}, { stages: ['source'] })).toEqual({ swiftlint: '0.65.1' });
    expect(await iosCompatVersions(root, d, undefined, {}, { stages: ['source', 'rendered'] })).toEqual({ swiftlint: '0.65.1', 'swift-snapshot-testing': null });
    expect(await iosCompatVersions(root, d)).toEqual({ swiftlint: '0.65.1', 'swift-snapshot-testing': null });
    const off = deps({ exec, os: 'linux' });
    expect(await iosCompatVersions(root, off, undefined, {}, { stages: ['source'] })).toEqual({ swiftlint: null });
  });

  it('every key is null off macOS, and nothing is spawned', async () => {
    const { exec, calls } = recording(() => ok('0.65.1\n'));
    expect(await iosCompatVersions(repoWithSwiftLint(), deps({ exec, os: 'linux', env: { DEVELOPER_DIR: '/nonexistent' } })))
      .toEqual({ swiftlint: null, 'swift-snapshot-testing': null });
    expect(calls).toEqual([]);
  });
});

describe('execFileExec', () => {
  const opts = { cwd: process.cwd(), env: { PATH: process.env.PATH ?? '' }, timeoutMs: 10_000 };
  it('passes an argument with spaces and non-ASCII as one argument', async () => {
    const r = await execFileExec(process.execPath, ['-e', 'process.stdout.write(process.argv[1])', 'a b é'], opts);
    expect(r).toMatchObject({ code: 0, signal: null, stdout: 'a b é', timedOut: false, overflowed: false });
  });

  it('writes input to stdin and closes it', async () => {
    const r = await execFileExec(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { ...opts, input: 'a b é' });
    expect(r.stdout).toBe('a b é');
    expect(r.code).toBe(0);
  });

  it('closes stdin at once when there is no input', async () => {
    const r = await execFileExec(process.execPath, ['-e', 'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("eof"))'], opts);
    expect(r.stdout).toBe('eof');
  });

  it('reports the exit code and stderr', async () => {
    const r = await execFileExec(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(3)'], opts);
    expect(r).toMatchObject({ code: 3, signal: null, stderr: 'bad', timedOut: false });
  });

  it('times out a child that sleeps', async () => {
    const started = Date.now();
    const r = await execFileExec(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { ...opts, timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.code).not.toBe(0); // null on POSIX (a signal); Windows' taskkill can leave a number
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it('stops a child whose output passes the cap', async () => {
    const r = await execFileExec(process.execPath, ['-e', 'const s = "x".repeat(1 << 16); const w = () => process.stdout.write(s, w); w()'], { ...opts, maxOutputBytes: 1 << 20 });
    expect(r.overflowed).toBe(true);
    expect(r.code).not.toBe(0); // null on POSIX (a signal); Windows' taskkill can leave a number
    expect(r.stdout.length).toBeLessThanOrEqual(1 << 20);
  });

  // Real processes, as the Android runner's test has them (A14): a node child that starts a grandchild holding the
  // inherited output open, then hangs. The grandchild writes its pid to a file; the child prints its own. A child that
  // ends on SIGTERM takes its group with it through the process guard's exit hook; one that ignores SIGTERM is ended
  // only by the runner's own group kill.
  it.each([['ends on SIGTERM', ''], ['ignores SIGTERM', 'process.on("SIGTERM", () => {});']])('on a timeout, ends the child and everything it started, in a tree that %s', async (_, onTerm) => {
    const pidFile = path.join(tempDir('izzy-ds-ios-tree-'), 'grandchild.pid');
    const grandchild = `${onTerm} require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 30000);`;
    const child = `${onTerm} require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(grandchild)}, ${JSON.stringify(pidFile)}], { stdio: ["ignore", "inherit", "inherit"] }); process.stdout.write(String(process.pid) + "\\n"); setInterval(() => {}, 1000);`;
    const alive = (pid: number): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'EPERM';
      }
    };
    const gone = async (pid: number, withinMs: number): Promise<boolean> => {
      const until = Date.now() + withinMs;
      while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      return !alive(pid);
    };
    const r = await execFileExec(process.execPath, ['-e', child], { ...opts, timeoutMs: 3_000 });
    const pids = [Number(r.stdout.trim()), Number(readFileSync(pidFile, 'utf8'))];
    try {
      expect(r.timedOut).toBe(true);
      for (const pid of pids) {
        expect(pid).toBeGreaterThan(0);
        expect(await gone(pid, 3_000), `process ${pid} is still alive`).toBe(true);
      }
    } finally {
      for (const pid of pids) if (pid > 0 && alive(pid)) process.kill(pid, 'SIGKILL'); // the test's own processes
    }
  }, limit(30_000));

  // I18: a helper in another process group keeps the pipes open after the leader exits; the run still settles.
  it('settles after the kill grace period when a helper keeps the pipes open', async () => {
    const helper = 'const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: ["ignore", "inherit", "inherit"] }); process.stdout.write(String(c.pid) + "\\n"); c.unref();';
    const started = Date.now();
    const r = await execFileExec(process.execPath, ['-e', helper], { ...opts, timeoutMs: 300 });
    const pid = Number(r.stdout.trim());
    try {
      expect(r.timedOut).toBe(true);
      expect(pid).toBeGreaterThan(0);
      expect(Date.now() - started).toBeLessThan(KILL_GRACE_MS + 3_000);
    } finally {
      try { process.kill(pid); } catch { /* already gone */ }
    }
  }, limit(20_000));

  // I19: the caller's env object is untouched, and the child gets exactly it (no NODE_V8_COVERAGE added by Node).
  it('passes exactly the given environment and never mutates it', async () => {
    const before = process.env.NODE_V8_COVERAGE;
    process.env.NODE_V8_COVERAGE = path.join(tempDir('izzy-ds-ios-cov-'), 'cov');
    try {
      const env = { PATH: process.env.PATH ?? '', IZZY_DS_TEST_INPUT: 'a' };
      const r = await execFileExec(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(process.env))'], { ...opts, env });
      expect(env).toEqual({ PATH: process.env.PATH ?? '', IZZY_DS_TEST_INPUT: 'a' });
      const child = JSON.parse(r.stdout) as Record<string, string>;
      expect(child.NODE_V8_COVERAGE).toBeUndefined();
      expect(child.IZZY_DS_TEST_INPUT).toBe('a');
    } finally {
      if (before === undefined) delete process.env.NODE_V8_COVERAGE; else process.env.NODE_V8_COVERAGE = before;
    }
  });

  it('a missing binary resolves with an error, not a throw', async () => {
    const r = await execFileExec(path.join(tempDir('izzy-ds-ios-none-'), 'nope'), [], opts);
    expect(r.code).toBeNull();
    expect(r.stderr).toMatch(/ENOENT/);
  });
});
