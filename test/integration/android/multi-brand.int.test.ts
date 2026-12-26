// Two brands and a high-contrast appearance, rendered (Plan 6 Task 23): the fixture test/fixtures/android/multi-brand
// (a test input: two invented palettes, one Swatch) is copied to a temp folder, given the kit as the install creates it,
// built with the built CLI, and rendered by its own Gradle build. The captures prove that the brand and the appearance
// reach the pixels through the generated theme bridge; `izzy-ds check` proves that the judge reads each under its key.
// It needs the built CLI (npm run build) and the Android tooling (a JDK 21 in JAVA_HOME, the SDK in ANDROID_HOME) and
// takes minutes, so it runs only with IZZY_DS_ANDROID_INTEGRATION=1. No golden is recorded: every run only compares (the
// last test lays two captures into the temporary copy as goldens).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { notRunDoesNotApply, notRunNotAvailable } from '../../../src/adapters/android/atf-not-run.js';
import { androidInstallSteps } from '../../../src/adapters/android/install.js';
import { renderUnitResultSchema, resultFile, type RenderUnitResult } from '../../../src/adapters/android/render-results.js';
import { parseRenderedUnitId } from '../../../src/check/units.js';
import type { CheckReport } from '../../../src/check/report.js';
import { loadConfig } from '../../../src/core/config.js';
import { applyFileSteps, KIT_DIR } from '../../adapters/android/install-helpers.js';
import { runWithin } from '../../helpers/run-within.js';
import { tempDir } from '../../helpers/temp.js';

const REPO = path.join(import.meta.dirname, '../../..');
const FIXTURE = path.join(REPO, 'test/fixtures/android/multi-brand');
const WRAPPER = path.join(REPO, 'examples/izzy/android');
const CLI = path.join(REPO, 'dist/cli/index.js');
const RENDERED = '.izzy-ds/cache/android/rendered';
const RUN = 'mb';

const BRANDS = ['alpha', 'beta'];
const APPEARANCES = ['light', 'dark', 'high-contrast'];
// the matrix's rows for one brand and appearance, with English as the only locale
const ROWS = ['ltr.default.en', 'ltr.largest.en', 'rtl.default.ar-XB', 'rtl.largest.ar-XB', 'ltr.default.en-XA'];
const KEYS = BRANDS.flatMap((b) => APPEARANCES.flatMap((a) => ROWS.map((r) => `${b}.${a}.${r}`)));
const PLAIN = 'ltr.default.en';

interface Image { width: number; height: number; rgb: string[] } // one '#rrggbb' per pixel

/** An 8-bit RGB or RGBA PNG without interlacing, which is what Roborazzi writes; anything else throws. */
function decodePng(file: string): Image {
  const png = readFileSync(file);
  const idat: Buffer[] = [];
  let width = 0;
  let height = 0;
  let channels = 0;
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : data[9] === 2 ? 3 : 0;
      if (data[8] !== 8 || channels === 0 || data[12] !== 0) throw new Error(`${file}: not an 8-bit RGB(A) PNG without interlacing`);
    } else if (type === 'IDAT') idat.push(data);
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]!;
    if (filter > 4) throw new Error(`${file}: unknown PNG filter ${filter}`);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[y * stride + x - channels]! : 0;
      const up = y > 0 ? out[(y - 1) * stride + x]! : 0;
      const corner = y > 0 && x >= channels ? out[(y - 1) * stride + x - channels]! : 0;
      const p = left + up - corner;
      const [dl, du, dc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter]!;
      out[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + predicted) & 0xff;
    }
  }
  const rgb = Array.from({ length: width * height }, (_, i) => `#${out.toString('hex', i * channels, i * channels + 3)}`);
  return { width, height, rgb };
}

/** The colour most pixels have, and its share. */
function dominant(image: Image): { colour: string; share: number } {
  const counts = new Map<string, number>();
  for (const c of image.rgb) counts.set(c, (counts.get(c) ?? 0) + 1);
  const [colour, n] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
  return { colour, share: n / image.rgb.length };
}

/** The share of pixels whose colour differs between two captures of one size. */
function differing(a: Image, b: Image): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  return a.rgb.filter((c, i) => c !== b.rgb[i]).length / a.rgb.length;
}

