// The real build of the iOS native payload (Plan 5 Task 4): needs Swift and lipo, so it runs only on request, on a Mac:
//   IZZY_DS_IOS_E2E=1 npx vitest run test/scripts/build-native-ios.e2e.test.ts
// It builds in a disposable git checkout (this working tree's tracked files, in a temp folder), so it never touches
// this repository's native-dist/ or build folders. An interrupted run can leave that folder behind: its path is printed
// first. Each run is a cold build: several minutes. The last case, on a stand-in, builds nothing and runs on any Mac.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultIosDeps } from '../../src/adapters/ios/deps.js';
import { execFileExec } from '../../src/adapters/ios/exec.js';
import { CHECKER_BIN, resolveChecker } from '../../src/adapters/ios/toolchain.js';
import { canRun, onMac, skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';

const SOURCE = path.resolve(import.meta.dirname, '../..');
const KIT = 'native/ios/IzzyDSTestKit';
const CHECKER_PACKAGE = 'native/ios/IzzyDSSwiftCheck';
// Past these a SwiftPM command counts as stalled. The first is for the hosted runner, whose machines differ: on
// 2026-12-23 one architecture's cold build took 304 s on one and 514 s on another, so both take up to 1028 s, and half
// as much again is 1542 s. (A whole run of this file on a shared Mac took 469 s.)
const BUILD_DEADLINE_MS = 1_560_000;
const DESCRIBE_DEADLINE_MS = 120_000;
// What a vitest limit adds to the deadlines under it, so the deadline fires first and the runner has time to end the run.
const MARGIN_MS = 60_000;
const SWEEP_MS = 10_000;
const ON_REQUEST = canRun(process.platform === 'darwin' && process.env.IZZY_DS_IOS_E2E === '1', 'IZZY_DS_IOS_E2E is not 1');
// A binary's first start is slow: macOS checks 38 MB, and Rosetta translates the whole Intel half before it runs. On
// GitHub's Mac that start took 3.4, 4.4 and 5.1 s (2026-12-23), so vitest's 5 s can't hold it.
const FIRST_START_MS = 120_000;

// Untracked test inputs in the kit folder: none of them may ship.
const STRAYS = [`${KIT}/Sources/IzzyDSGallery/test-input-untracked.swift`, `${KIT}/test-input-untracked/.DS_Store`, `${KIT}/xcuserdata/test-input.txt`];

// a git hook's variables would point git, and the script, at another repository
const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => !e[0].startsWith('GIT_') && e[1] !== undefined));
const sh = (cwd: string, file: string, args: string[]) => execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const trackedUnder = (cwd: string, ...paths: string[]) => sh(cwd, 'git', ['ls-files', '-z', '--', ...paths]).split('\0').filter((f) => f !== '');

/** The processes whose command line holds `folder`. */
function naming(folder: string): { pid: number; command: string }[] {
  const table = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return table.split('\n').flatMap((line) => {
    const [, pid, command] = /^\s*(\d+) (.*)$/.exec(line) ?? [];
    return command?.includes(folder) && Number(pid) !== process.pid ? [{ pid: Number(pid), command }] : [];
  });
}

/**
 * SIGKILL to every process whose command line holds `folder`, until none is left or SWEEP_MS passed; one line for each.
 * `folder` must be a checkout's full real path, new and random each run: nothing shorter and no tool name, so that
 * another project's swift-build or xcodebuild on this Mac is never matched.
 */
async function sweep(folder: string): Promise<string[]> {
  const found = new Map<number, string>();
  const until = Date.now() + SWEEP_MS;
  let left = naming(folder);
  while (left.length > 0 && Date.now() < until) {
    for (const { pid, command } of left) {
      found.set(pid, command);
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // it exited since ps listed it
      }
    }
    await new Promise<void>((r) => setTimeout(r, 100));
    left = naming(folder);
  }
  const running = new Set(left.map((p) => p.pid));
  return [...found].map(([pid, command]) => `${running.has(pid) ? 'STILL RUNNING' : 'ended'} ${pid} ${command.slice(0, 200)}`);
}

