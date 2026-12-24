// Finding the tools the iOS adapter runs (Plan 5 Task 1): Xcode's developer dir, SwiftLint, and the Swift checker.
// Nothing here spawns anything to find a tool: the developer dir comes from the option, then DEVELOPER_DIR, then the
// fixed default, each checked by file existence; Xcode's version is read from its version.plist. The edit tier spawns
// only SwiftLint and the checker, never xcode-select, xcodebuild or xcrun.
import { lstat, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { ToolRefusals } from '../../check/tool-refusals.js';
import { NativeIntegrityError, verifiedNativePath } from '../../core/native.js';
import { UnsafePathError, readBytesStableAt, readTextSafe, resolveInside, sha256 } from '../../core/safe-fs.js';
import type { IosDeps } from './deps.js';
import type { Stage, Tier } from '../../core/types.js';
import type { IosOptions } from './options.js';
import { clean, failureText, ownOf } from './tool-output.js';

export class IosToolError extends Error {
  override name = 'IosToolError';
  readonly tool: string; // 'xcode' | 'swiftlint' | 'checker' | …
  constructor(tool: string, message: string) {
    super(message);
    this.tool = tool;
  }
}

/** The Xcode the snapshots are recorded with and compared on (spec §7.3, verified 2026-10-26 on Xcode 27.0). */
export const PINNED_XCODE = '27.0';
/** The pinned Xcode's developer dir on the CI image. */
export const PINNED_DEVELOPER_DIR = `/Applications/Xcode_${PINNED_XCODE}.app/Contents/Developer`;
export const DEFAULT_DEVELOPER_DIR = '/Applications/Xcode.app/Contents/Developer';

// The two files that tell a full Xcode from the Command Line Tools (both verified on Xcode 27.0): SwiftLint needs
// sourcekitd, and the builds need xcodebuild.
const XCODE_PARTS = ['usr/bin/xcodebuild', 'Toolchains/XcodeDefault.xctoolchain/usr/lib/sourcekitdInProc.framework'];
const OPTION = 'platforms.ios.options.developerDir';
const SET_ONE = `set DEVELOPER_DIR or ${OPTION} to a full Xcode's Contents/Developer folder`;

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * The developer dir: `o.developerDir`, else `DEVELOPER_DIR`, else `deps.defaultDeveloperDir`. The first one that is set
 * (an empty `DEVELOPER_DIR` counts as set) must be an absolute path holding a full Xcode, or this throws: a set but
 * invalid value never falls through to the next source. The result is canonical (links resolved), so validation,
 * version.plist and every spawn use the one installation.
 */
export async function resolveDeveloperDir(o: Pick<IosOptions, 'developerDir'>, deps: IosDeps): Promise<string> {
  const env = deps.env.DEVELOPER_DIR;
  const [source, dir] = o.developerDir !== undefined
    ? [OPTION, o.developerDir]
    : env !== undefined
      ? ['DEVELOPER_DIR', env]
      : ['the default', deps.defaultDeveloperDir];
  if (!path.isAbsolute(dir)) throw new IosToolError('xcode', `${source} is ${dir === '' ? 'empty' : `${dir}, not an absolute path`}: ${SET_ONE}`);
  if (source === 'the default' && !(await exists(dir))) throw new IosToolError('xcode', `no Xcode at ${dir}: ${SET_ONE}`);
  const real = await realpath(dir).catch(() => null);
  for (const part of XCODE_PARTS) {
    if (real === null || !(await exists(path.join(real, part)))) {
      throw new IosToolError('xcode', `${source} is ${dir}, which is not a full Xcode (no ${part}; the Command Line Tools can't lint or build iOS): ${SET_ONE}`);
    }
  }
  return real!;
}

/**
 * At `edit` the developer dir comes only from the environment or the default (Task 11 trust ruling): SwiftLint loads
 * sourcekitd from it, and what that loads from a developer dir the repository names can't be listed completely for the
 * trust record (trust.ts). The tiers the developer starts use the option as it is.
 */
export function editDeveloperDirRefused(dir: string): IosToolError {
  return new IosToolError(
    'xcode',
    `${OPTION} names ${dir}, which the edit tier doesn't use: SwiftLint loads Xcode's sourcekitd from it, and izzy-ds can't list everything that loads for this repository's trust record, so nothing was run; ` +
      `set DEVELOPER_DIR in the environment to that Xcode's Contents/Developer folder instead (check at the pr and nightly tiers uses the option as it is)`,
  );
}

/**
 * The developer dir a check at `tier` uses: the one policy of compat and the source stage (review codex-1 R03). At `edit`:
 * DEVELOPER_DIR when it is set; else, with the option set, the edit refusal (editDeveloperDirRefused), found by reading
 * the config alone; else the default. At the other tiers, and with no tier: resolveDeveloperDir's order.
 */
export async function tierDeveloperDir(o: Pick<IosOptions, 'developerDir'>, deps: IosDeps, tier: Tier | undefined): Promise<string> {
  if (tier !== 'edit') return resolveDeveloperDir(o, deps);
  if (o.developerDir !== undefined && deps.env.DEVELOPER_DIR === undefined) throw editDeveloperDirRefused(o.developerDir);
  return resolveDeveloperDir({}, deps);
}

/** The environment a tool runs with: `env` without unset variables, and DEVELOPER_DIR. */
export function toolEnv(developerDir: string, env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  out.DEVELOPER_DIR = developerDir;
  return out;
}

/** Xcode's version: CFBundleShortVersionString of `<developerDir>/../version.plist` (XML). */
export async function xcodeVersion(developerDir: string): Promise<string> {
  let text: string;
  try {
    text = await readTextSafe(path.dirname(developerDir), 'version.plist');
  } catch {
    throw new IosToolError('xcode', `can't read Xcode's version from ${path.join(path.dirname(developerDir), 'version.plist')}`);
  }
  const m = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(text);
  if (m === null) throw new IosToolError('xcode', `no CFBundleShortVersionString in ${path.join(path.dirname(developerDir), 'version.plist')}`);
  return m[1]!.trim();
}

/** The SwiftLint binary the kit-owned tools package resolves (SwiftLintPlugins 0.65.1; universal, verified). */
export const SWIFTLINT_BIN = '.izzy-ds/ios/tools/.build/artifacts/swiftlintplugins/SwiftLintBinary/SwiftLintBinary.artifactbundle/macos/swiftlint';
const TOOLS_PACKAGE = '.izzy-ds/ios/tools';
const VERSION_TIMEOUT_MS = 30_000;
// The sha256 of SwiftLint 0.65.1's macOS executable (universal x86_64 + arm64, 37 396 744 bytes), taken on 2026-12-08
// from the real artifact: `swift package resolve` of the tools package (SwiftLintPlugins exact 0.65.1) downloaded
// realm/SwiftLint's SwiftLintBinary.artifactbundle.zip, whose sha256 c3a1d77647ca18c1b7e9be7dbc6cd4490d26422f28814b76370244ff61970869
// equals the checksum SwiftLintPlugins' Package.swift declares; the zip unpacked by hand and the resolved
// SWIFTLINT_BIN both hash to this value (evidence/codex-1/V08-digest.txt in the ios-source ledger). Hashing it costs
// about 15 ms. A new SwiftLint pin changes both.
export const SWIFTLINT_SHA256 = '52112ece2dfa99c2442a1367f9a365d43784714cf224c3675bf8bc2f18ebd7c8';
const MAX_SWIFTLINT_BYTES = 256 * 1024 * 1024;

/**
 * The resolved path of SWIFTLINT_BIN, once the file there (repo-contained, read once without following a link,
 * unchanged while it was read) has the pinned digest; else IosToolError('swiftlint', …). Called before every run of the
 * executable, and that run spawns exactly the path returned (review codex-2, W07). What remains open: the file at that
 * path replaced between this hash and the process start (Node can't exec a descriptor), in a build folder the
 * developer owns.
 */
export async function verifySwiftLint(root: string, deps: Pick<IosDeps, 'swiftlintSha256'>): Promise<string> {
  const expected = deps.swiftlintSha256 ?? SWIFTLINT_SHA256;
  let read: { bytes: Uint8Array; tooLarge: boolean; path: string };
  try {
    read = await readBytesStableAt(root, SWIFTLINT_BIN, MAX_SWIFTLINT_BYTES);
  } catch (err) {
    throw new IosToolError('swiftlint', `${SWIFTLINT_BIN} could not be read to verify it (${(err as Error).message}): run swift package --package-path ${TOOLS_PACKAGE} resolve`);
  }
  if (read.tooLarge || sha256(read.bytes) !== `sha256:${expected}`) {
    throw new IosToolError('swiftlint', `${SWIFTLINT_BIN} is not the SwiftLint 0.65.1 izzy-ds pinned (its sha256 differs), so it is not run: delete ${TOOLS_PACKAGE}/.build and run swift package --package-path ${TOOLS_PACKAGE} resolve`);
  }
  return read.path;
}

function outcome(r: { code: number | null; signal: string | null; timedOut: boolean; overflowed: boolean }): string {
  if (r.timedOut) return 'timed out';
  if (r.overflowed) return 'printed more than it may';
  return r.signal !== null ? `was ended by ${r.signal}` : `exited ${r.code}`;
}

/**
 * The pinned SwiftLint and its version. `version` runs with `developerDir` in DEVELOPER_DIR, or, with `withDeveloperDir`
 * false, with DEVELOPER_DIR left out of its environment (a developer dir the repository names is never handed to a tool
 * that may run at `edit`; `version` loads no sourcekitd).
 */
export async function resolveSwiftLint(root: string, developerDir: string, deps: IosDeps, withDeveloperDir = true): Promise<{ path: string; version: string }> {
  let bin: string;
  try {
    bin = await resolveInside(root, SWIFTLINT_BIN); // every folder on the way resolved: none may lead outside
  } catch (err) {
    if (err instanceof UnsafePathError) throw new IosToolError('swiftlint', `${SWIFTLINT_BIN} resolves outside the repository: run swift package --package-path ${TOOLS_PACKAGE} resolve`);
    throw err;
  }
  let isFile = false;
  try {
    isFile = (await lstat(bin)).isFile();
  } catch {
    // missing
  }
  if (!isFile) {
    throw new IosToolError('swiftlint', `SwiftLint is not resolved (${SWIFTLINT_BIN}): run swift package --package-path ${TOOLS_PACKAGE} resolve`);
  }
  const hashed = await verifySwiftLint(root, deps);
  const env = toolEnv(developerDir, deps.env);
  if (!withDeveloperDir) delete env.DEVELOPER_DIR;
  const r = await deps.exec(hashed, ['version'], { cwd: root, env, timeoutMs: VERSION_TIMEOUT_MS });
  const version = r.stdout.trim();
  if (r.code !== 0 || r.timedOut || version === '') {
    // cleaned here: from a tier's tool versions this refusal becomes a unit of the check itself, past no stage's cleaning
    const said = clean(r.stderr, ownOf([await realpath(root).catch(() => root), root], env)).trim();
    throw new IosToolError('swiftlint', `${SWIFTLINT_BIN} version ${outcome(r)}${said === '' ? '' : `: ${said.split('\n').at(-1)}`}`);
  }
  return { path: hashed, version };
}

export const CHECKER_BIN = 'native-dist/ios/izzy-ds-swift-check';

/** The Swift checker, only after its SHA-256 matches native-dist/manifest.json (Plan 0 verifiedNativePath). */
export async function resolveChecker(deps: IosDeps): Promise<string> {
  try {
    await lstat(path.join(deps.pkgRoot, CHECKER_BIN));
  } catch {
    throw new IosToolError('checker', `${CHECKER_BIN} is not in this izzy-ds package`);
  }
  try {
    return await verifiedNativePath(CHECKER_BIN, deps.pkgRoot);
  } catch (err) {
    if (err instanceof NativeIntegrityError) throw new IosToolError('checker', `the Swift checker failed its integrity check: ${err.message}`);
    throw err;
  }
}

const RUNNER_RESOLVED = 'Runner/IzzyDSRunner.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';

async function snapshotPin(root: string, testKit: string): Promise<string | null> {
  try {
    const doc = JSON.parse(await readTextSafe(root, path.posix.join(testKit, RUNNER_RESOLVED))) as { pins?: { identity?: unknown; state?: { version?: unknown } }[] };
    const pin = doc.pins?.find((p) => p.identity === 'swift-snapshot-testing');
    return typeof pin?.state?.version === 'string' ? pin.state.version : null;
  } catch {
    return null;
  }
}

/**
 * What Plan 2's compat step compares (the adapter's `toolVersions`): only the tools compat.json pins, SwiftLint and the
 * runner's swift-snapshot-testing. Xcode isn't one (its snapshot pin is PINNED_XCODE), but a developer dir that isn't a
 * full Xcode is the `xcode` refusal, and a SwiftLint that can't be read the `swiftlint` refusal (ToolRefusals): each
 * message says what is wrong and how to fix it, where a null would read as "not installed". A refused tool is left out
 * of the versions, so it isn't also reported missing. Off macOS every key is null and nothing is spawned. The snapshot
 * runner's pin only when `run.stages` names the rendered stage, or names none (review codex-1 R15); `run.tier`: see
 * tierDeveloperDir.
 */
export async function iosCompatVersions(
  root: string,
  deps: IosDeps,
  testKit = '.izzy-ds/ios/IzzyDSTestKit',
  o: Pick<IosOptions, 'developerDir'> = {},
  run: { tier?: Tier; stages?: readonly Stage[] } = {},
): Promise<Partial<Record<'swiftlint' | 'swift-snapshot-testing', string | null>>> {
  const { tier } = run;
  const rendered = run.stages === undefined || run.stages.includes('rendered');
  if (deps.os !== 'darwin') return { swiftlint: null, ...(rendered ? { 'swift-snapshot-testing': null } : {}) };
  const pins: Record<string, string | null> = rendered ? { 'swift-snapshot-testing': await snapshotPin(root, testKit) } : {};
  const refusals = new Map<string, string>();
  // a refusal becomes a unit of the check itself, past no stage's cleaning, and it quotes paths and the environment
  const own = ownOf([await realpath(root).catch(() => root), root], deps.env);
  const refused = (err: unknown): null => {
    if (!(err instanceof IosToolError)) throw err;
    refusals.set(err.tool, failureText(err.message, own));
    return null;
  };
  const developerDir = await tierDeveloperDir(o, deps, tier).catch(refused);
  // a configured dir is resolved (reads only) but never put in SwiftLint's environment: with no tier this may be edit
  const configured = tier !== 'edit' && o.developerDir !== undefined;
  const swiftlint = developerDir === null ? null : await resolveSwiftLint(root, developerDir, deps, !configured).then((s) => s.version, refused);
  // a refusal is Xcode's or SwiftLint's, and either way SwiftLint's version is unknown
  if (refusals.size > 0) throw new ToolRefusals(pins, refusals);
  return { swiftlint, ...pins };
}
