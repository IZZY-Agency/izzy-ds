// The real build of the iOS native payload (Plan 5 Task 4): needs Swift and lipo, so it runs only on request, on a Mac:
//   IZZY_DS_IOS_E2E=1 npx vitest run test/scripts/build-native-ios.e2e.test.ts
// It builds in a disposable git checkout (this working tree's tracked files, in a temp folder), so it never touches
// this repository's native-dist/ or build folders, and an interrupted run leaves only that folder. Each run is a cold
// build: several minutes.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultIosDeps } from '../../src/adapters/ios/deps.js';
import { CHECKER_BIN, resolveChecker } from '../../src/adapters/ios/toolchain.js';
import { tempDir } from '../helpers/temp.js';

const SOURCE = path.resolve(import.meta.dirname, '../..');
const KIT = 'native/ios/IzzyDSTestKit';
const CHECKER_PACKAGE = 'native/ios/IzzyDSSwiftCheck';
const BUILD_MS = 1_800_000;
const ON_REQUEST = process.platform === 'darwin' && process.env.IZZY_DS_IOS_E2E === '1';

// Untracked test inputs in the kit folder: none of them may ship.
const STRAYS = [`${KIT}/Sources/IzzyDSGallery/test-input-untracked.swift`, `${KIT}/test-input-untracked/.DS_Store`, `${KIT}/xcuserdata/test-input.txt`];

// a git hook's variables would point git, and the script, at another repository
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
const sh = (cwd: string, file: string, args: string[]) => execFileSync(file, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const trackedUnder = (cwd: string, ...paths: string[]) => sh(cwd, 'git', ['ls-files', '-z', '--', ...paths]).split('\0').filter((f) => f !== '');

/** A git checkout in a temp folder holding the working tree's version of every tracked file. */
function disposableCheckout(): string {
  const root = tempDir('izzy-ds-build-native-e2e-');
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
const describePackage = (dir: string) =>
  JSON.parse(sh(dir, 'swift', ['package', '--package-path', dir, '--scratch-path', tempDir('izzy-ds-describe-'), 'describe', '--type', 'json'])) as Described;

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
  const build = (cwd: string, args: string[]) => sh(cwd, at('scripts/build-native-ios.sh'), args);

  beforeAll(() => {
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
    build(elsewhere, ['--no-manifest']);
    statusAfter = status();
    // they had their turn at shipping; left in place, SwiftPM would count them among the repository kit's sources
    for (const stray of STRAYS) rmSync(at(stray));
  }, BUILD_MS);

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
  });

  it('runs the x86_64 slice, where this Mac can', (context) => {
    // an Intel Mac, or Rosetta on Apple silicon, can run any x86_64 program; without either, `arch` fails
    if (spawnSync('arch', ['-x86_64', '/usr/bin/true']).status !== 0)
      context.skip('the x86_64 slice was NOT run: `arch -x86_64 /usr/bin/true` fails here (no Rosetta)');
    expect(sh(root, 'arch', ['-x86_64', bin(), '--version']).trim()).toBe('1');
  });

  it('ships a kit SwiftPM reads with the same products and libraries as the repository\'s, and no test target', () => {
    // a copy, so SwiftPM writes nothing into the folder that ships
    const copy = path.join(tempDir('izzy-ds-shipped-kit-'), 'IzzyDSTestKit');
    cpSync(at('native-dist/ios/IzzyDSTestKit'), copy, { recursive: true });
    const repository = describePackage(at(KIT));
    const shipped = describePackage(copy);
    const libraries = (d: Described) => d.targets.filter((t) => t.type !== 'test')
      .map((t) => ({ name: t.name, type: t.type, sources: [...t.sources].sort(), targets: t.target_dependencies, products: t.product_dependencies }))
      .sort((a, b) => a.name.localeCompare(b.name));

    expect(repository.targets.filter((t) => t.type === 'test').map((t) => t.name)).toEqual(['IzzyDSTestKitTests']);
    expect(shipped.targets.filter((t) => t.type === 'test')).toEqual([]);
    expect(libraries(shipped).map((t) => t.name)).toEqual(['IzzyDSGallery', 'IzzyDSUITestKit']);
    expect(libraries(shipped)).toEqual(libraries(repository));
    expect(shipped.products).toEqual(repository.products);
  }, 120_000);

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

  it('gives the same file list and manifest on a second run, and keeps a manifest with --no-manifest', () => {
    writeManifest();
    const state = () => ({ files: filesUnder(at('native-dist/ios')), manifest: readFileSync(manifest(), 'utf8') });
    const first = state();
    build(root, ['--no-manifest']);
    expect(state()).toEqual(first);
    build(root, []);
    expect(state()).toEqual(first);
    sh(root, 'node', [at('scripts/write-native-manifest.mjs'), '--check']);
  }, BUILD_MS);
});
