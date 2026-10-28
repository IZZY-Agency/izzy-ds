import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanAndroid } from '../../../src/adapters/android/scan.js';

const fixture = (n: string) => path.join(import.meta.dirname, '../../fixtures/android', n);
const RES = 'android/app/src/main/res/values';
const KT = 'android/app/src/main/kotlin';

async function snapshot(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const p = path.join(e.parentPath, e.name);
    out.push(`${p}:${(await stat(p)).mtimeMs}`);
  }
  return out.sort();
}

describe('scanAndroid', () => {
  it('reads named and unnamed colours and dimensions with repo-relative files and lines', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.platform).toBe('android');
    expect(s.values).toContainEqual({ type: 'color', value: '#0a0b10', name: 'izzy_bg', file: `${RES}/colors.xml`, line: 3 });
    expect(s.values).toContainEqual({ type: 'color', value: '#0a0b1080', name: 'scrim_test_input', file: `${RES}/colors.xml`, line: 4 });
    expect(s.values).toContainEqual({ type: 'color', value: '#ffaa00', name: 'short_test_input', file: `${RES}/colors.xml`, line: 5 });
    expect(s.values).toContainEqual({ type: 'color', value: '#f5c542', name: 'Amber', file: `${KT}/Theme.kt`, line: 5 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '16px', name: 'gap_test_input', file: `${RES}/dimens.xml`, line: 3 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '14px', name: 'body_test_input', file: `${RES}/dimens.xml`, line: 4 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '16px', name: 'Gap', file: `${KT}/Theme.kt`, line: 6 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '12px', name: 'Label', file: `${KT}/Theme.kt`, line: 7 });
  });

  it('names colour-scheme role arguments, light and dark', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    const primary = s.values.filter((v) => v.name === 'primary');
    expect(primary.map((v) => [v.value, v.line])).toEqual([['#123456', 10], ['#654321', 16]]);
    expect(s.values).toContainEqual({ type: 'color', value: '#fafafa', name: 'background', file: `${KT}/Theme.kt`, line: 12 });
    expect(s.values.some((v) => v.name === 'onPrimary')).toBe(false); // a reference, not a value
  });

  it('reports anonymous literals unnamed, and ignores comments, strings and XML comments', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.values).toContainEqual({ type: 'dimension', value: '13px', file: `${KT}/Screen.kt`, line: 8 });
    expect(s.values).toContainEqual({ type: 'color', value: '#abcdef', file: `${KT}/Screen.kt`, line: 8 });
    const all = JSON.stringify(s.values);
    for (const bad of ['#000000', '#111111', '99px', '98px', 'commented_test_input', 'alias_test_input']) expect(all).not.toContain(bad);
    expect(s.values.every((v) => !v.file.startsWith('/') && !v.file.includes('\\'))).toBe(true);
  });

  it('summarises Compose, literal counts, baselines (superseded), existing configs and JDK 21', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    const md = s.markdown;
    expect(md).toContain('Compose: detected');
    expect(md).toContain(`${KT}/Screen.kt: 2 raw literals`);
    expect(md).toContain('detekt-baseline.xml (2 entries)');
    expect(md).toContain('lint-baseline.xml (HardcodedText: 1)');
    expect(md).toContain('Superseded: izzy-ds runs these tools without baselines, so adopt records the same findings in .izzy-ds/baseline.json');
    expect(md).toContain('android/app/detekt.yml');
    expect(md).toContain('android/app/lint.xml');
    expect(md).toContain('JDK 21');
  });

  it('lists skipped colours with a reason instead of importing or dropping them', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.unsupported).toContain(`${KT}/Edge.kt:3 Color(0x0A0B10): not an 8-digit ARGB literal (alpha 0 in Compose); not imported`);
    expect(s.unsupported).toContain(`${KT}/Edge.kt:4 Color(0xFF0A0B10.toInt()): wrapped colour literal, not a plain 8-digit ARGB literal; not imported`);
    expect(s.values.some((v) => v.file === `${KT}/Edge.kt` && v.line !== undefined && v.line <= 4)).toBe(false);
  });

  it('imports dip as dp and lists px and mm dimens as unsupported', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.values).toContainEqual({ type: 'dimension', value: '8px', name: 'legacy_test_input', file: `${RES}/dimens.xml`, line: 6 });
    expect(s.values.some((v) => v.name === 'hairline_test_input' || v.name === 'mm_test_input')).toBe(false);
    expect(s.unsupported).toContain(`${RES}/dimens.xml:5 hairline_test_input (1px): px is density-dependent; not imported`);
    expect(s.unsupported).toContain(`${RES}/dimens.xml:7 mm_test_input (2mm): mm is a physical unit; not imported`);
  });

  it('counts only CurrentIssues in a detekt baseline and notes manual suppressions separately', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.markdown).toContain('detekt-baseline.xml (2 entries)');
    expect(s.markdown).toContain('1 manually suppressed (not recorded)');
  });

  it('leaves a literal unnamed when an operator or call follows it', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    expect(s.values).toContainEqual({ type: 'dimension', value: '16px', file: `${KT}/Edge.kt`, line: 5 });
    expect(s.values).toContainEqual({ type: 'dimension', value: '4px', file: `${KT}/Edge.kt`, line: 6 });
    expect(s.values).toContainEqual({ type: 'color', value: '#112233', file: `${KT}/Edge.kt`, line: 7 });
    expect(s.values.some((v) => v.name === 'Gap2' || v.name === 'Sum' || v.name === 'Faded')).toBe(false);
  });

  it('flags Android Views when there are layouts and no Compose', async () => {
    const s = await scanAndroid(fixture('adopt-views'));
    expect(s.markdown).toContain('Compose: not detected');
    expect(s.unsupported).toEqual(['Android Views (XML layouts): only Lint HardcodedText applies; izzy-ds token rules cover Compose']);
    expect(s.values).toEqual([]);
  });

  it('is read-only: file list and mtimes are unchanged', async () => {
    const dir = fixture('adopt-app');
    const before = await snapshot(dir);
    await scanAndroid(dir);
    expect(await snapshot(dir)).toEqual(before);
  });
});
