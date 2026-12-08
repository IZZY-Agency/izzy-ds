import { mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RUN_ID,
  entryKey,
  galleryListSchema,
  plannedRunSchema,
  readRunFolder,
  renderUnitResultSchema,
  resultFile,
  screenshotFile,
  unitKey,
  type RenderUnitResult,
} from '../../../src/adapters/android/render-results.js';
import { tempDir } from '../../helpers/temp.js';

const FIXTURE = path.resolve(import.meta.dirname, '../../fixtures/android/rendered/example');
const EXAMPLE_RESULT = 'results/2dd75bcc82680353.json'; // Button / disabled / izzy.dark.rtl.largest.ar-XB
const readFixture = (rel: string): unknown => JSON.parse(readFileSync(path.join(FIXTURE, rel), 'utf8'));

// test input: a result for the run `r1`
const result = (over: Partial<RenderUnitResult> = {}): RenderUnitResult => ({
  version: 1,
  run: 'r1',
  engine: 'jvm',
  component: 'Button',
  state: 'default',
  matrixKey: 'izzy.dark.ltr.default.en',
  screenshot: { path: 'screenshots/Button/default/izzy.dark.ltr.default.en.png', roborazzi: { type: 'unchanged', diffPercentage: null, golden: null, actual: null, compare: null } },
  a11y: [],
  a11yCompleted: true,
  a11yChecksRun: 12,
  pseudoApplied: null,
  error: null,
  ...over,
});

// where the kit writes the result for an identity, below the run folder `run`
const at = (state = 'default', key = 'izzy.dark.ltr.default.en') => `run/${resultFile('Button', state, key)}`;

function put(root: string, rel: string, value: unknown) {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), typeof value === 'string' ? value : JSON.stringify(value));
}

describe('the result file format (the fixture Tasks 22 and 24 test their Kotlin against)', () => {
  it('the committed example files parse with the strict schemas', () => {
    expect(renderUnitResultSchema.safeParse(readFixture(EXAMPLE_RESULT)).success).toBe(true);
    expect(plannedRunSchema.safeParse(readFixture('planned-3f2b8c1e-0d4a-4c3e-9a51-2b7d6e8f9a10.json')).success).toBe(true);
    expect(galleryListSchema.safeParse(readFixture('gallery-3f2b8c1e-0d4a-4c3e-9a51-2b7d6e8f9a10.json')).success).toBe(true);
  });

  it('refuses an unknown version, an unknown key, a bad check name and a bad ATF type', () => {
    const ok = readFixture(EXAMPLE_RESULT) as Record<string, unknown>;
    expect(renderUnitResultSchema.safeParse({ ...ok, version: 2 }).success).toBe(false);
    expect(renderUnitResultSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ check: 'a b', type: 'ERROR', element: 'x', message: 'm' }] }).success).toBe(false);
    expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ check: 'X', type: 'FATAL', element: 'x', message: 'm' }] }).success).toBe(false);
    expect(renderUnitResultSchema.safeParse({ ...ok, screenshot: { path: 'a.png' } }).success).toBe(false);
    expect(plannedRunSchema.safeParse({ version: 1, run: 'r', engine: 'jvm', planned: [], more: true }).success).toBe(false);
  });

  it('run ids are letters, digits and dashes', () => {
    expect(RUN_ID.test('1765200000000-a1b2')).toBe(true);
    for (const bad of ['', '-x', 'a/b', 'a b', '..', 'a'.repeat(65)]) expect(RUN_ID.test(bad)).toBe(false);
  });
});