/**
 * A command that may stall, run by the kit's own runner: past the deadline it ends the command's process group, and it
 * answers only once the command has exited, so nothing is removed under a running build. A synchronous call has no such
 * limit: vitest's own cannot interrupt it.
 *
 * The runner ends ONE process group. SwiftPM puts compile jobs in groups of their own, which outlive it (seen on a real
 * build: a swift-frontend). So when a command with a `checkout` fails or is timed out, what still names that folder is
 * swept, and the error lists it. A run that is interrupted is not swept.
 */
async function bounded(cwd: string, file: string, args: string[], timeoutMs: number, checkout?: string): Promise<string> {
  const r = await execFileExec(file, args, { cwd, env, timeoutMs });
  if (r.code === 0 && !r.timedOut && !r.overflowed) return r.stdout;
  const why = r.timedOut ? `was ended after ${timeoutMs} ms` : `failed (code ${r.code}, signal ${r.signal})`;
  const swept = checkout === undefined ? [] : await sweep(checkout);
  throw new Error([`${file} ${args.join(' ')} ${why}`, ...swept, r.stdout.slice(-4000), r.stderr.slice(-4000)].join('\n'));
}

/** A git checkout in a temp folder holding the working tree's version of every tracked file. */
function disposableCheckout(): string {
  const root = tempDir('izzy-ds-build-native-e2e-');
  process.stderr.write(`build-native-ios e2e: building in ${root} (delete it by hand if this run is interrupted)\n`);
  for (const rel of trackedUnder(SOURCE)) {
    const from = path.join(SOURCE, rel);
    const st = lstatSync(from, { throwIfNoEntry: false });
    if (st === undefined) continue;
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    if (st.isSymbolicLink()) symlinkSync(readlinkSync(from), path.join(root, rel));
    else if (st.isFile()) copyFileSync(from, path.join(root, rel));
  }
  sh(root, 'git', ['init', '-q']);
  sh(root, 'git', ['add', '-f', '-A']);
  return root;
}

function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(dir, child) : [child];
  }).sort();
}

interface Described {
  products: unknown[];
  targets: { name: string; type: string; sources: string[]; target_dependencies?: string[]; product_dependencies?: string[] }[];
}

/** What SwiftPM makes of the package in `dir`; its build state goes to a temp folder, never into `dir`. */
const describePackage = async (dir: string) =>
  JSON.parse(await bounded(dir, 'swift', ['package', '--package-path', dir, '--scratch-path', tempDir('izzy-ds-describe-'), 'describe', '--type', 'json'], DESCRIBE_DEADLINE_MS)) as Described;

