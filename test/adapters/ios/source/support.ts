// Test support for the iOS source stage: a fake Xcode, a fake izzy-ds package holding a checker and its rules with a
// matching manifest, a repo with a resolved SwiftLint, and a scripted Exec that records every spawn. All test input.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AdapterContext } from '../../../../src/core/adapter.js';
import type { Config } from '../../../../src/core/config.js';
import { sha256 } from '../../../../src/core/safe-fs.js';
import type { CheckScope } from '../../../../src/core/seams.js';
import type { Tier } from '../../../../src/core/types.js';
import type { IosDeps } from '../../../../src/adapters/ios/deps.js';
import type { Exec, ExecOptions, ExecResult } from '../../../../src/adapters/ios/exec.js';
import { iosOptionsSchema, type IosOptions } from '../../../../src/adapters/ios/options.js';
import { SWIFTLINT_BIN } from '../../../../src/adapters/ios/toolchain.js';
import { tempDir } from '../../../helpers/temp.js';
import { makeRepo } from '../../../support/repo.js';

export const CHECKER = 'native-dist/ios/izzy-ds-swift-check';
export const RULES = 'native-dist/ios/rules.json';

/** A folder shaped like a full Xcode's Contents/Developer (the two files resolveDeveloperDir looks for). */
export function fakeXcode(): string {
  const dev = path.join(tempDir('izzy-ds-ios-xcode-'), 'Xcode.app/Contents/Developer');
  mkdirSync(path.join(dev, 'usr/bin'), { recursive: true });
  writeFileSync(path.join(dev, 'usr/bin/xcodebuild'), 'test input');
  mkdirSync(path.join(dev, 'Toolchains/XcodeDefault.xctoolchain/usr/lib/sourcekitdInProc.framework'), { recursive: true });
  return dev;
}

/** An izzy-ds package with a checker and rules.json whose digests match native-dist/manifest.json. */
export function fakePkg(): string {
  const pkg = tempDir('izzy-ds-ios-pkg-');
  mkdirSync(path.join(pkg, 'native-dist/ios'), { recursive: true });
  const checker = new TextEncoder().encode('test input: not a real checker');
  const rules = new TextEncoder().encode('{"version":1}');
  writeFileSync(path.join(pkg, CHECKER), checker);
  writeFileSync(path.join(pkg, RULES), rules);
  writeFileSync(path.join(pkg, 'native-dist/manifest.json'), JSON.stringify({ version: 1, files: { [CHECKER]: sha256(checker), [RULES]: sha256(rules) } }));
  return pkg;
}

/** A repo holding `files` and a (fake) resolved SwiftLint at SWIFTLINT_BIN. */
export const FAKE_SWIFTLINT = 'test input: not a real swiftlint';
export function repo(files: Record<string, string>): Promise<string> {
  return makeRepo({ [SWIFTLINT_BIN]: FAKE_SWIFTLINT, ...files });
}

export const OPTIONS: IosOptions = iosOptionsSchema.parse({
  project: 'ios/App.xcodeproj', scheme: 'App', appTarget: 'App', bundleId: 'agency.izzy.test',
  catalogBuilds: [{ scheme: 'App', destination: 'generic/platform=iOS Simulator' }], snapshots: 'ios/Snapshots',
});

export interface Token { name: string; type: string; ios: string }
export const TOKENS: Token[] = [
  { name: 'color.text.default', type: 'color', ios: 'Color.ds.textDefault' },
  { name: 'motion.easing.standard', type: 'cubicBezier', ios: 'DS.Motion.easingStandard' },
];

export function ctx(root: string, over: {
  tier?: Tier; scope?: CheckScope; source?: string[]; generated?: string[]; translations?: string[]; options?: Partial<IosOptions>;
  tokens?: Token[]; registryIos?: string[]; locales?: string[];
} = {}): AdapterContext<IosOptions> {
  const options = { ...OPTIONS, ...over.options };
  const config = {
    version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: over.locales ?? ['en', 'fr'], a11yLevel: 'AA', packageDir: '.',
    platforms: {
      ios: {
        level: 'strict', gaps: [], source: over.source ?? ['ios/**/*.swift'], generated: over.generated ?? [], components: [], galleries: [],
        translations: over.translations ?? [], options,
      },
    },
  } as unknown as Config;
  const tokens = (over.tokens ?? TOKENS).map((t) => ({
    name: t.name, type: t.type, tier: 'semantic', aliases: [], names: { web: `--izzy-${t.name.replaceAll('.', '-')}`, ios: t.ios, android: t.name },
  }));
  return {
    root, config, options, specs: [], tier: over.tier ?? 'edit', scope: over.scope ?? { all: true },
    registry: { tokens, generated: { web: [], ios: over.registryIos ?? [], android: [] } } as never,
  };
}

export interface Call { file: string; args: string[]; opts: ExecOptions }
export type Script = (call: Call) => Partial<ExecResult> | Promise<Partial<ExecResult>>;

const ok = (r: Partial<ExecResult>): ExecResult => ({ code: 0, signal: null, stdout: '', stderr: '', timedOut: false, overflowed: false, ...r });

export const isSwiftLint = (c: Call) => c.file.endsWith('/macos/swiftlint');
export const isChecker = (c: Call) => c.file.endsWith('/izzy-ds-swift-check');
export const lintFiles = (c: Call) => c.args.slice(c.args.indexOf('--') + 1);

/** The checker's answer for a request: no findings, empty usage, no gallery, unless `answer` says otherwise. */
export function checkerAnswer(answer: (req: { files: string[]; contextFiles: string[]; registry: string[] }) => object = () => ({})): Script {
  return (c) => {
    const req = JSON.parse(c.opts.input!) as { files: string[]; contextFiles: string[]; registry: string[] };
    const usage = Object.fromEntries(req.files.map((f) => [f, []]));
    return { stdout: JSON.stringify({ version: 1, findings: [], usage, gallery: [], ...answer(req) }) };
  };
}

/** A fake Exec: SwiftLint's `version` says 0.65.1, `lint` and the checker follow their scripts. */
export function tools(script: { lint?: Script; checker?: Script; version?: Script } = {}): { exec: Exec; calls: Call[] } {
  const calls: Call[] = [];
  const exec: Exec = async (file, args, opts) => {
    const call = { file, args, opts };
    calls.push(call);
    if (isSwiftLint(call) && args[0] === 'version') return ok(await (script.version ?? (() => ({ stdout: '0.65.1\n' })))(call));
    if (isSwiftLint(call)) return ok(await (script.lint ?? (() => ({ stdout: '[\n\n]\n' })))(call));
    if (isChecker(call)) return ok(await (script.checker ?? checkerAnswer())(call));
    throw new Error(`unexpected spawn: ${file} ${args.join(' ')}`);
  };
  return { exec, calls };
}

export function deps(exec: Exec, over: Partial<IosDeps> = {}): IosDeps {
  return { exec, env: { DEVELOPER_DIR: fakeXcode(), PATH: '/usr/bin' }, os: 'darwin', pkgRoot: fakePkg(), defaultDeveloperDir: '/nonexistent', swiftlintSha256: sha256(FAKE_SWIFTLINT).slice('sha256:'.length), ...over };
}

/** A SwiftLint 0.65.1 JSON violation, in the shape a real run printed (evidence/sl-findings.stdout). */
export function violation(root: string, file: string, line: number, ruleId: string, reason = 'test input reason'): object {
  return { character: 1, file: path.join(root, file), line, reason, rule_id: ruleId, severity: 'Error', type: ruleId };
}