describe('readRunFolder', () => {
  it('reads results, planned entries and the gallery of this run', async () => {
    const root = tempDir('izzy-rr-');
    put(root, 'run/planned-a.json', { version: 1, run: 'r1', engine: 'jvm', planned: [{ component: 'Button', state: 'default', matrixKey: 'izzy.dark.ltr.default.en' }] });
    put(root, 'run/gallery-a.json', { version: 1, run: 'r1', entries: [{ component: 'Button', state: 'default' }] });
    put(root, at(), result());
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.problems).toEqual([]);
    expect([...read.results.keys()]).toEqual([unitKey('Button', 'default', 'izzy.dark.ltr.default.en')]);
    expect(read.planned).toEqual(new Set([unitKey('Button', 'default', 'izzy.dark.ltr.default.en')]));
    expect(read.gallery).toEqual(new Set([entryKey('Button', 'default')]));
  });

  it("a stale result of an earlier run in the same place is an error for its unit, never its answer", async () => {
    const root = tempDir('izzy-rr-');
    put(root, at(), result({ run: 'r0' }));
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.results.size).toBe(0);
    expect(read.unitProblems.get(unitKey('Button', 'default', 'izzy.dark.ltr.default.en'))?.[0]).toMatch(/run "r0", not this run "r1"/);
  });

  it('a file of this run is believed whatever its modification time: provenance is the run folder, not a clock (R12)', async () => {
    const root = tempDir('izzy-rr-');
    put(root, at(), result());
    const old = new Date(Date.now() - 3_600_000); // test input: a clock that stepped back, or a coarse timestamp
    utimesSync(path.join(root, at()), old, old);
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.results.size).toBe(1);
    expect(read.unitProblems.size).toBe(0);
  });

  it('a run folder that is a link is not read (R07)', async () => {
    const root = tempDir('izzy-rr-');
    put(root, `elsewhere/${resultFile('Button', 'default', 'izzy.dark.ltr.default.en')}`, result());
    symlinkSync(path.join(root, 'elsewhere'), path.join(root, 'run'));
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.results.size).toBe(0);
    expect(read.problems.join('\n')).toMatch(/is a link/);
  });

  it('a result that does not match the schema is an error for the unit it names; an unreadable one for the run', async () => {
    const root = tempDir('izzy-rr-');
    put(root, at(), { ...result(), version: 2 });
    put(root, 'run/results/0123456789abcdef.json', '{ not json');
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.results.size).toBe(0);
    expect(read.unitProblems.get(unitKey('Button', 'default', 'izzy.dark.ltr.default.en'))?.[0]).toMatch(/results\/[0-9a-f]{16}\.json.*not an izzy-ds render result/);
    expect(read.problems.join('\n')).toMatch(/0123456789abcdef\.json.*not valid JSON/);
  });

  it('two results for one unit, another engine, a planned file of another run, a link: each is reported', async () => {
    const root = tempDir('izzy-rr-');
    put(root, at(), result());
    put(root, 'run/results/b/c.json', result());
    put(root, at('disabled'), result({ state: 'disabled', engine: 'emulator' }));
    put(root, 'run/planned-x.json', { version: 1, run: 'r0', engine: 'jvm', planned: [] });
    put(root, 'outside.json', result({ state: 'focused' }));
    symlinkSync(path.join(root, 'outside.json'), path.join(root, 'run/results/e.json'));
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.results.size).toBe(0);
    expect(read.unitProblems.get(unitKey('Button', 'default', 'izzy.dark.ltr.default.en'))?.join('\n')).toMatch(/results\/b\/c\.json.*not where the kit writes/);
    expect(read.unitProblems.get(unitKey('Button', 'disabled', 'izzy.dark.ltr.default.en'))?.join('\n')).toMatch(/engine "emulator"/);
    expect(read.problems.join('\n')).toMatch(/planned-x\.json.*run "r0"/);
    expect(read.problems.join('\n')).toMatch(/e\.json.*link/);
    expect(read.planned).toBeNull();
  });

  it('a result is found only at results/<hash of its identity>.json; the identity is read from the JSON (R18)', async () => {
    const root = tempDir('izzy-rr-');
    // test inputs: two identities that differ only in case, and one too long for a file name
    const long = 'S'.repeat(400);
    put(root, `run/${resultFile('Button', 'default', 'k')}`, result({ matrixKey: 'k' }));
    put(root, `run/${resultFile('BUTTON', 'default', 'k')}`, result({ component: 'BUTTON', matrixKey: 'k' }));
    put(root, `run/${resultFile('Button', long, 'k')}`, result({ state: long, matrixKey: 'k' }));
    put(root, 'run/results/Button.focused.k.json', result({ state: 'focused', matrixKey: 'k' })); // the old naming
    put(root, `run/${resultFile('Button', 'pressed', 'k')}`, result({ state: 'hovered', matrixKey: 'k' })); // another identity's name
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect([...read.results.keys()].sort()).toEqual([unitKey('BUTTON', 'default', 'k'), unitKey('Button', 'default', 'k'), unitKey('Button', long, 'k')].sort());
    expect(read.unitProblems.get(unitKey('Button', 'focused', 'k'))?.join('\n')).toMatch(/not where the kit writes.*results\/[0-9a-f]{16}\.json/);
    expect(read.unitProblems.get(unitKey('Button', 'hovered', 'k'))?.join('\n')).toMatch(/not where the kit writes/);
    expect(read.problems).toEqual([]);
  });

  it('the file name rule: 16 lowercase hex digits of SHA-256 over the NUL-joined UTF-8 identity', () => {
    // the value Tasks 22 and 24 must reproduce in Kotlin (also the example fixture's name)
    expect(resultFile('Button', 'disabled', 'izzy.dark.rtl.largest.ar-XB')).toBe(EXAMPLE_RESULT);
    expect(resultFile('Button', 'default', 'k')).not.toBe(resultFile('BUTTON', 'default', 'k'));
    // NUL can't be in an identity: the join would be ambiguous
    expect(renderUnitResultSchema.safeParse({ ...result(), state: 'b\u0000c' }).success).toBe(false);
  });

  it('a missing folder reads as nothing written', async () => {
    const root = tempDir('izzy-rr-');
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.written).toBe(false);
    expect(read.results.size).toBe(0);
  });
});

describe('screenshotFile', () => {
  it('accepts a PNG inside the run folder', async () => {
    const root = tempDir('izzy-rr-');
    mkdirSync(path.join(root, 'run/shots'), { recursive: true });
    writeFileSync(path.join(root, 'run/shots/a.png'), readFileSync(path.join(FIXTURE, 'capture.png')));
    expect(await screenshotFile(root, 'run', 'shots/a.png')).toEqual({ ok: true, file: 'shots/a.png' });
  });

  it('refuses a path outside, a link that leaves, a missing file and a non-PNG', async () => {
    const root = tempDir('izzy-rr-');
    put(root, 'outside.png', 'png');
    put(root, 'run/x.txt', 'x');
    mkdirSync(path.join(root, 'run/shots'), { recursive: true });
    symlinkSync(path.join(root, 'outside.png'), path.join(root, 'run/shots/link.png'));
    expect(await screenshotFile(root, 'run', '../outside.png')).toMatchObject({ ok: false, detail: expect.stringMatching(/outside the run folder/) });
    expect(await screenshotFile(root, 'run', path.join(root, 'outside.png'))).toMatchObject({ ok: false, detail: expect.stringMatching(/outside the run folder/) });
    expect(await screenshotFile(root, 'run', 'shots/link.png')).toMatchObject({ ok: false, detail: expect.stringMatching(/outside the run folder/) });
    expect(await screenshotFile(root, 'run', 'shots/none.png')).toMatchObject({ ok: false, detail: expect.stringMatching(/missing/) });
    expect(await screenshotFile(root, 'run', 'x.txt')).toMatchObject({ ok: false, detail: expect.stringMatching(/not a \.png/) });
  });
});
