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
const shape = (placed: ReturnType<typeof groupByFolder<string>>) => placed.map((p) => ('folder' in p ? `${p.folder}/ (${p.items.length})` : p.item));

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
