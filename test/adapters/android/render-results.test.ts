import { NAMELESS_ELEMENT } from './atf-fixtures.js';
import { chmodSync, mkdirSync, readFileSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RUN_ID,
  MAX_TEXT,
  MAX_TEXTS,
  RUN_LIMITS,
  ReadBudget,
  entryKey,
  galleryListSchema,
  notPng,
  plannedRunSchema,
  readModuleRecord,
  readRunFolder,
  renderUnitResultSchema,
  reportedRepoFile,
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
    expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ check: 'a b', type: 'ERROR', id: 3, element: 'x', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'm' }] }).success).toBe(false);
    expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ check: 'X', type: 'FATAL', id: 3, element: 'x', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'm' }] }).success).toBe(false);
  });

  it("requires ATF's result id on every a11y entry: an integer of 0 or more", () => {
    const ok = readFixture(EXAMPLE_RESULT) as Record<string, unknown>;
    const entry = { check: 'TouchTargetSizeCheck', type: 'NOT_RUN', element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'm' }; // test input
    expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, id: 0 }] }).success).toBe(true);
    for (const id of [undefined, -1, 1.5, '1', null]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, id }] }).success, String(id)).toBe(false);
    }
    expect(renderUnitResultSchema.safeParse({ ...ok, screenshot: { path: 'a.png' } }).success).toBe(false);
    expect(plannedRunSchema.safeParse({ version: 1, run: 'r', engine: 'jvm', planned: [], more: true }).success).toBe(false);
  });

  it('requires on every a11y entry whether its element or an ancestor of it is not enabled: a boolean', () => {
    const ok = readFixture(EXAMPLE_RESULT) as Record<string, unknown>;
    const entry = { check: 'TextContrastCheck', type: 'WARNING', id: 11, element: 'class:android.view.View#5', message: 'm' }; // test input
    for (const v of [true, false]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementOrAncestorNotEnabled: v, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT }] }).success, String(v)).toBe(true);
    }
    for (const v of [undefined, null, 'true', 0]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementOrAncestorNotEnabled: v, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT }] }).success, String(v)).toBe(false);
    }
  });

  it('requires on every a11y entry whether its element is against a scrollable edge: a boolean', () => {
    const ok = readFixture(EXAMPLE_RESULT) as Record<string, unknown>;
    const entry = { check: 'TouchTargetSizeCheck', type: 'NOT_RUN', id: 4, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'm' }; // test input
    for (const v of [true, false]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementAgainstScrollableEdge: v }] }).success, String(v)).toBe(true);
    }
    for (const v of [undefined, null, 'true', 0]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementAgainstScrollableEdge: v }] }).success, String(v)).toBe(false);
    }
  });

  it("requires on every a11y entry the element's full size in whole dp and whether it is cut, or null", () => {
    const ok = readFixture(EXAMPLE_RESULT) as Record<string, unknown>;
    const entry = { check: 'TouchTargetSizeCheck', type: 'NOT_RUN', id: 4, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: true, message: 'm', ...NAMELESS_ELEMENT }; // test input
    for (const v of [null, { width: 101, height: 48, cut: true }, { width: 0, height: 0, cut: false }]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementFullSize: v }] }).success, JSON.stringify(v)).toBe(true);
    }
    for (const v of [undefined, true, {}, { width: 101, height: 48 }, { width: 101, cut: true }, { width: -1, height: 48, cut: true }, { width: 1.5, height: 48, cut: true }, { width: 101, height: 48, cut: true, more: 1 }]) {
      expect(renderUnitResultSchema.safeParse({ ...ok, a11y: [{ ...entry, elementFullSize: v }] }).success, JSON.stringify(v)).toBe(false);
    }
  });

  it('reads what the kit measured of the text, and its absence, which is an older kit, apart from null, which is not measured', () => {
    // test input
    const text = { text: 'Pay', element: 'Button at 44,120 (264x132 px)', window: 1, inactive: false, sizeSp: 14, bold: false, weightKnown: false, foreground: '#777777', background: '#ffffff', ratio: 4.478089453577214 };
    const textContrast = { texts: [text], notVerified: [{ text: 'Go', element: 'none', window: 2, reason: 'emoji', detail: 'test input' }], strayPixels: 0, elements: [{ text: 'Pay', count: 2, measured: 1 }, { text: 'Go', count: 1, measured: 1, digest: 'sha256:' + 'a'.repeat(64), outlined: 1.5 }], behindDim: 3, problem: null };
    expect(renderUnitResultSchema.parse(result({ textContrast })).textContrast).toEqual(textContrast);
    for (const outlinedRatio of [null, 21]) expect(renderUnitResultSchema.parse(result({ textContrast: { ...textContrast, texts: [{ ...text, outlinedRatio }] } })).textContrast!.texts[0]!.outlinedRatio).toBe(outlinedRatio);
    expect(renderUnitResultSchema.parse(result({ textContrast: null })).textContrast).toBeNull();
    expect(renderUnitResultSchema.parse(result()).textContrast).toBeUndefined();
    for (const wrong of [{ ...text, ratio: 0.9 }, { ...text, ratio: 21.5 }, { ...text, foreground: 'grey' }, { ...text, window: 0 }, { ...text, outlinedRatio: 0.5 }, { ...text, outlinedRatio: '4' }, { ...text, more: 1 }]) {
      expect(renderUnitResultSchema.safeParse(result({ textContrast: { ...textContrast, texts: [wrong as typeof text] } })).success).toBe(false);
    }
  });

  it('takes no more texts, and no longer ones, than the kit writes', () => {
    // test input
    const text = { text: 'x'.repeat(201), element: 'text at 1,2 (3x4 px)', window: 1, inactive: false, sizeSp: 14, bold: false, weightKnown: false, foreground: '#777777', background: '#ffffff', ratio: 4.5 };
    const gap = { text: 'Go', element: 'none', window: 1, reason: 'emoji', detail: 'test input' };
    const said = { text: 'Go', count: 1, measured: 1 };
    const of = (over: object) => renderUnitResultSchema.safeParse(result({ textContrast: { texts: [], notVerified: [], strayPixels: 0, elements: [], behindDim: 0, problem: null, ...over } })).success;
    for (const [key, one] of [['texts', text], ['notVerified', gap], ['elements', said]] as const) {
      expect(of({ [key]: Array.from({ length: MAX_TEXTS }, () => one) }), key).toBe(true);
      expect(of({ [key]: Array.from({ length: MAX_TEXTS + 1 }, () => one) }), key).toBe(false);
      expect(of({ [key]: [{ ...one, text: 'x'.repeat(MAX_TEXT + 2) }] }), key).toBe(false);
      expect(of({ [key]: [{ ...one, text: `${'x'.repeat(MAX_TEXT)}\u{1F389}` }] }), key).toBe(true); // the cut splits no character
      expect(of({ [key]: [{ ...one, text: `${'x'.repeat(MAX_TEXT + 1)}\u{1F389}` }] }), key).toBe(false);
    }
    expect(of({ notVerified: [{ ...gap, detail: 'x'.repeat(2001) }] })).toBe(false);
    expect(of({ problem: 'x'.repeat(2001) })).toBe(false);
    expect(of({ elements: [{ ...said, digest: 'a'.repeat(64) }] })).toBe(false);
    expect(of({ elements: [{ ...said, outlined: null }] })).toBe(true);
    expect(of({ elements: [{ ...said, outlined: 0.5 }] })).toBe(false);
  });

  it('holds the limits the kit writes by', () => {
    const kit = (file: string) => readFileSync(path.join(import.meta.dirname, '../../../native/android/kit/sources', file), 'utf8');
    expect(Number(/const val MAX_TEXT = (\d+)/.exec(kit('shared/kotlin/agency/izzy/ds/kit/RenderModel.kt'))?.[1])).toBe(MAX_TEXT);
    expect(Number(/const val MAX_RUNS = ([\d_]+)/.exec(kit('test/kotlin/agency/izzy/ds/kit/TextContrastMeasure.kt'))?.[1]?.replace('_', ''))).toBe(MAX_TEXTS);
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

  it("an element's name and how many have it: read as the kit gives it, refused when malformed (#173)", async () => {
    // test input: a named element with a place, unless `name` says otherwise
    const NAMED = { ...NAMELESS_ELEMENT, elementKind: 'name' as const, element: 'ds.open', elementName: { name: 'ds.open', count: 1 }, elementPlace: 1 };
    const read = async (name: object) => {
      const root = tempDir('izzy-rr-');
      const a11y = [{ check: 'TouchTargetSizeCheck', type: 'ERROR' as const, id: 3, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMED, message: 'test input', ...name }];
      put(root, at(), JSON.stringify(result({ a11y, a11yCompleted: true, a11yChecksRun: 13 })));
      return [...(await readRunFolder(root, 'run', 'r1', 'jvm')).results.values()][0]?.a11y?.[0];
    };
    for (const name of [{ elementName: { name: 'ds.open', count: 2 } }, { elementKind: 'class', element: 'class:a.B#5', elementName: null, elementPlace: null }]) expect(await read(name)).toEqual(expect.objectContaining(name));
    for (const elementName of ['ds.open', { name: 'ds.open' }, { name: 'ds.open', count: -1 }, { name: 'ds.open', count: 1.5 }, { name: 'ds.open', count: 1, x: 1 }]) expect(await read({ elementName })).toBeUndefined();
    // review 1 of #212, finding 10: the kit's numbers are Kotlin's Int, and a place is counted from 1
    for (const whole of [{ elementName: { name: 'ds.open', count: 2147483647 } }, { elementName: { name: 'ds.open', count: 2147483647 }, elementPlace: 2147483647 }, { elementPlace: 1 }]) expect(await read(whole)).toEqual(expect.objectContaining(whole));
    for (const bad of [{ elementName: { name: 'ds.open', count: 4294967297 } }, { elementPlace: 4294967297 }, { elementPlace: 0 }, { elementPlace: 1.5 }, { elementPlace: '2' }]) expect(await read(bad)).toBeUndefined();
    // review 2 of #212, finding 5: where the counted name is the printed one, its count covers every place of it
    const row = (elementPlace: number, over: object = {}) => ({ element: 'row', elementName: { name: 'row', count: 2 }, elementPlace, elementWindow: 1, ...over });
    expect(await read(row(2))).toEqual(expect.objectContaining(row(2)));
    for (const bad of [row(3), row(2147483647), row(3, { elementWindow: 2 })]) expect(await read(bad)).toBeUndefined();
    // issue #214: the window and why an element has no place are fields, and the printed name is the element's own
    // the four keys that came with it, `elementKind`, `elementWindow`, `elementUnplaced` and `elementId`, are there together, beside the name
    // and the place; an element without a place says why or has no name of its own; a result on no element has none of it
    const whole = { elementKind: 'name', elementName: { name: 'row', count: 2 }, elementPlace: 2, elementWindow: 2, elementUnplaced: null, elementId: 7, element: 'row' };
    const none = { elementKind: 'none', element: 'none', elementName: null, elementPlace: null, elementUnplaced: null, elementId: null };
    const classed = { elementKind: 'class', element: 'class:a.B#7', elementName: null, elementPlace: null, elementUnplaced: null, elementId: 7 };
    for (const good of [whole, { ...whole, element: 'window 2: row', elementName: { name: 'window 2: row', count: 9 }, elementPlace: 9 }, { ...whole, elementPlace: null, elementUnplaced: 'virtual' }, ...['element-changed', 'tree-changed', 'tree-unread', 'windows-changed'].map((elementUnplaced) => ({ ...whole, elementPlace: null, elementUnplaced })), { ...whole, elementId: 0 }, none, classed, { ...classed, elementUnplaced: 'element-changed' }, { ...none, check: 'WindowNotRead', type: 'NOT_RUN', element: 'window 3', elementWindow: 3 }]) {
      expect(await read(good)).toEqual(expect.objectContaining(good));
    }
    const missing = ['elementKind', 'elementWindow', 'elementUnplaced', 'elementId', 'elementPlace', 'elementName'].map((k) => ({ ...whole, [k]: undefined })); // JSON leaves them out
    // review 2 of #233, finding 5: what goes with each kind
    const shapes = [
      { ...whole, elementKind: 'tag' }, { ...whole, elementKind: null }, { ...whole, elementKind: 1 }, { ...whole, elementKind: 'class' }, { ...whole, elementKind: 'none' },
      { ...whole, elementName: null }, { ...whole, elementPlace: null }, { ...whole, elementName: null, elementPlace: null }, { ...whole, elementId: null },
      { ...whole, elementName: null, elementPlace: null, elementId: null },
      { ...classed, elementKind: 'name' }, { ...classed, elementId: 8 }, { ...classed, elementId: null }, { ...classed, element: 'row' }, { ...classed, elementPlace: 1 }, { ...classed, elementUnplaced: 'virtual' },
      { ...classed, elementName: { name: 'a tag', count: 1 } }, // issue #235: an element with a tag is printed by it
      { ...none, element: 'row' }, { ...none, elementId: 7 }, { ...none, element: 'window 3', elementWindow: 3 }, { ...none, check: 'WindowNotRead', element: 'window 3' },
    ];
    for (const bad of [...missing, ...shapes, { ...none, elementUnplaced: 'virtual' }, { ...none, elementPlace: 1 }, { ...none, elementName: { name: 'row', count: 1 } }, { ...whole, elementId: -1 }, { ...whole, elementId: 1.5 }, { ...whole, elementId: '7' }, { ...whole, elementPlace: 3 }, { ...whole, elementUnplaced: 'virtual' }, { ...whole, elementPlace: null, elementUnplaced: 'other' }, { ...whole, elementWindow: 0 }, { ...whole, elementWindow: 1.5 }, { ...whole, elementWindow: null }, { ...whole, elementWindow: 4294967297 }]) expect(await read(bad), JSON.stringify(bad)).toBeUndefined();
    // what the unit then says, as its error
    const root = tempDir('izzy-rr-');
    put(root, at(), JSON.stringify(result({ a11y: [{ check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMED, message: 'test input', ...row(3) }], a11yCompleted: true, a11yChecksRun: 13 })));
    expect([...(await readRunFolder(root, 'run', 'r1', 'jvm')).unitProblems.values()]).toEqual([[
      expect.stringContaining('not an izzy-ds render result of version 1 (a11y.0.elementPlace: a place larger than the count of elements with that name)'),
    ]]);
    // review 1 of #248, finding 5: the label and the name are one, so another name beside the label is no kit's row of today
    for (const other of ['tag', 'ro', 'row (1)', '']) expect(await read(row(1, { elementName: { name: other, count: 2 } })), other).toBeUndefined();
    // review 2 of #248, finding 2: the count has the element itself in it, placed or not
    for (const elementUnplaced of [null, 'virtual', 'tree-changed']) {
      const counted = (count: number) => ({ element: 'row', elementName: { name: 'row', count }, elementPlace: elementUnplaced === null ? 1 : null, elementUnplaced });
      expect(await read(counted(1))).toEqual(expect.objectContaining(counted(1)));
      expect(await read(counted(0))).toBeUndefined();
    }
    // the name is cut to 201 characters, the label is not, and an overlong name does not lose the finding: no exception can use
    // it (exception-rules.test.ts). A pair of surrogates that the cut divides leaves a "?" in the file's UTF-8
    const long = (label: string, name: string, over: object = {}) => ({ element: label, elementName: { name, count: 1 }, ...over });
    for (const good of [long('x'.repeat(5000), 'x'.repeat(201)), long('x'.repeat(201), 'x'.repeat(201)), long(`${'x'.repeat(200)}\u{1F600}y`, `${'x'.repeat(200)}?`)]) {
      expect(await read(good)).toEqual(expect.objectContaining(good));
    }
    for (const bad of [long('x'.repeat(5000), 'x'.repeat(5000)), long('x'.repeat(5000), 'x'.repeat(200)), long(`${'x'.repeat(201)}y`, `${'x'.repeat(200)}?`), long('x'.repeat(5000), 'x'.repeat(201), { elementPlace: 2 })]) {
      expect(await read(bad)).toBeUndefined();
    }
  });

  // review 1 of #233, findings 4 and 5. test input: a result as the kit of before #214 wrote it
  it('a result of an older kit is not read, and the read says so; one of another run, or with some of the keys, says nothing of the kit', async () => {
    const old = { check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'window 2: row', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, elementName: { name: 'row', count: 1 }, elementPlace: 1, message: 'test input' };
    const read = async (a11y: object[], over: object = {}) => {
      const root = tempDir('izzy-rr-');
      put(root, at(), JSON.stringify({ ...result({ a11yCompleted: true, a11yChecksRun: 13 }), a11y, ...over }));
      const { olderKit, results, unitProblems } = await readRunFolder(root, 'run', 'r1', 'jvm');
      return [olderKit, results.size, unitProblems.size];
    };
    expect(await read([old])).toEqual([true, 0, 0]);
    expect(await read([{ ...old, ...NAMELESS_ELEMENT, element: 'class:a.B#5' }])).toEqual([false, 1, 0]);
    // issue #235: the kit before it printed a tagged element of a preview by its class, beside its name
    const byClass = { ...old, ...NAMELESS_ELEMENT, element: 'class:a.B#5', elementName: { name: 'row', count: 1 } };
    expect(await read([byClass])).toEqual([true, 0, 0]);
    expect(await read([byClass], { run: 'r0' })).toEqual([false, 0, 1]);
    // review 1 of #248, finding 5: that form exactly, as that kit wrote it; any other a kit of today can't write is this file's alone
    expect(await read([{ ...byClass, elementUnplaced: 'tree-changed' }, { ...byClass, elementId: 6, element: 'class:a.B#6', elementName: { name: 'x'.repeat(201), count: 1 } }])).toEqual([true, 0, 0]);
    const names = [[], {}, 'row', { name: 'row' }, { name: '', count: 1 }, { name: 'x'.repeat(202), count: 1 }, { name: 'row', count: 0 }, { name: 'row', count: -1 }, { name: 'row', count: 1, x: 1 }];
    const others = [{ element: 'row' }, { elementId: 6 }, { elementPlace: 1 }, { elementUnplaced: 'virtual' }, { elementWindow: 0 }, { type: 'OTHER' }, { elementKind: 'name', elementPlace: 1 }, { x: 1 }];
    for (const over of [...names.map((elementName) => ({ elementName })), ...others]) expect(await read([{ ...byClass, ...over }]), JSON.stringify(over)).toEqual([false, 0, 1]);
    // review 2 of #248, finding 1: an older row hides no malformed one beside it, which is named by its own place in the file
    const today = { ...byClass, elementId: 7, element: 'row', elementKind: 'name', elementPlace: 1 };
    const said = async (a11y: object[], over: object = {}) => {
      const root = tempDir('izzy-rr-');
      put(root, at(), JSON.stringify({ ...result({ a11yCompleted: true, a11yChecksRun: 13 }), a11y, ...over }));
      const { olderKit, unitProblems } = await readRunFolder(root, 'run', 'r1', 'jvm');
      return [olderKit, [...unitProblems.values()].flat().join('; ')];
    };
    for (const older of [old, byClass]) {
      expect(await said([older, today])).toEqual([true, '']);
      expect(await said([older, { ...today, element: 'other' }])).toEqual([false, expect.stringMatching(/results\/[0-9a-f]{16}\.json: .*\(a11y\.1\.elementName: another name than /)]);
      expect(await said([{ ...today, type: 'OTHER' }, older])).toEqual([false, expect.stringContaining('(a11y.0.type: ')]);
      expect(await said([older, today, { ...older, id: -1 }])).toEqual([false, expect.stringContaining('(a11y.2.id: ')]);
      expect(await said([older], { a11yChecksRun: -1 })).toEqual([false, expect.stringContaining('(a11yChecksRun: ')]);
    }
    expect(await said([byClass, { ...byClass, elementName: { name: 'other', count: 1 } }])).toEqual([false, expect.stringContaining('(a11y.1.elementName: another elementName than an earlier result gives element 5 of window 1)')]);
    // the kit before #173 wrote neither a name nor a place
    expect(await said([{ ...old, elementName: undefined, elementPlace: undefined }])).toEqual([true, '']);
    expect(await read([])).toEqual([false, 1, 0]);
    expect(await read([{ ...old, elementWindow: 1 }])).toEqual([false, 0, 1]);
    expect(await read([old], { run: 'r0' })).toEqual([false, 0, 1]);
    // review 2 of #233, finding 4: a file that is not where the kit writes its unit's result, or names no unit, refuses only itself
    expect(await read([old], { state: 'hovered' })).toEqual([false, 0, 1]);
    expect(await read([old], { state: undefined })).toEqual([false, 0, 0]);
    expect(await read([{ check: 'TouchTargetSizeCheck' }], { matrixKey: undefined })).toEqual([false, 0, 0]);
  });

  // review 2 of #233, finding 5. test input: two checks' results on one element
  it('results that say different things of one element are refused, with the row named', async () => {
    const one = { type: 'ERROR', id: 3, elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, message: 'test input', check: 'TouchTargetSizeCheck', elementKind: 'name', element: 'row', elementName: { name: 'row', count: 3 }, elementPlace: 2, elementWindow: 1, elementUnplaced: null, elementId: 7 };
    const said = async (over: object) => {
      const root = tempDir('izzy-rr-');
      put(root, at(), JSON.stringify(result({ a11yCompleted: true, a11yChecksRun: 13, a11y: [one, { ...one, check: 'SpeakableTextPresentCheck', ...over }] as never })));
      const read = await readRunFolder(root, 'run', 'r1', 'jvm');
      return [read.results.size, [...read.unitProblems.values()].flat().join('; ')];
    };
    for (const same of [{}, { elementId: 8, elementPlace: 3 }, { elementWindow: 2, elementPlace: 1 }]) expect(await said(same)).toEqual([1, '']);
    for (const [key, over] of Object.entries({
      elementKind: { elementKind: 'class', element: 'class:a.B#7', elementName: null, elementPlace: null },
      element: { element: 'other', elementName: { name: 'other', count: 3 } }, elementName: { elementName: { name: 'row', count: 4 } }, elementPlace: { elementPlace: 1 },
    })) expect(await said(over)).toEqual([0, expect.stringContaining(`(a11y.1.${key}: another ${key} than an earlier result gives element 7 of window 1)`)]);
    expect((await said({ elementPlace: null, elementUnplaced: 'virtual' }))[0]).toBe(0);
  });

  it('a file that repeats a member name is not believed, whatever its last value says (review 1, item 4)', async () => {
    // test inputs, raw: JSON.parse keeps the last copy, so each of these would read as a clean file
    const key = unitKey('Button', 'default', 'izzy.dark.ltr.default.en');
    const clean = JSON.stringify(result({ a11y: [], a11yCompleted: true, a11yChecksRun: 3 }));
    const finding = JSON.stringify([{ check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'ds.button', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' }]);
    for (const first of [`"a11y":${finding},`, '"error":"boom",', '"\\u006111y":null,']) {
      const root = tempDir('izzy-rr-');
      put(root, at(), clean);
      expect((await readRunFolder(root, 'run', 'r1', 'jvm')).results.size).toBe(1);
      put(root, at(), `{${first}${clean.slice(1)}`);
      const read = await readRunFolder(root, 'run', 'r1', 'jvm');
      expect(read.results.size, first).toBe(0);
      expect(read.unitProblems.get(key)?.[0], first).toMatch(/results\/[0-9a-f]{16}\.json: repeats a member name/);
    }
    const nested = tempDir('izzy-rr-');
    put(nested, at(), clean.replace('"a11y":[]', `"a11y":${finding.replace('"type":"ERROR"', '"type":"ERROR","type":"INFO"')}`));
    expect((await readRunFolder(nested, 'run', 'r1', 'jvm')).results.size).toBe(0);

    const lists = tempDir('izzy-rr-');
    put(lists, 'run/planned-a.json', '{"version":1,"run":"r1","engine":"jvm","planned":[{"component":"Button","state":"default","matrixKey":"k"}],"planned":[]}');
    put(lists, 'run/gallery-a.json', '{"version":1,"run":"r1","entries":[{"component":"Button","state":"default"}],"entries":[]}');
    const read = await readRunFolder(lists, 'run', 'r1', 'jvm');
    expect([read.planned, read.gallery]).toEqual([null, null]);
    expect(read.problems.join('\n')).toMatch(/gallery-a\.json: repeats a member name[^]*planned-a\.json: repeats a member name/);

    put(lists, 'run/module.json', '{"version":1,"run":"r1","module":":other","module":":app","projectDir":"/x","buildDir":"/x"}');
    expect(await readModuleRecord(lists, 'run', 'r1', ':app')).toMatchObject({ ok: false, missing: false, detail: expect.stringMatching(/module\.json: repeats a member name/) });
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

describe('one budget for a run (R17)', () => {
  // test inputs: n results of this run, one per state
  const many = (root: string, n: number) => {
    for (let i = 0; i < n; i += 1) put(root, at(`s${i}`), result({ state: `s${i}` }));
  };

  it('the default caps', () => {
    expect(RUN_LIMITS).toEqual({ entries: 100_000, bytes: 4 * 1024 ** 3, diagnostics: 1_000 });
  });

  it('past the entry cap the walk stops and the budget names the cap', async () => {
    const root = tempDir('izzy-rr-');
    many(root, 6);
    const budget = new ReadBudget({ ...RUN_LIMITS, entries: 4 });
    const read = await readRunFolder(root, 'run', 'r1', 'jvm', budget);
    expect(read.results.size).toBeLessThan(6);
    expect(budget.exceeded()).toMatch(/more than 4 files and folders/);
  });

  it('past the byte cap no more is read, and the budget spans every folder of the run', async () => {
    const root = tempDir('izzy-rr-');
    many(root, 3);
    const size = Buffer.byteLength(JSON.stringify(result({ state: 's0' })));
    const budget = new ReadBudget({ ...RUN_LIMITS, bytes: size * 4 });
    expect((await readRunFolder(root, 'run', 'r1', 'jvm', budget)).results.size).toBe(3);
    expect(budget.exceeded()).toBeNull();
    const second = await readRunFolder(root, 'run', 'r1', 'jvm', budget);
    expect(second.results.size).toBeLessThan(3);
    expect(budget.exceeded()).toMatch(new RegExp(`more than ${size * 4} bytes`));
  });

  it('a screenshot read counts against the same bytes, and one past them is not believed', async () => {
    const root = tempDir('izzy-rr-');
    const png = readFileSync(path.join(FIXTURE, 'capture.png'));
    mkdirSync(path.join(root, 'run/shots'), { recursive: true });
    writeFileSync(path.join(root, 'run/shots/a.png'), png);
    const budget = new ReadBudget({ ...RUN_LIMITS, bytes: png.length + 10 });
    expect(await screenshotFile(root, 'run', 'shots/a.png', budget)).toEqual({ ok: true, file: 'shots/a.png' });
    expect(await screenshotFile(root, 'run', 'shots/a.png', budget)).toMatchObject({ ok: false, detail: expect.stringMatching(/budget/) });
    expect(budget.exceeded()).toMatch(/bytes/);
  });

  it('past the diagnostics cap a unit still keeps its error, and the text kept stops at the cap', async () => {
    const root = tempDir('izzy-rr-');
    for (let i = 0; i < 5; i += 1) put(root, at(`s${i}`), result({ state: `s${i}`, run: 'r0' }));
    for (let i = 0; i < 5; i += 1) put(root, `run/results/b${i}.json`, '{');
    const budget = new ReadBudget({ ...RUN_LIMITS, diagnostics: 3 });
    const read = await readRunFolder(root, 'run', 'r1', 'jvm', budget);
    expect(read.unitProblems.size).toBe(5); // every unit is an error
    expect(read.results.size).toBe(0);
    const kept = [...read.unitProblems.values()].flat().filter((t) => t.includes('run "r0"')).length + read.problems.length;
    expect(kept).toBe(3);
    expect(budget.exceeded()).toMatch(/more than 3 problems/);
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

describe('reportedRepoFile for a path that does not exist (Q08)', () => {
  // test input: a repository reached through a link the test makes, as /tmp is on macOS
  const linkedRepo = () => {
    const base = tempDir('izzy-rr-');
    mkdirSync(path.join(base, 'repo/app'), { recursive: true });
    mkdirSync(path.join(base, 'elsewhere'));
    symlinkSync(path.join(base, 'repo'), path.join(base, 'linked'));
    return { real: realpathSync(path.join(base, 'repo')), linked: path.join(base, 'linked'), elsewhere: realpathSync(path.join(base, 'elsewhere')) };
  };

  it('is missing, not outside, whichever spelling of the repository root and of the path is used', async () => {
    const { real, linked } = linkedRepo();
    for (const [root, reported] of [
      [linked, path.join(real, 'app/src/test/screenshots/a.png')],
      [real, path.join(linked, 'app/src/test/screenshots/a.png')],
      [linked, 'src/test/screenshots/a.png'],
    ] as const) {
      expect(await reportedRepoFile(root, path.join(root, 'app'), reported)).toMatchObject({ ok: false, missing: true });
    }
  });

  it('is refused when what exists of it leads out of the repository, or could once the rest is made', async () => {
    const { real, linked, elsewhere } = linkedRepo();
    symlinkSync(elsewhere, path.join(real, 'app/out'));
    symlinkSync(path.join(elsewhere, 'none'), path.join(real, 'app/dangling'));
    for (const reported of ['out/a.png', 'out/more/a.png', 'dangling/a.png', 'dangling', 'none/../../../elsewhere/a.png', path.join(elsewhere, 'a.png')]) {
      const found = await reportedRepoFile(linked, path.join(linked, 'app'), reported);
      expect(found, reported).toMatchObject({ ok: false });
      expect(found, reported).not.toHaveProperty('missing');
    }
  });
});

describe('notPng: a capture cut short or without its image is caught (Q02)', () => {
  const png = readFileSync(path.join(FIXTURE, 'capture.png'));
  const ihdr = png.subarray(0, 33); // signature + IHDR
  const idat = png.subarray(33, png.length - 12);
  const iend = png.subarray(png.length - 12);

  it('the fixture is a whole PNG: IHDR, IDAT, IEND', () => {
    expect(idat.subarray(4, 8).toString('latin1')).toBe('IDAT');
    expect(notPng(png)).toBeNull();
    expect(notPng(Buffer.concat([ihdr, idat, idat, iend]))).toBeNull(); // an image split over two IDAT chunks
  });

  it.each([
    ['IDAT removed', Buffer.concat([ihdr, iend]), /no IDAT chunk/],
    ['cut after IHDR', Buffer.from(ihdr), /cut short/],
    ['cut inside IDAT', Buffer.from(png.subarray(0, 33 + 14)), /cut short/],
    ['cut inside IDAT, then an IEND', Buffer.concat([ihdr, idat.subarray(0, 14), iend]), /cut short|IEND/],
    ['bytes after IEND', Buffer.concat([png, Buffer.from([0])]), /after the IEND chunk/],
    ['bytes after IEND that end like one', Buffer.concat([png, iend]), /after the IEND chunk/],
    ['an IEND that holds data', Buffer.concat([ihdr, idat, Buffer.from([0, 0, 0, 1]), Buffer.from('IEND'), Buffer.alloc(5)]), /IEND/],
    ['a chunk type that is not four letters', Buffer.concat([ihdr, Buffer.alloc(12), idat, iend]), /chunk/],
  ])('%s', (_name, bytes, why) => {
    expect(notPng(bytes)).toMatch(why);
  });
});

// file modes do not stop root, and Windows has none
const MODES = process.platform !== 'win32' && process.getuid?.() !== 0;

describe('a file the user may not read is that file\'s error, never a throw (Q11)', () => {
  it.skipIf(!MODES)('a capture of mode 000', async () => {
    const root = tempDir('izzy-rr-');
    mkdirSync(path.join(root, 'run'));
    writeFileSync(path.join(root, 'run/a.png'), readFileSync(path.join(FIXTURE, 'capture.png')), { mode: 0o000 });
    expect(await screenshotFile(root, 'run', 'a.png')).toMatchObject({ ok: false, detail: expect.stringMatching(/"a\.png" can't be read.*EACCES/s) });
  });

  it.skipIf(!MODES)('a golden in a folder that cannot be listed', async () => {
    const root = tempDir('izzy-rr-');
    put(root, 'app/shots/a.png', 'png');
    chmodSync(path.join(root, 'app/shots'), 0o300);
    try {
      const found = await reportedRepoFile(root, path.join(root, 'app'), 'shots/a.png');
      expect(found).toMatchObject({ ok: false, detail: expect.stringMatching(/"shots\/a\.png".*EACCES/s) });
      expect(found).not.toHaveProperty('missing');
    } finally {
      chmodSync(path.join(root, 'app/shots'), 0o700);
    }
  });
});

describe('an identity is well-formed Unicode without NUL (Q12)', () => {
  const bad = ['a\uD800', '\uDC00', 'a\u0000b']; // test inputs: two lone surrogates and NUL

  it('the schemas of the result, the plan and the gallery refuse it', () => {
    for (const value of bad) {
      for (const field of ['component', 'state', 'matrixKey'] as const) {
        expect(renderUnitResultSchema.safeParse(result({ [field]: value })).success).toBe(false);
        const planned = { component: 'Button', state: 'default', matrixKey: 'k', [field]: value };
        expect(plannedRunSchema.safeParse({ version: 1, run: 'r1', engine: 'jvm', planned: [planned] }).success).toBe(false);
        if (field !== 'matrixKey') expect(galleryListSchema.safeParse({ version: 1, run: 'r1', entries: [{ component: 'Button', state: 'default', [field]: value }] }).success).toBe(false);
      }
    }
    expect(renderUnitResultSchema.safeParse(result({ state: 'a\uD83D\uDE00' })).success).toBe(true); // a surrogate pair is text
  });

  it('a file that holds one is an error of that file, tied to no unit', async () => {
    const root = tempDir('izzy-rr-');
    put(root, 'run/results/0123456789abcdef.json', result({ state: 'a\uD800' }));
    put(root, 'run/gallery-a.json', { version: 1, run: 'r1', entries: [{ component: 'Button', state: '\uDC00' }] });
    const read = await readRunFolder(root, 'run', 'r1', 'jvm');
    expect(read.unitProblems.size).toBe(0);
    expect(read.results.size).toBe(0);
    expect(read.gallery).toBeNull();
    expect(read.problems.join('\n')).toMatch(/0123456789abcdef\.json.*state/);
    expect(read.problems.join('\n')).toMatch(/gallery-a\.json.*entries\.0\.state/);
  });
});

describe('the run record names existing folders of the repository, resolved as reported (Q01)', () => {
  // test input: a repository with a module, and a folder beside it that holds folders of the same names
  const repo = () => {
    const base = tempDir('izzy-rr-');
    const root = path.join(base, 'repo');
    mkdirSync(path.join(root, 'app/build'), { recursive: true });
    mkdirSync(path.join(base, 'elsewhere/dir'), { recursive: true });
    mkdirSync(path.join(base, 'elsewhere/app/build'), { recursive: true });
    return { base, root };
  };
  const record = (root: string, projectDir: string, buildDir: string) => {
    put(root, 'run/module.json', { version: 1, run: 'r1', module: ':app', projectDir, buildDir });
    return readModuleRecord(root, 'run', 'r1', ':app');
  };

  // issue #178. test inputs: the forms the kit writes, none (a kit from before), and what it never writes
  it('says which ATF the run resolved; a record of a kit from before has none, and any other form is refused', async () => {
    const { root } = repo();
    const read = (atf: unknown) => {
      put(root, 'run/module.json', { version: 1, run: 'r1', module: ':app', projectDir: path.join(root, 'app'), buildDir: path.join(root, 'app/build'), ...(atf === undefined ? {} : { atf }) });
      return readModuleRecord(root, 'run', 'r1', ':app');
    };
    const folders = { ok: true, projectDir: 'app', buildDir: 'app/build' };
    for (const atf of [{ version: '4.1.1', requestedBy: ['project :app'] }, { version: '4.1.2', requestedBy: [] }, { version: null, requestedBy: [] }]) expect(await read(atf)).toEqual({ ...folders, atf });
    expect(await read(undefined)).toEqual({ ...folders, atf: null });
    for (const bad of [null, '4.1.1', {}, { version: '4.1.1' }, { version: '', requestedBy: [] }, { version: null, requestedBy: ['project :app'] }, { version: '4.1.1', requestedBy: [''] }, { version: '4.1.1', requestedBy: [], more: 1 }]) {
      expect(await read(bad), JSON.stringify(bad)).toMatchObject({ ok: false, missing: false, detail: expect.stringMatching(/not an izzy-ds run record of version 1/) });
    }
  });

  // The refusal prints what the record says (#178): no file path may come that way. test inputs: the example's two
  // requesters, projects as Gradle names them (an included build's) and a suffixed version. A space is refused but in a
  // project's name: Gradle 9.7.1 takes `:my lib`, and IzzyDsModesTest gets that very requester from it
  it('takes a version, and a requester as coordinates or a Gradle project path, never a file path', async () => {
    const { root } = repo();
    const read = (version: string, requester: string) => {
      put(root, 'run/module.json', { version: 1, run: 'r1', module: ':app', projectDir: path.join(root, 'app'), buildDir: path.join(root, 'app/build'), atf: { version, requestedBy: [requester] } });
      return readModuleRecord(root, 'run', 'r1', ':app');
    };
    const example = 'androidx.compose.ui:ui-test-junit4-accessibility-android:1.12.1';
    // Gradle and Maven take other punctuation in a version than these two know of: a legitimate build is never refused for it
    for (const requester of [example, 'project :app', 'project :', 'project :included:lib', 'project :my lib', 'com.google.guava:guava:31.0.1-android', 'com.example:lib:1.2.0~rc1', 'com.example:lib:1.0(2)!final']) {
      expect(await read('4.1.2-test-input', requester), requester).toMatchObject({ ok: true, atf: { version: '4.1.2-test-input', requestedBy: [requester] } });
    }
    expect(await read('4.1.2~rc1', example)).toMatchObject({ ok: true, atf: { version: '4.1.2~rc1' } });
    const malformed = { ok: false, missing: false, detail: expect.stringMatching(/not an izzy-ds run record of version 1/) };
    for (const version of ['', '/tmp/atf.aar', 'C:\\libs\\atf.aar', '..\\atf.aar', 'libs/atf.aar', '4.1.1 beta', '4.1.1\n', ' 4.1.1', 'a:4.1.1', '4.1.1\u0007', '4.1.1\u00a0', '4.1.1\u2028', '4.1.1\u2029']) {
      expect(await read(version, example), JSON.stringify(version)).toMatchObject(malformed);
    }
    for (const requester of [
      '', '/tmp/lib.jar', 'C:\\libs\\lib.jar', 'libs/lib.jar', 'file:/tmp/lib.jar', 'com.example:lib', 'com.example:lib:/tmp/lib.jar',
      'com.example:my lib:1.0', 'com.example:lib:1.0 ', 'project /tmp/app', 'project C:\\app', 'project app', 'project :a/b', 'project :a\\b',
      'project ::a', 'project :a:', 'project :a\nb', 'project :app /tmp', example + '\n', 'project :a\u2028b', 'project :a\u2029b',
      'com.example:lib:1.0\u2028', 'com.example:lib:1.0\u2029',
    ]) {
      expect(await read('4.1.1', requester), JSON.stringify(requester)).toMatchObject(malformed);
    }
  });

  it('a file or a missing folder is not a folder of the module', async () => {
    const { root } = repo();
    put(root, 'app/file', 'x');
    for (const bad of [path.join(root, 'app/file'), path.join(root, 'app/none'), path.join(root, 'app/file/build')]) {
      expect(await record(root, path.join(root, 'app'), bad), bad).toMatchObject({ ok: false, detail: expect.stringMatching(/build folder .* is not a folder/) });
      expect(await record(root, bad, path.join(root, 'app/build')), bad).toMatchObject({ ok: false, detail: expect.stringMatching(/module folder .* is not a folder/) });
    }
  });

  it('".." after a link is where the link leads, not the folder the text would name', async () => {
    const { base, root } = repo();
    symlinkSync(path.join(base, 'elsewhere/dir'), path.join(root, 'out'));
    // as text this is repo/app/build; the system resolves it to elsewhere/app/build
    expect(await record(root, path.join(root, 'app'), `${root}/out/../app/build`)).toMatchObject({ ok: false, detail: expect.stringMatching(/build folder/) });
    // a link that stays inside: the folder it leads to is the one used
    mkdirSync(path.join(root, 'mobile/dir'), { recursive: true });
    mkdirSync(path.join(root, 'mobile/app'), { recursive: true });
    symlinkSync(path.join(root, 'mobile/dir'), path.join(root, 'in'));
    expect(await record(root, `${root}/in/../app`, path.join(root, 'app/build'))).toEqual({ ok: true, projectDir: 'mobile/app', buildDir: 'app/build', atf: null });
  });
});
