// The grouped trust lines (coordinator's ruling, handoff-2 of the Android registration): more than 10 items of one kind
// under one folder are one line, the folder and the count; a path kept apart (what a launch starts) is never folded in.
// Every path here is a test input.
import { describe, expect, it } from 'vitest';
import { GROUP_LIMIT, groupByFolder, groupTrustReasons } from '../../src/lifecycle/trust/group.js';
import { trustDifferences, type TrustSnapshot } from '../../src/lifecycle/trust/store.js';

const JDK = '/opt/test-input/jdk-21/Contents/Home';
// test input: a JDK of n files, the way a real one spreads them: release and bin/java, then lib/ and legal/ half each
const jdkFiles = (n: number) => [
  `${JDK}/release`,
  `${JDK}/bin/java`,
  ...Array.from({ length: n - 2 }, (_, i) => (i < Math.ceil((n - 2) / 2) ? `${JDK}/lib/part-${String(i).padStart(3, '0')}.so` : `${JDK}/legal/notice-${String(i).padStart(3, '0')}.md`)),
];
const CACHE = ['/var/test-input/cache/tools/detekt-cli-1.23.8-all.jar', '/var/test-input/cache/tools/detekt-cli-2.0.0-alpha.6-all.jar'];
// test input: a JDK on Windows, its paths as the snapshot holds them there (written out, the same on every host)
const WIN_JDK = 'C:\\test-input\\jdk-21';
const winJdkFiles = (n: number) => [`${WIN_JDK}\\release`, `${WIN_JDK}\\bin\\java.exe`, ...Array.from({ length: n - 2 }, (_, i) => `${WIN_JDK}\\${i % 2 === 0 ? 'lib' : 'legal'}\\f${i}`)];
// a group is its folder as written, with its trailing separator
const shape = (placed: ReturnType<typeof groupByFolder<string>>) => placed.map((p) => ('folder' in p ? `${p.folder} (${p.items.length})` : p.item));

describe('groupByFolder', () => {
  it(`leaves ${GROUP_LIMIT} items under one folder alone`, () => {
    const items = jdkFiles(GROUP_LIMIT);
    expect(shape(groupByFolder(items, (p) => p))).toEqual(items);
  });

  it('folds more than 10 under one folder into one entry at the first one, the deepest folder that holds them, in input order', () => {
    const items = [CACHE[0]!, ...jdkFiles(40), CACHE[1]!];
    expect(shape(groupByFolder(items, (p) => p))).toEqual([CACHE[0], `${JDK}/ (40)`, CACHE[1]]);
  });

  it('a few files beside one large folder stay on their own lines, and the large folder is the group', () => {
    const items = [...jdkFiles(40).filter((p) => p.includes('/lib/')), `${JDK}/release`, `${JDK}/bin/java`];
    expect(shape(groupByFolder(items, (p) => p))).toEqual([`${JDK}/lib/ (19)`, `${JDK}/release`, `${JDK}/bin/java`]);
  });

  it('never groups at the top: repository-relative names with no folder, or absolute paths only under /', () => {
    const bare = Array.from({ length: 12 }, (_, i) => `dep-${i}`);
    expect(shape(groupByFolder(bare, (p) => p))).toEqual(bare);
    const spread = Array.from({ length: 12 }, (_, i) => `/top-${i}/file`);
    expect(shape(groupByFolder(spread, (p) => p))).toEqual(spread);
  });

  it('a kept item stays on its own line, and the rest of its folder is grouped without it', () => {
    const items = jdkFiles(40);
    const placed = groupByFolder(items, (p) => p, (p) => p.endsWith('/bin/java'));
    expect(shape(placed)).toEqual([`${JDK}/ (39)`, `${JDK}/bin/java`]);
  });

  it('several large folders under one parent are one group at that parent', () => {
    const items = [...Array.from({ length: 11 }, (_, i) => `app/src/main/res/layout/l${i}.xml`), ...Array.from({ length: 11 }, (_, i) => `app/src/main/res/values/v${i}.xml`)];
    expect(shape(groupByFolder(items, (p) => p))).toEqual(['app/src/main/res/ (22)']);
  });

  // review 2 S8: a Windows absolute path is split at both separators and its folder written with `\`, on every host
  // (plain strings: no path.join), the 10 and 11 boundaries as on POSIX; a drive or a share is a top
  it(`Windows absolute paths: ${GROUP_LIMIT} under one folder alone, 11 one entry written with \\`, () => {
    expect(shape(groupByFolder(winJdkFiles(GROUP_LIMIT), (p) => p))).toEqual(winJdkFiles(GROUP_LIMIT));
    expect(shape(groupByFolder(winJdkFiles(11), (p) => p))).toEqual([`${WIN_JDK}\\ (11)`]);
    const mixed = Array.from({ length: 11 }, (_, i) => (i % 2 === 0 ? `${WIN_JDK}\\lib\\p${i}.dll` : `${WIN_JDK}/lib/p${i}.dll`));
    expect(shape(groupByFolder(mixed, (p) => p))).toEqual([`${WIN_JDK}\\lib\\ (11)`]);
  });

  it('never groups at a Windows top: a drive, or a share', () => {
    const drive = Array.from({ length: 12 }, (_, i) => `C:\\top-${i}\\file.exe`);
    expect(shape(groupByFolder(drive, (p) => p))).toEqual(drive);
    const share = Array.from({ length: 12 }, (_, i) => `\\\\host\\share\\top-${i}\\file.exe`);
    expect(shape(groupByFolder(share, (p) => p))).toEqual(share);
  });

  it('a repository-relative key is split at / only: a backslash there is part of a name', () => {
    const items = Array.from({ length: 11 }, (_, i) => `app\\res\\v${i}.xml`);
    expect(shape(groupByFolder(items, (p) => p))).toEqual(items);
  });
});