describe.runIf(ON_REQUEST)('scripts/build-native-ios.sh on this Mac', () => {
  let root = '';
  let elsewhere = '';
  let statusBefore: string[] = [];
  let statusAfter: string[] = [];
  const at = (rel: string) => path.join(root, rel);
  const manifest = () => at('native-dist/manifest.json');
  const bin = () => at(CHECKER_BIN);
  const writeManifest = () => sh(root, 'node', [at('scripts/write-native-manifest.mjs')]);
  const status = () => sh(root, 'git', ['status', '--porcelain', '--ignored']).split('\n').filter((line) => line !== '');
  const trackedKitFiles = () => trackedUnder(root, KIT).filter((f) => !f.startsWith(`${KIT}/Tests/`));
  const build = (cwd: string, args: string[]) => bounded(cwd, at('scripts/build-native-ios.sh'), args, BUILD_DEADLINE_MS, realpathSync(root));

  beforeAll(async () => {
    root = disposableCheckout();
    for (const stray of STRAYS) {
      mkdirSync(path.dirname(at(stray)), { recursive: true });
      writeFileSync(at(stray), '// test input: untracked, must not ship\n', { flag: 'wx' });
    }
    mkdirSync(at('native-dist/ios'), { recursive: true });
    writeFileSync(at('native-dist/ios/stale.txt'), 'test input\n');
    elsewhere = tempDir('izzy-ds-build-native-e2e-cwd-');
    mkdirSync(path.join(elsewhere, 'native-dist/ios'), { recursive: true });
    writeFileSync(path.join(elsewhere, 'native-dist/ios/keep.txt'), 'test input\n');
    statusBefore = status();
    await build(elsewhere, ['--no-manifest']);
    statusAfter = status();
    // they had their turn at shipping; left in place, SwiftPM would count them among the repository kit's sources
    for (const stray of STRAYS) rmSync(at(stray));
  }, BUILD_DEADLINE_MS + MARGIN_MS);

  // the build folders are large: removed here, with time for it, ahead of the temp folders' own cleanup
  afterAll(() => {
    if (root === '') return;
    for (const arch of ['arm64', 'x86_64']) rmSync(at(`${CHECKER_PACKAGE}/.build-${arch}`), { recursive: true, force: true });
  }, 120_000);

  it('writes only native-dist/ios and the two ignored build folders with --no-manifest', () => {
    const changed = [...statusAfter.filter((l) => !statusBefore.includes(l)), ...statusBefore.filter((l) => !statusAfter.includes(l))];
    expect(changed.sort()).toEqual([`!! ${CHECKER_PACKAGE}/.build-arm64/`, `!! ${CHECKER_PACKAGE}/.build-x86_64/`]);
    expect(readdirSync(at('native-dist'))).toEqual(['ios']);
    expect(existsSync(manifest())).toBe(false);
    expect(existsSync(path.join(elsewhere, 'native-dist/ios/keep.txt'))).toBe(true);
  });

  it('ships the checker, rules.json and the tracked kit files without Tests/, and nothing else', () => {
    const shipped = filesUnder(at('native-dist/ios'));
    expect(shipped).toEqual(['izzy-ds-swift-check', 'rules.json', ...trackedKitFiles().map((f) => `IzzyDSTestKit/${path.relative(KIT, f)}`)].sort());
    expect(shipped.filter((f) => /(^|\/)(Tests|\.build[^/]*|\.swiftpm|xcuserdata)\/|\.DS_Store$|test-input/.test(f))).toEqual([]);
    for (const file of shipped) expect(lstatSync(at(`native-dist/ios/${file}`)).isFile(), file).toBe(true);
    expect(readFileSync(at('native-dist/ios/rules.json'))).toEqual(readFileSync(at('native/ios/rules.json')));
    for (const file of trackedKitFiles())
      expect(readFileSync(at(`native-dist/ios/IzzyDSTestKit/${path.relative(KIT, file)}`)), file).toEqual(readFileSync(at(file)));
  });

  it('builds a universal, executable checker with a signed arm64 slice, that runs', () => {
    expect(sh(root, 'lipo', ['-archs', bin()]).trim()).toBe('x86_64 arm64');
    expect(lstatSync(bin()).mode & 0o111).toBe(0o111);
    sh(root, 'codesign', ['--verify', '--architecture', 'arm64', bin()]); // throws on an invalid or missing signature
    expect(sh(root, bin(), ['--version']).trim()).toBe('1');
  }, FIRST_START_MS);

  it('runs the x86_64 slice, where this Mac can', (context) => {
    // an Intel Mac, or Rosetta on Apple silicon, can run any x86_64 program; without either, `arch` fails
    if (spawnSync('arch', ['-x86_64', '/usr/bin/true']).status !== 0)
      skipOrFail(context, 'the x86_64 slice was NOT run: `arch -x86_64 /usr/bin/true` fails here (no Rosetta)');
    expect(sh(root, 'arch', ['-x86_64', bin(), '--version']).trim()).toBe('1');
  }, FIRST_START_MS);

  it('ships a kit SwiftPM reads with the same products and libraries as the repository\'s, and no test target', async () => {
    // a copy, so SwiftPM writes nothing into the folder that ships
    const copy = path.join(tempDir('izzy-ds-shipped-kit-'), 'IzzyDSTestKit');
    cpSync(at('native-dist/ios/IzzyDSTestKit'), copy, { recursive: true });
    const repository = await describePackage(at(KIT));
    const shipped = await describePackage(copy);
    const libraries = (d: Described) => d.targets.filter((t) => t.type !== 'test')
      .map((t) => ({ name: t.name, type: t.type, sources: [...t.sources].sort(), targets: t.target_dependencies, products: t.product_dependencies }))
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(repository.targets.filter((t) => t.type === 'test').map((t) => t.name)).toEqual(['IzzyDSTestKitTests']);
    expect(shipped.targets.filter((t) => t.type === 'test')).toEqual([]);
    expect(libraries(shipped).map((t) => t.name)).toEqual(['IzzyDSGallery', 'IzzyDSUITestKit']);
    expect(libraries(shipped)).toEqual(libraries(repository));
    expect(shipped.products).toEqual(repository.products);
  }, 2 * DESCRIBE_DEADLINE_MS + MARGIN_MS);

  it('gives resolveChecker a binary it accepts, and refuses once a byte changes', async () => {
    writeManifest();
    const deps = { ...defaultIosDeps(), pkgRoot: root };
    expect(await resolveChecker(deps)).toMatch(/native-dist\/ios\/izzy-ds-swift-check$/);

    const bytes = readFileSync(bin());
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 0xff;
    writeFileSync(bin(), changed);
    try {
      await expect(resolveChecker(deps)).rejects.toThrow(/failed its integrity check/);
    } finally {
      writeFileSync(bin(), bytes);
    }
  });

  it('gives the same file list and manifest on a second run, and keeps a manifest with --no-manifest', async () => {
    writeManifest();
    const state = () => ({ files: filesUnder(at('native-dist/ios')), manifest: readFileSync(manifest(), 'utf8') });
    const first = state();
    await build(root, ['--no-manifest']);
    expect(state()).toEqual(first);
    await build(root, []);
    expect(state()).toEqual(first);
    sh(root, 'node', [at('scripts/write-native-manifest.mjs'), '--check']);
  }, 2 * BUILD_DEADLINE_MS + MARGIN_MS);
});

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Not gated on the opt-in: it builds nothing, and it is the only run the sweep gets short of a stalled build.
describe.runIf(onMac())('a build past its deadline, with a stand-in', () => {
  it('ends what left the process group and names the checkout, and leaves the rest', async () => {
    const checkout = realpathSync(tempDir('izzy-ds-sweep-'));
    const other = realpathSync(tempDir('izzy-ds-sweep-')); // the same name up to the random end
    const pids = path.join(checkout, 'pids.json');
    // Test input: a "build" that starts two jobs, each leading its own process group, then stalls.
    const standIn = path.join(checkout, 'test-input-build.mjs');
    writeFileSync(standIn, `// test input
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const job = (file) => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)', file], { detached: true, stdio: 'ignore' }).pid;
writeFileSync(${JSON.stringify(pids)}, JSON.stringify([job(${JSON.stringify(`${checkout}/job.swift`)}), job(${JSON.stringify(`${other}/job.swift`)})]));
setTimeout(() => {}, 60000);
`);

    let message = '';
    let started: number[] = [];
    try {
      await bounded(checkout, process.execPath, [standIn], 5_000, checkout).catch((e: Error) => {
        message = e.message;
      });
      started = JSON.parse(readFileSync(pids, 'utf8')) as number[];
      const [mine, theirs] = started as [number, number];

      expect(message).toContain('was ended after 5000 ms');
      // listed by the sweep, so it was still running after the runner had ended the group
      expect(message).toContain(`ended ${mine} `);
      expect(message).not.toContain(`ended ${theirs} `);
      await vi.waitFor(() => expect(alive(mine)).toBe(false));
      expect(alive(theirs)).toBe(true);
    } finally {
      for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }, 60_000);
});
