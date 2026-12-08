// The real build of the iOS native payload (Plan 5 Task 4): needs Swift and lipo, so it runs only on request, on a Mac:
//   IZZY_DS_IOS_E2E=1 npx vitest run test/scripts/build-native-ios.e2e.test.ts
// It rebuilds this checkout's native-dist/ios, and writes the manifest to match when it ends, failed or not.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultIosDeps } from '../../src/adapters/ios/deps.js';
import { CHECKER_BIN, resolveChecker } from '../../src/adapters/ios/toolchain.js';
import { tempDir } from '../helpers/temp.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const at = (rel: string) => path.join(ROOT, rel);
const SCRIPT = at('scripts/build-native-ios.sh');
const KIT = 'native/ios/IzzyDSTestKit';
const MANIFEST = at('native-dist/manifest.json');
const BIN = at(CHECKER_BIN);
const BUILD_MS = 900_000;

// Untracked test inputs in the kit folder: none of them may ship.
const STRAYS = [`${KIT}/Sources/IzzyDSGallery/test-input-untracked.swift`, `${KIT}/test-input-untracked/.DS_Store`, `${KIT}/xcuserdata/test-input.txt`];

const sh = (file: string, args: string[], cwd = ROOT) => execFileSync(file, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const writeManifest = () => sh('node', [at('scripts/write-native-manifest.mjs')]);

function filesUnder(dir: string, rel = ''): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = rel === '' ? entry.name : `${rel}/${entry.name}`;
    return entry.isDirectory() ? filesUnder(dir, child) : [child];
  }).sort();
}

const trackedKitFiles = () => sh('git', ['ls-files', '-z', '--', KIT]).split('\0').filter((f) => f !== '' && !f.startsWith(`${KIT}/Tests/`));
const expectedShipped = () => ['izzy-ds-swift-check', 'rules.json', ...trackedKitFiles().map((f) => `IzzyDSTestKit/${path.relative(KIT, f)}`)].sort();

describe.runIf(process.env.IZZY_DS_IOS_E2E === '1')('scripts/build-native-ios.sh on this Mac', () => {
  const manifestBefore = '{\n  "version": 1,\n  "files": {}\n}\n'; // test input
  const made: string[] = [];
  let decoy: string;

  beforeAll(() => {
    for (const stray of STRAYS) {
      const top = at(stray.includes('/Sources/') ? stray : path.dirname(stray));
      if (existsSync(top)) throw new Error(`${path.relative(ROOT, top)} is already there; the test will not touch it`);
      made.push(top);
      mkdirSync(path.dirname(at(stray)), { recursive: true });
      writeFileSync(at(stray), '// test input: untracked, must not ship\n', { flag: 'wx' });
    }
    mkdirSync(at('native-dist/ios'), { recursive: true });
    writeFileSync(MANIFEST, manifestBefore);
    writeFileSync(at('native-dist/ios/stale.txt'), 'test input\n');
    decoy = tempDir('izzy-ds-build-native-e2e-cwd-');
    mkdirSync(path.join(decoy, 'native-dist/ios'), { recursive: true });
    writeFileSync(path.join(decoy, 'native-dist/ios/keep.txt'), 'test input\n');
    sh(SCRIPT, ['--no-manifest'], decoy);
  }, BUILD_MS);

  afterAll(() => {
    for (const top of made) rmSync(top, { recursive: true, force: true });
    if (existsSync(at('native-dist'))) writeManifest();
  });

  it('leaves the manifest and the caller\'s folder alone', () => {
    expect(readFileSync(MANIFEST, 'utf8')).toBe(manifestBefore);
    expect(existsSync(path.join(decoy, 'native-dist/ios/keep.txt'))).toBe(true);
  });

  it('ships the checker, rules.json and the tracked kit files without Tests/, and nothing else', () => {
    const shipped = filesUnder(at('native-dist/ios'));
    expect(shipped).toEqual(expectedShipped());
    expect(shipped.filter((f) => /(^|\/)(Tests|\.build[^/]*|\.swiftpm|xcuserdata)\/|\.DS_Store$|test-input/.test(f))).toEqual([]);
    for (const file of shipped) expect(lstatSync(at(`native-dist/ios/${file}`)).isFile(), file).toBe(true);
    expect(readFileSync(at('native-dist/ios/rules.json'))).toEqual(readFileSync(at('native/ios/rules.json')));
    for (const file of trackedKitFiles())
      expect(readFileSync(at(`native-dist/ios/IzzyDSTestKit/${path.relative(KIT, file)}`)), file).toEqual(readFileSync(at(file)));
  });

  it('builds a universal checker that runs', () => {
    expect(sh('lipo', ['-archs', BIN]).trim()).toBe('x86_64 arm64');
    expect(sh(BIN, ['--version']).trim()).toBe('1');
  });

  it('ships a kit SwiftPM accepts, with no test target', () => {
    // a copy, so SwiftPM writes nothing into the folder that ships
    const copy = tempDir('izzy-ds-shipped-kit-');
    cpSync(at('native-dist/ios/IzzyDSTestKit'), path.join(copy, 'kit'), { recursive: true });
    const described = JSON.parse(sh('swift', ['package', '--package-path', path.join(copy, 'kit'), '--scratch-path', path.join(copy, 'scratch'), 'describe', '--type', 'json'])) as { targets: { name: string }[] };
    expect(described.targets.map((t) => t.name).sort()).toEqual(['IzzyDSGallery', 'IzzyDSUITestKit']);
  }, BUILD_MS);

  it('gives resolveChecker a binary it accepts, and refuses once a byte changes', async () => {
    writeManifest();
    const deps = defaultIosDeps();
    expect(await resolveChecker(deps)).toMatch(/native-dist\/ios\/izzy-ds-swift-check$/);

    const bytes = readFileSync(BIN);
    const changed = Buffer.from(bytes);
    changed[changed.length - 1] = changed[changed.length - 1]! ^ 0xff;
    writeFileSync(BIN, changed);
    try {
      await expect(resolveChecker(deps)).rejects.toThrow(/failed its integrity check/);
    } finally {
      writeFileSync(BIN, bytes);
    }
  });

  it('gives the same file list and manifest on a second run', () => {
    writeManifest();
    const first = { files: filesUnder(at('native-dist/ios')), manifest: readFileSync(MANIFEST, 'utf8') };
    sh(SCRIPT, []);
    expect({ files: filesUnder(at('native-dist/ios')), manifest: readFileSync(MANIFEST, 'utf8') }).toEqual(first);
    sh('node', [at('scripts/write-native-manifest.mjs'), '--check']);
  }, BUILD_MS);
});