// test input: two snapshots that differ by a removed JDK (528 files on the real run) and two changed cache JARs
function snapshots(gone: string[]): [TrustSnapshot, TrustSnapshot] {
  const base = { repo: '/r', kitVersion: '0.0.0', packageDigest: 'sha256:p', packagePath: '/r/node_modules/izzy-ds', configDigests: {}, native: {}, dependencies: {}, resolutions: {} };
  const then = { ...base, executables: Object.fromEntries([...gone, ...CACHE].map((p) => [p, 'sha256:a'])), executablePaths: Object.fromEntries([...gone, ...CACHE].map((p) => [p, p])) };
  const now = { ...base, executables: Object.fromEntries(CACHE.map((p) => [p, 'sha256:b'])), executablePaths: Object.fromEntries(CACHE.map((p) => [p, p])) };
  return [then, now];
}

describe('groupTrustReasons', () => {
  it('one line for more than 10 of one kind under one folder; other kinds and few items unchanged', () => {
    const [then, now] = snapshots(jdkFiles(528));
    const reasons = trustDifferences(then, now);
    expect(reasons.filter((r) => r.endsWith('is no longer there since it was trusted'))).toHaveLength(528);
    const { lines, grouped } = groupTrustReasons(reasons);
    expect(grouped).toBe(true);
    expect(lines).toEqual([
      `528 files under ${JDK}/ are no longer there since it was trusted`,
      `${CACHE[0]} changed since it was trusted`,
      `${CACHE[1]} changed since it was trusted`,
    ]);
  });

  it.each([
    ['is new', 'are new'],
    ['is no longer there', 'are no longer there'],
    ['appeared', 'appeared'],
    ['is gone', 'are gone'],
    ['changed', 'changed'],
  ])('each kind diffMap writes (%s) has its plural', (one, many) => {
    const reasons = jdkFiles(11).map((p) => `${p} ${one} since it was trusted`);
    expect(groupTrustReasons(reasons).lines).toEqual([`11 files under ${JDK}/ ${many} since it was trusted`]);
  });

  it('the labelled kinds name what they count', () => {
    const files = jdkFiles(11);
    expect(groupTrustReasons(files.map((p) => `the real path of ${p} changed since it was trusted`)).lines).toEqual([`the real paths of 11 files under ${JDK}/ changed since it was trusted`]);
    const deps = Array.from({ length: 11 }, (_, i) => `the dependency pkg-${i} at /r/node_modules/pkg-${i} is gone since it was trusted`);
    expect(groupTrustReasons(deps).lines).toEqual(['11 dependencies under /r/node_modules/ are gone since it was trusted']);
  });

  // review 2 S9: a dependency's name holds no space, so its path starts after the first ` at ` (or ` from `)
  it('a folder whose name holds " at " or " from " is named whole', () => {
    const deps = Array.from({ length: 11 }, (_, i) => `the dependency pkg-${i} at /r/work at home/node_modules/pkg-${i} is gone since it was trusted`);
    expect(groupTrustReasons(deps).lines).toEqual(['11 dependencies under /r/work at home/node_modules/ are gone since it was trusted']);
    const lookups = Array.from({ length: 11 }, (_, i) => `the dependency lookup pkg-${i} from /r/notes from home/app-${i}/x is new since it was trusted`);
    expect(groupTrustReasons(lookups).lines).toEqual(['11 dependency lookups under /r/notes from home/ are new since it was trusted']);
  });

  it('Windows paths (review 2 S8): 10 lines stay, 11 are one line naming the folder with \\', () => {
    const ten = winJdkFiles(GROUP_LIMIT).map((p) => `${p} is no longer there since it was trusted`);
    expect(groupTrustReasons(ten)).toEqual({ lines: ten, grouped: false });
    const eleven = winJdkFiles(11).map((p) => `${p} is no longer there since it was trusted`);
    expect(groupTrustReasons(eleven).lines).toEqual([`11 files under ${WIN_JDK}\\ are no longer there since it was trusted`]);
    const deps = Array.from({ length: 11 }, (_, i) => `the dependency pkg-${i} at C:\\r\\node_modules\\pkg-${i} is gone since it was trusted`);
    expect(groupTrustReasons(deps).lines).toEqual(['11 dependencies under C:\\r\\node_modules\\ are gone since it was trusted']);
  });

  it('a line of another shape, and a kept path, stay as they are; nothing grouped says so', () => {
    const odd = ['the installed izzy-ds is 0.2.0, not the trusted 0.1.0', '/r is not trusted on this machine'];
    expect(groupTrustReasons(odd)).toEqual({ lines: odd, grouped: false });
    const reasons = jdkFiles(12).map((p) => `${p} is gone since it was trusted`);
    expect(groupTrustReasons(reasons, new Set([`${JDK}/bin/java`])).lines).toEqual([
      `11 files under ${JDK}/ are gone since it was trusted`,
      `${JDK}/bin/java is gone since it was trusted`,
    ]);
  });
});
