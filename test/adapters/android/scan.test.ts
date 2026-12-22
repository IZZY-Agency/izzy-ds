import { mkdirSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanAndroid } from '../../../src/adapters/android/scan.js';
import { OUTPUT_DIR } from '../../../src/core/layout.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = (n: string) => path.join(import.meta.dirname, '../../fixtures/android', n);
const RES = 'android/app/src/main/res/values';
const KT = 'android/app/src/main/kotlin';
const EKT = 'app/src/main/kotlin';
const ERES = 'app/src/main/res';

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

  it('names light colour-scheme role arguments and lists dark ones as unsupported (A20)', async () => {
    const s = await scanAndroid(fixture('adopt-app'));
    const primary = s.values.filter((v) => v.name === 'primary');
    expect(primary.map((v) => [v.value, v.line])).toEqual([['#123456', 10]]);
    expect(s.values.some((v) => v.value === '#654321')).toBe(false);
    expect(s.unsupported).toContain(
      `${KT}/Theme.kt:16 primary (Color(0xFF654321)): dark appearance (darkColorScheme): the adoption proposal can't carry a value's appearance yet; not imported`,
    );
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

  it('A08: reads a whole Kotlin numeric token, sign and underscores included, or lists it as unsupported', async () => {
    const s = await scanAndroid(fixture('adopt-edge'));
    const signs = s.values.filter((v) => v.file === `${EKT}/Signs.kt`);
    expect(signs).toEqual([
      { type: 'dimension', value: '-8px', name: 'Neg', file: `${EKT}/Signs.kt`, line: 3 },
      { type: 'dimension', value: '1000px', name: 'Big', file: `${EKT}/Signs.kt`, line: 4 },
      { type: 'dimension', value: '-4px', file: `${EKT}/Signs.kt`, line: 5 },
      { type: 'dimension', value: '-2px', file: `${EKT}/Signs.kt`, line: 5 },
      { type: 'dimension', value: '3px', file: `${EKT}/Signs.kt`, line: 6 },
      { type: 'dimension', value: '0.5px', name: 'Half', file: `${EKT}/Signs.kt`, line: 8 },
    ]);
    expect(s.unsupported).toContain(`${EKT}/Signs.kt:7 0x10.dp: not a decimal literal; not imported`);
  });

  it('A19: imports the ARGB Color overloads only and lists a packed ULong or signed value as unsupported', async () => {
    const s = await scanAndroid(fixture('adopt-edge'));
    expect(s.values.filter((v) => v.file === `${EKT}/Packed.kt`)).toEqual([
      { type: 'color', value: '#112200', name: 'Wide', file: `${EKT}/Packed.kt`, line: 4 },
    ]);
    expect(s.unsupported).toContain(`${EKT}/Packed.kt:3 Color(0xFF112200UL): a ULong is a packed colour value, not ARGB; not imported`);
    expect(s.unsupported).toContain(`${EKT}/Packed.kt:5 Color(-0x1000000): a signed colour literal, not a plain 8-digit ARGB literal; not imported`);
  });

  it('A09: reads resources by element in any values file and lists references and unreadable values with a reason', async () => {
    const app = await scanAndroid(fixture('adopt-app'));
    expect(app.unsupported).toContain(`${RES}/colors.xml:6 alias_test_input (@color/izzy_bg): a reference to another resource, not a value; not imported`);
    const s = await scanAndroid(fixture('adopt-edge'));
    const theme = `${ERES}/values/theme.xml`;
    expect(s.values.filter((v) => v.file === theme)).toEqual([
      { type: 'color', value: '#102030', name: 'edge_single_test_input', file: theme, line: 3 },
      { type: 'color', value: '#405060', name: 'edge_item_test_input', file: theme, line: 6 },
    ]);
    expect(s.unsupported).toContain(`${theme}:4 edge_ref_test_input (@dimen/gap): a reference to another resource, not a value; not imported`);
    expect(s.unsupported).toContain(`${theme}:5 edge_bad_test_input (wide): not a dp, dip or sp dimension; not imported`);
    expect(s.unsupported).toContain(`${theme}:8 edge_attr_test_input (?attr/colorPrimary): a reference to another resource, not a value; not imported`);
    expect(s.unsupported).toContainEqual(expect.stringMatching(new RegExp(`^${ERES}/values/broken\\.xml:\\d+ not well-formed XML \\(.+\\); nothing in it read$`)));
    expect(s.values.some((v) => v.file === `${ERES}/values/broken.xml`)).toBe(false);
  });

  it('A20: lists values-night and other qualified alternates as unsupported, never merged with the base value', async () => {
    const s = await scanAndroid(fixture('adopt-edge'));
    expect(s.values.filter((v) => v.name === 'edge_bg_test_input')).toEqual([
      { type: 'color', value: '#f0f0f0', name: 'edge_bg_test_input', file: `${ERES}/values/colors.xml`, line: 3 },
    ]);
    expect(s.values.some((v) => v.file.includes('/values-'))).toBe(false);
    expect(s.unsupported).toContain(
      `${ERES}/values-night/colors.xml:3 edge_bg_test_input (#FF101010): dark appearance (values-night): the adoption proposal can't carry a value's appearance yet; not imported`,
    );
    expect(s.unsupported).toContain(
      `${ERES}/values-sw600dp/dimens.xml:3 edge_gap_test_input (24dp): qualifier sw600dp (values-sw600dp): the adoption proposal can't carry qualified alternates; not imported`,
    );
  });

  it('A21: reads detekt baselines at config/baseline.xml too, counts real CurrentIssues ID elements and reports an unreadable one', async () => {
    const app = await scanAndroid(fixture('adopt-app'));
    expect(app.markdown).toContain('detekt-baseline.xml (2 entries)'); // the <ID> in an XML comment is not counted
    const s = await scanAndroid(fixture('adopt-edge'));
    expect(s.markdown).toContain('- app/config/baseline.xml (1 entry)');
    expect(s.markdown).toMatch(/- Unreadable baseline: lib\/config\/baseline\.xml \(line \d+: .+\)/);
    expect(s.markdown).not.toContain('- lib/config/baseline.xml (');
  });

  it('leaves out what the kit writes: the generated tokens, the home mirror under .izzy-ds and the copied kit build', async () => {
    const dir = tempDir('izzy-android-scan-generated-');
    const put = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    // test inputs: one app value, and the same kind of value in every folder izzy-ds itself writes
    const kt = (name: string) => `package a\nimport androidx.compose.ui.graphics.Color\nval ${name} = Color(0xFF123456)\n`;
    const colors = '<resources>\n  <color name="kit_test_input">#123456</color>\n</resources>\n';
    put('android/app/src/main/kotlin/a/App.kt', kt('AppTestInput'));
    put(`${OUTPUT_DIR}/android/kotlin/agency/izzy/ds/generated/DsColor.kt`, kt('Generated'));
    put(`${OUTPUT_DIR}/android/res/values/colors.xml`, colors);
    put(`.izzy-ds/home/${OUTPUT_DIR}/android/kotlin/agency/izzy/ds/generated/DsColor.kt`, kt('Mirror'));
    put('.izzy-ds/android/plugin/src/main/kotlin/Kit.kt', kt('Kit'));
    put('.izzy-ds/android/build/generated/Gen.kt', kt('KitBuild'));
    put('.izzy-ds/cache/android/runs/x/Run.kt', kt('Run'));
    const s = await scanAndroid(dir);
    expect([...new Set(s.values.map((v) => v.file))]).toEqual(['android/app/src/main/kotlin/a/App.kt']);
  });
});