describe.runIf(process.env['IZZY_DS_ANDROID_INTEGRATION'] === '1')('two brands and high contrast on the multi-brand fixture', () => {
  let root = '';
  const results = new Map<string, RenderUnitResult>();
  const png = (key: string) => path.join(root, RENDERED, RUN, results.get(key)!.screenshot!.path);

  // the check's own exit code says what it found, which each test reads from the report
  const check = () => runWithin(process.execPath, [CLI, 'check', '--platform', 'android', '--stage', 'rendered', '--tier', 'nightly', '--json'],
    { cwd: root, timeoutMs: 18 * 60_000, env: { ...process.env, CI: '' }, codes: [0, 1, 2] });

  beforeAll(async () => {
    root = tempDir('izzy-ds-multi-brand-');
    cpSync(FIXTURE, root, { recursive: true });
    for (const f of ['gradlew', 'gradle/wrapper']) cpSync(path.join(WRAPPER, f), path.join(root, 'android', f), { recursive: true });
    const config = await loadConfig(root);
    const steps = await androidInstallSteps({ root, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, KIT_DIR);
    applyFileSteps(root, steps.filter((s) => s.kind === 'create'));

    await runWithin(process.execPath, [CLI, 'build'], { cwd: root, timeoutMs: 2 * 60_000 });

    // no -Pizzyds.record: the results alone are read here, not the run record
    await runWithin(path.join(root, 'android/gradlew'), [
      '-p', path.join(root, 'android'), '--no-daemon', '--console=plain', ':app:compareRoborazziDebug',
      '-Pizzyds.tier=nightly', `-Pizzyds.run=${RUN}`, '-Pizzyds.a11y=jvm', `-Pizzyds.out=${path.join(root, RENDERED)}`,
    ], { cwd: root, timeoutMs: 17 * 60_000 });
    const dir = path.join(root, RENDERED, RUN, 'results');
    for (const f of readdirSync(dir)) {
      const result = renderUnitResultSchema.parse(JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
      expect(`results/${f}`).toBe(resultFile(result.component, result.state, result.matrixKey));
      results.set(result.matrixKey, result);
    }
  }, 20 * 60_000);

  it('renders the Swatch in every brand, appearance and row of the matrix, without an error', () => {
    expect([...results.keys()].sort()).toEqual([...KEYS].sort());
    for (const [key, r] of results) {
      expect(r, key).toMatchObject({ run: RUN, engine: 'jvm', component: 'Swatch', state: 'default', error: null, a11yCompleted: true });
      expect(r.screenshot, key).not.toBeNull();
    }
  });

  it("paints each brand and appearance on its own surface colour, the token's", () => {
    const seen: Record<string, string> = {};
    const wanted: Record<string, string> = {};
    for (const brand of BRANDS) {
      const palette = JSON.parse(readFileSync(path.join(root, `tokens/brands/${brand}.tokens.json`), 'utf8')) as {
        palette: { surface: Record<string, { $value: { hex: string } }> };
      };
      for (const appearance of APPEARANCES) {
        const key = `${brand}.${appearance}`;
        const { colour, share } = dominant(decodePng(png(`${key}.${PLAIN}`)));
        seen[key] = colour;
        wanted[key] = palette.palette.surface[appearance]!.$value.hex;
        expect(share, key).toBeGreaterThan(0.5);
      }
    }
    expect(seen).toEqual(wanted);
    expect(new Set(Object.values(wanted)).size).toBe(BRANDS.length * APPEARANCES.length);
  });

  it.each([
    ['the brand (light)', 'alpha.light', 'beta.light'],
    ['the brand (dark)', 'alpha.dark', 'beta.dark'],
    ['the brand (high contrast)', 'alpha.high-contrast', 'beta.high-contrast'],
    ['the appearance (alpha)', 'alpha.light', 'alpha.dark'],
    ['the appearance (beta)', 'beta.light', 'beta.dark'],
    ['the contrast (alpha)', 'alpha.light', 'alpha.high-contrast'],
    ['the contrast (beta)', 'beta.light', 'beta.high-contrast'],
  ])('%s changes the pixels: %s against %s', (_, a, b) => {
    const [one, two] = [png(`${a}.${PLAIN}`), png(`${b}.${PLAIN}`)];
    expect(readFileSync(one).equals(readFileSync(two))).toBe(false);
    const share = differing(decodePng(one), decodePng(two));
    console.log(`${a} against ${b}: ${(share * 100).toFixed(1)}% of the pixels differ`);
    expect(share).toBeGreaterThan(0.5);
  });

  it('has no ERROR and no WARNING from the accessibility framework, and no unexplained NOT_RUN', () => {
    const found = [...results].flatMap(([key, r]) => (r.a11y ?? [])
      .filter((a) => a.type === 'ERROR' || a.type === 'WARNING' || (a.type === 'NOT_RUN' && !notRunDoesNotApply(a) && notRunNotAvailable(a) === null))
      .map((a) => `${key}: ${a.type} ${a.check} ${a.id} at ${a.element}: ${a.message}`));
    expect(found).toEqual([]);
  });

  it('is read by izzy-ds check under the key of each brand and appearance', async () => {
    // CI is emptied: the stage judges the JVM results only outside CI, and a CI job runs this test too
    const checked = await check();
    const report = JSON.parse(checked.stdout) as CheckReport;
    const units = report.results.filter((u) => u.scope === 'android' && u.stage === 'rendered');
    const read = units.map((u) => {
      const parsed = parseRenderedUnitId(u.unit);
      expect(parsed, `${u.unit}: ${u.detail}`).not.toBeNull();
      expect(parsed).toMatchObject({ platform: 'android', component: 'Swatch', state: 'default' });
      return { key: parsed!.configKey, check: parsed!.check, outcome: u.outcome, requires: u.requires, detail: u.detail };
    });
    const keysOf = (check: string) => read.filter((u) => u.check === check).map((u) => u.key.split(',').join('.')).sort();
    expect(keysOf('screenshot')).toEqual([...KEYS].sort());
    expect(keysOf('a11y')).toEqual([...KEYS].sort());
    // the contrast of the text is measured and judged here as in CI: the kit's numbers reach the unit
    expect(keysOf('contrast')).toEqual([...KEYS].sort());
    expect(read.filter((u) => u.check === 'contrast' && (u.outcome !== 'pass' || !/^\d+ texts? measured, the lowest contrast is /.test(u.detail ?? ''))).map((u) => `${u.key}: ${u.outcome}: ${u.detail}`)).toEqual([]);
    // a developer's machine: the local result is told, the verdict waits for CI (no golden is kept for a test input)
    const local = { screenshot: /^local preview: no golden$/, a11y: /^local JVM ATF: no issues/ } as const;
    const wrong = read
      .filter((u) => u.check !== 'contrast')
      .filter((u) => u.outcome !== 'not-run' || u.requires !== 'ci-environment' || !local[u.check as keyof typeof local].test(u.detail ?? ''))
      .map((u) => `${u.key}#${u.check}: ${u.outcome}: ${u.detail}`);
    expect(wrong).toEqual([]);
  }, 20 * 60_000);

  it('a changed capture: check tells the share of pixels that differ and names pictures that are there after it', async () => {
    // goldens in this temporary copy only: one unit's own capture, and for another the capture of a different appearance
    const golden = (key: string) => path.join(root, 'android/app/src/test/screenshots/Swatch/default', `${key}.png`);
    const [same, changed, other] = [`beta.light.${PLAIN}`, `alpha.light.${PLAIN}`, `alpha.dark.${PLAIN}`];
    mkdirSync(path.dirname(golden(same)), { recursive: true });
    cpSync(png(same), golden(same));
    cpSync(png(other), golden(changed));
    const before = readFileSync(golden(changed));

    const checked = await check();
    const report = JSON.parse(checked.stdout) as CheckReport;
    const detail = (key: string) => report.results.find((u) => {
      const parsed = parseRenderedUnitId(u.unit);
      return parsed !== null && parsed.check === 'screenshot' && parsed.configKey.split(',').join('.') === key;
    })?.detail;
    expect(detail(same)).toBe('local preview: unchanged');
    const kept = `.izzy-ds/cache/android/run/failed-snapshots/Swatch/default/${changed}`;
    const told = /^local preview: changed ([0-9.]+)% \(this run: (\S+); side by side: (\S+)\)$/.exec(detail(changed) ?? '');
    expect(told, detail(changed)).not.toBeNull();
    expect(told!.slice(2)).toEqual([`${kept}_actual.png`, `${kept}_compare.png`]);
    // Roborazzi lets a colour distance of 0.007 pass as equal, so its share may be a little under the strict one
    const share = differing(decodePng(png(changed)), decodePng(png(other))) * 100;
    console.log(`changed golden: check says ${told![1]}%, the pixels say ${share.toFixed(4)}%`);
    expect(Number(told![1])).toBeGreaterThan(share - 1);
    expect(Number(told![1])).toBeLessThan(share + 0.001);

    expect(decodePng(path.join(root, `${kept}_actual.png`))).toEqual(decodePng(png(changed)));
    expect(existsSync(path.join(root, `${kept}_compare.png`))).toBe(true);
    // nothing of the compare outside the run's folder but the kept pictures, and the goldens as they were
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /_(actual|compare)\.(png|json)$/.test(f) && !f.startsWith(`${RENDERED}/${RUN}/`));
    expect(files.sort()).toEqual([`${kept}_actual.png`, `${kept}_compare.png`]);
    expect(readdirSync(path.dirname(golden(same))).sort()).toEqual([`${changed}.png`, `${same}.png`]);
    expect(readFileSync(golden(changed)).equals(before)).toBe(true);
  }, 20 * 60_000);
});
