import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { NAMELESS_ELEMENT } from './atf-fixtures.js';
import type { AtfResult, MeasuredText, RenderUnitResult, TextContrast } from '../../../src/adapters/android/render-results.js';
import { LARGE_BOLD_SP, LARGE_SP, judgeTextContrast, measuredEstimates, neededRatio, otherTextEstimates, textDigest, WHITE_SPACE } from '../../../src/adapters/android/text-contrast.js';
import { THRESHOLDS } from '../../../src/tokens/contrast.js';

// test inputs: made-up measurements of a made-up unit
const TEXT: MeasuredText = {
  text: 'Save', element: 'Button at 10,20 (80x40 px)', window: 1, inactive: false, sizeSp: 16, bold: false, weightKnown: true,
  foreground: '#777777', background: '#ffffff', ratio: 4.478, elementName: { name: 'save', count: 1, texts: 1 },
};
const result = (textContrast: TextContrast | null | undefined): RenderUnitResult => ({
  version: 1, run: 'r1', engine: 'jvm', component: 'Button', state: 'default', matrixKey: 'izzy.light.ltr.default.en',
  screenshot: null, a11y: null, a11yCompleted: null, a11yChecksRun: null, pseudoApplied: null, error: null,
  ...(textContrast === undefined ? {} : { textContrast }),
});
const UNIT = {
  unit: 'android:rendered:Button/default@izzy,light,ltr,default,en#contrast', component: 'Button', state: 'default', key: 'izzy.light.ltr.default.en',
  config: { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' },
} as const;
const CLI = 'npx izzy-ds@9.9.9';
const judge = (c: TextContrast | null | undefined, level: 'AA' | 'AAA' = 'AA') => judgeTextContrast(result(c), UNIT, level, CLI);
const texts = (...t: Partial<MeasuredText>[]): TextContrast => ({ texts: t.map((o) => ({ ...TEXT, ...o })), notVerified: [], strayPixels: 0, elements: [], behindDim: 0, problem: null });
const not = (reason: string, detail: string, text = 'Hello', element = 'text at 1,2 (3x4 px)') => ({ text, element, window: 1, reason, detail });

describe('neededRatio: WCAG large text by the declared size', () => {
  it('24 sp is large, or 18.5 sp bold; the ratios are the spec stage\'s own', () => {
    expect([LARGE_SP, LARGE_BOLD_SP]).toEqual([24, 18.5]);
    const need = (sizeSp: number, bold: boolean, level: 'AA' | 'AAA' = 'AA') => neededRatio({ ...TEXT, sizeSp, bold }, level);
    expect([need(24, false), need(23.99, false), need(18.5, true), need(18.49, true), need(18.5, false)]).toEqual([3, 4.5, 3, 4.5, 4.5]);
    expect([need(24, false, 'AAA'), need(16, false, 'AAA')]).toEqual([THRESHOLDS.AAA['large-text'], THRESHOLDS.AAA.body]);
  });
});

describe('judgeTextContrast', () => {
  it('a text under its threshold is a finding that names where, what, both colours, the ratio and the threshold', () => {
    const u = judge(texts({}, { text: 'Fine', ratio: 4.5 }));
    expect(u.outcome).toBe('fail');
    expect(u.findings).toEqual([{
      rule: 'android/text-contrast', scope: 'android', stage: 'rendered',
      message: 'Button/default at izzy.light.ltr.default.en: "Save" in Button at 10,20 (80x40 px) is 4.47:1 (#777777 on #ffffff); text of 16 sp needs 4.5:1 (WCAG 2.2 AA)',
      render: { component: 'Button', state: 'default', config: UNIT.config, element: 'Button at 10,20 (80x40 px)', check: 'contrast', exceptable: { name: 'save' } },
    }]);
    expect(u.detail).toBe('2 texts measured, the lowest contrast is 4.47:1');
  });

  it('a text that no exception can name says why', () => {
    expect(judge(texts({ elementName: null })).findings[0]!.render!.exceptable).toEqual({ refused: expect.stringContaining('no test tag leads to this text') });
  });

  it('two lines of one text are two findings with one name', () => {
    const { findings } = judge(texts({ text: 'Save all' }, { text: 'your work', element: 'Button at 10,60 (90x40 px)' }));
    expect(findings.map((f) => [f.render!.element, f.render!.exceptable])).toEqual([['Button at 10,20 (80x40 px)', { name: 'save' }], ['Button at 10,60 (90x40 px)', { name: 'save' }]]);
  });

  // an outline is the same text drawn twice at one place; two findings of one id would make the unit an error
  it('what is drawn at one place is one finding, with all there is to say', () => {
    const two = judge(texts({}, {}, { foreground: '#999999', ratio: 2.84 })).findings;
    expect(two).toHaveLength(1);
    expect(two[0]!.message.match(/"Save" in Button/g)).toHaveLength(2);
    expect(two[0]!.render!.exceptable).toEqual({ name: 'save' });
    const mixed = judge(texts({}, { elementName: { name: 'other', count: 1, texts: 1 } })).findings;
    expect(mixed).toHaveLength(1);
    expect(mixed[0]!.render!.exceptable).toEqual({ refused: expect.stringContaining('texts with different names') });
    expect(judge(texts({}, { elementName: null })).findings[0]!.render!.exceptable).toHaveProperty('refused');
  });

  // white letters in a black outline on white, drawn as two texts: 1:1 on their page, 21:1 on their outline
  it('letters that are weak alone but not with the copy of them drawn around them are not verified, and no finding', () => {
    const fill = { foreground: '#ffffff', ratio: 1, outlinedRatio: 21 };
    const u = judge(texts(fill, { foreground: '#000000', ratio: 21 }));
    expect(u).toMatchObject({ outcome: 'pass', findings: [], detail: '1 text measured, the lowest contrast is 21.00:1' });
    expect(u.advice).toBe('the contrast of 1 text is not verified: the same words are drawn around it, as an outline is, and it is weak without that: "Save" in Button at 10,20 (80x40 px) (check it by eye)');
    expect(judge(texts(fill)).detail).toBe('no text measured');
    expect(judge(texts({ ...fill, inactive: true })).advice).toBeUndefined();
  });

  it('letters that are weak with the copy around them too are a finding, and letters that need no copy are measured', () => {
    expect(judge(texts({ ratio: 1, outlinedRatio: 4.4 })).outcome).toBe('fail');
    expect(judge(texts({ ratio: 3.5, outlinedRatio: 5 }), 'AA').advice).toContain('not verified');
    expect(judge(texts({ ratio: 5, outlinedRatio: 6 }), 'AAA').outcome).toBe('fail');
    expect(judge(texts({ ratio: 5, outlinedRatio: 6 }), 'AA')).toEqual(judge(texts({ ratio: 5 }), 'AA'));
  });

  it('a text of another window says so, as the framework\'s elements do', () => {
    expect(judge(texts({}, { window: 2 })).findings.map((f) => f.render!.element)).toEqual(['Button at 10,20 (80x40 px)', 'window 2: Button at 10,20 (80x40 px)']);
  });

  it('a ratio a hair under the threshold fails and never prints as the threshold', () => {
    expect(judge(texts({ ratio: 4.49999 })).findings[0]!.message).toContain('is 4.49:1');
    expect(judge(texts({ ratio: 4.5 }))).toMatchObject({ outcome: 'pass', findings: [] });
  });

  it("the ratio's last digits, which differ between machines, decide nothing", () => {
    // measured: a Mac and CI's Linux gave the same ratios but for up to 1.8e-15
    for (const [need, over, level] of [[4.5, {}, 'AA'], [3, { sizeSp: 24 }, 'AA'], [7, {}, 'AAA']] as const) {
      const ulp = need * Number.EPSILON;
      expect(need - ulp).toBeLessThan(need);
      for (const ratio of [need - ulp, need, need + ulp]) expect(judge(texts({ ...over, ratio }), level), `${ratio}`).toMatchObject({ outcome: 'pass', findings: [], detail: `1 text measured, the lowest contrast is ${need.toFixed(2)}:1` });
      expect(judge(texts({ ...over, ratio: need - 1e-8 }), level).outcome).toBe('fail'); // far above the noise: a real difference
    }
  });

  it('large text needs less, and says why', () => {
    expect(judge(texts({ sizeSp: 24, ratio: 3 })).outcome).toBe('pass');
    expect(judge(texts({ sizeSp: 24, ratio: 2.9 })).findings[0]!.message).toContain('large text of 24 sp needs 3:1');
    expect(judge(texts({ sizeSp: 18.5, bold: true, ratio: 2.9 })).findings[0]!.message).toContain('large text of 18.5 sp bold needs 3:1');
    // a team on AAA is held to AAA
    expect(judge(texts({ ratio: 5 }), 'AAA').findings[0]!.message).toContain('needs 7:1 (WCAG 2.2 AAA)');
  });

  it('a text between the two sizes whose weight is unknown counts as regular, and says so', () => {
    const u = judge(texts({ sizeSp: 20, weightKnown: false, ratio: 3.5 }));
    expect(u.findings[0]!.message).toContain('text of 20 sp (its weight could not be read, so it counts as regular) needs 4.5:1');
    // where the weight decides nothing it is not mentioned
    expect(judge(texts({ sizeSp: 14, weightKnown: false, ratio: 3.5 })).findings[0]!.message).not.toContain('weight');
  });

  it("an inactive control's text is not judged, and the unit says so", () => {
    const u = judge(texts({ inactive: true, ratio: 1.2 }, { ratio: 12.345 }));
    expect(u).toMatchObject({ outcome: 'pass', findings: [], detail: '1 text measured, the lowest contrast is 12.34:1; 1 text of an inactive control not judged (WCAG 1.4.3)' });
    expect(judge(texts({ inactive: true, ratio: 1.2 })).outcome).toBe('pass');
  });

  it('a unit without text passes and says that it has none', () => {
    expect(judge(texts())).toMatchObject({ outcome: 'pass', detail: 'no text is drawn' });
    expect(judge(texts())).not.toHaveProperty('advice');
  });

  it('text that is not verified fails nothing and is the unit\'s advice: which text, why, and what to do', () => {
    const u = judge({ ...texts({ ratio: 9 }), notVerified: [not('no-background', 'nothing opaque is drawn behind the text'), not('no-background', 'nothing opaque is drawn behind the text', 'Bye')] });
    expect(u).toMatchObject({ outcome: 'pass', findings: [] });
    expect(u.advice).toBe(
      'the contrast of 2 texts is not verified: nothing opaque is drawn behind the text: "Hello" in text at 1,2 (3x4 px), "Bye" in text at 1,2 (3x4 px) ' +
        '(put an opaque surface into the preview, behind its content, such as a Surface in the page colour)',
    );
    expect(u.advice).not.toContain('showBackground');
  });

  it('beside a finding the advice is kept, and a reason a newer kit adds is still said', () => {
    const u = judge({ ...texts({ ratio: 2 }), notVerified: [not('emoji', 'an emoji has colours of its own and is not judged'), not('made-up', 'a made-up reason')] });
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.advice).toContain('the contrast of 2 texts is not verified');
    expect(u.advice).toMatch(/an emoji has colours of its own.*; a made-up reason: "Hello".*check it by eye/);
  });

  it('a measurement that was not completed is an error, whatever stands beside it', () => {
    const u = judge({ ...texts({ ratio: 2 }), problem: 'there is no capture to compare the measurement with' });
    expect(u).toMatchObject({ outcome: 'error', findings: [] });
    expect(u.detail).toBe('Button/default at izzy.light.ltr.default.en: the measurement of the text was not completed, so no text of this unit is verified: there is no capture to compare the measurement with');
  });

  it('a unit too large to measure is not run, with the reason', () => {
    const u = judge({ ...texts(), notVerified: [not('too-large', 'the screen is 9000x9000 pixels, and at most 16000000 are measured', '', 'none')] });
    expect(u).toMatchObject({ outcome: 'not-run', findings: [], detail: 'text contrast is not verified: the screen is 9000x9000 pixels, and at most 16000000 are measured' });
  });

  it('drawing whose words the kit cannot see is told apart from the texts it knows', () => {
    const recording = 'a recorded picture is drawn, and text in it can\'t be seen';
    const u = judge({ ...texts({ ratio: 9 }), notVerified: [not('recording', recording, '')] });
    expect(u).toMatchObject({ outcome: 'pass', advice: `text in this unit may not be verified: ${recording}: text at 1,2 (3x4 px) (check it by eye)` });
    expect(judge({ ...texts({ ratio: 9 }), notVerified: [not('recording', recording, ''), not('shadow', 'the text has a shadow')] }).advice).toBe(
      `the contrast of 1 text is not verified, and more text may not be: ${recording}: text at 1,2 (3x4 px) (check it by eye); the text has a shadow: "Hello" in text at 1,2 (3x4 px) (check it by eye)`,
    );
  });

  it('text under a window that dims it is counted once, and not judged', () => {
    const u = judge({ ...texts({ ratio: 9 }), behindDim: 7 });
    expect(u).toMatchObject({ outcome: 'pass', advice: '7 texts under a window that dims them are not judged: what lies behind a modal window cannot be used (WCAG 1.4.3)' });
    expect(judge({ ...texts(), behindDim: 1 })).toMatchObject({ detail: 'no text measured', advice: expect.stringContaining('1 text under a window that dims it is not judged') });
  });

  it('a size just under a limit is not large, and does not print as the limit', () => {
    const u = judge(texts({ sizeSp: 23.996, ratio: 3.54 }));
    expect(u.findings[0]!.message).toContain('text of 23.99 sp needs 4.5:1');
    expect(judge(texts({ sizeSp: 18.499, bold: true, ratio: 3.54 })).findings[0]!.message).toContain('text of 18.49 sp needs 4.5:1');
  });

  // copying each group's list for every record made this quadratic: seconds, before the five examples were printed
  it('many records of one reason, or at one place, take no long time', () => {
    const many = Array.from({ length: 100_000 }, (_, i) => not('shadow', 'the text has a shadow', `t${i % 50}`));
    const from = performance.now();
    expect(judge({ ...texts(), notVerified: many }).advice).toContain('and 99995 more');
    expect(judge(texts(...Array.from({ length: 100_000 }, () => ({ ratio: 2 })))).findings).toHaveLength(1);
    expect(performance.now() - from).toBeLessThan(2_000);
  });

  it('many texts of one reason are counted after the fifth, and a long text is cut', () => {
    const many = Array.from({ length: 8 }, (_, i) => not('shadow', 'the text has a shadow', `t${i}`));
    const u = judge({ ...texts(), notVerified: many });
    expect(u.advice).toContain('"t4" in text at 1,2 (3x4 px) and 3 more');
    expect(u.advice).not.toContain('"t5"');
    expect(judge(texts({ text: 'x'.repeat(200) })).findings[0]!.message).toContain(`"${'x'.repeat(59)}…"`);
  });

  it('a kit older than the measurement: a blocking not-run that says to run update', () => {
    const u = judge(undefined);
    expect(u).toMatchObject({ outcome: 'not-run', findings: [] });
    expect(u).not.toHaveProperty('requires'); // blocking, never the CI-environment kind
    expect(u.detail).toBe('the installed kit does not measure text contrast: the kit in this project is older than this izzy-ds; run npx izzy-ds@9.9.9 update, then check again');
  });

  it('null and stray pixels are errors, and nothing measured beside a stray pixel is believed', () => {
    expect(judge(null)).toMatchObject({ outcome: 'error', findings: [], detail: expect.stringContaining('did not measure the text') });
    const u = judge({ ...texts({ ratio: 2 }), strayPixels: 3 });
    expect(u).toMatchObject({ outcome: 'error', findings: [], detail: expect.stringContaining('3 pixels') });
  });
});

it('a failure of a text with an outline gives the ratio with it too', () => {
  const said = (over: Partial<MeasuredText>) => judgeTextContrast(result(texts({ ratio: 1, foreground: '#ffffff', ...over })), UNIT, 'AA', 'npx izzy-ds').findings[0]!.message;
  expect(said({ outlinedRatio: 4.4 })).toContain('is 1.00:1 (#ffffff on #ffffff), and 4.40:1 with its outline;');
  expect(said({ outlinedRatio: 4.4999 })).toContain('4.49:1 with its outline');
  expect(said({ outlinedRatio: null })).not.toContain('outline');
});

describe("measuredEstimates: the estimates of ATF whose own text the kit measured", () => {
  const low = (elementText: string | null | undefined, over: Partial<AtfResult> = {}): AtfResult => ({
    check: 'TextContrastCheck', type: 'WARNING', id: 11, element: 'class:android.widget.TextView#7', elementOrAncestorNotEnabled: false,
    elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input', ...(elementText === undefined ? {} : { elementText, elementTextCount: 1 }), ...over,
  });
  const said = (...elements: TextContrast['elements']): TextContrast => ({ ...texts({}), elements });
  const FILTERS = said({ text: 'Filters', count: 1, measured: 1 });
  const among = (c: TextContrast | null | undefined, ...results: AtfResult[]) => [...measuredEstimates(c, results)].map((r) => results.indexOf(r));

  it('only where that text was measured, not where another one of the unit was', () => {
    expect(among(FILTERS, low('Filters'))).toEqual([0]);
    expect(among(FILTERS, low('Filters'), low('Sort', { element: 'b' }))).toEqual([0]);
    expect(among(said(), low('Filters'))).toEqual([]);
  });

  it('several texts of the same words must all be measured', () => {
    expect(among(said({ text: 'Filters', count: 2, measured: 1 }), low('Filters'))).toEqual([]);
    expect(among(said({ text: 'Filters', count: 2, measured: 2 }), low('Filters', { elementTextCount: 2 }), low('Filters', { element: 'b', elementTextCount: 2 }))).toEqual([0, 1]);
    expect(among(FILTERS, low('Filters'), low('Filters', { id: 12 }))).toEqual([0, 1]); // two results of one element
    expect(among(said({ text: 'Two  lines', count: 1, measured: 1 }, { text: 'Two\nlines', count: 1, measured: 0 }), low('Two lines'))).toEqual([]);
  });

  it('where the emulator shows more elements with those words than the kit measured, or how many is not known, the estimate stays', () => {
    // the preview has one good "View details"; the wider gallery shows another card's, and ATF speaks only of that one
    const one = said({ text: 'View details', count: 1, measured: 1 });
    expect(among(one, low('View details', { elementTextCount: 2 }))).toEqual([]);
    expect(among(one, low('View details', { elementTextCount: 1 }))).toEqual([0]);
    expect(among(said({ text: 'View details', count: 3, measured: 3 }), low('View details', { elementTextCount: 2 }))).toEqual([0]);
    expect(among(said({ text: 'View details', count: 3, measured: 2 }), low('View details', { elementTextCount: 2 }))).toEqual([]);
    expect(among(one, low('View details', { elementTextCount: null }), low('View details', { elementTextCount: undefined }))).toEqual([]);
  });

  it('white space is one space, and nothing else is overlooked', () => {
    expect(among(said({ text: ' Pay\n now ', count: 1, measured: 1 }), low('Pay now'))).toEqual([0]);
    expect(among(FILTERS, low('filters'))).toEqual([]);
    expect(among(FILTERS, low('Filters\u2026'))).toEqual([]);
  });

  // of the kit's own test (TextContrastTest.kt): the two sides must make the same digest of the same words
  const PARAGRAPH = 'One senior team brings the thinking, the plan and the execution. '.repeat(4).trim();
  const DIGEST = 'sha256:5f8da9ccdbb7959d459e3c3ed3fb5b2fb42d1a3fa7f5579def61f6960fe58ca3';

  it('a text over the length limit is matched by the digest of all of it, whatever its first 200 characters are', () => {
    const cut = PARAGRAPH.slice(0, 201);
    const long = said({ text: cut, count: 1, measured: 1, digest: DIGEST });
    expect(among(long, low(cut, { elementTextDigest: DIGEST }))).toEqual([0]);
    expect(among(long, low(cut, { elementTextDigest: DIGEST, elementTextCount: 2 }))).toEqual([]);
    expect(among(long, low(cut, { elementTextDigest: 'sha256:' + '0'.repeat(64) }), low(cut, { elementTextDigest: null }), low(cut))).toEqual([]);
    expect(among(said({ text: cut, count: 1, measured: 1, digest: DIGEST }, { text: cut, count: 1, measured: 0, digest: 'sha256:' + '0'.repeat(64) }), low(cut, { elementTextDigest: DIGEST }))).toEqual([0]);
    expect(among(said({ text: cut, count: 1, measured: 0, digest: DIGEST }), low(cut, { elementTextDigest: DIGEST }))).toEqual([]);
  });

  it('a text that is over the limit only by its white space on one side is the same text', () => {
    const spaced = 'Pay' + ' '.repeat(300) + 'now';
    const digest = textDigest('Pay now');
    expect(among(said({ text: spaced.slice(0, 201), count: 1, measured: 1, digest }), low('Pay now'))).toEqual([0]);
    expect(among(said({ text: 'Pay now', count: 1, measured: 1 }), low(spaced.slice(0, 201), { elementTextDigest: digest }))).toEqual([0]);
    expect(textDigest(PARAGRAPH.replaceAll('. ', '.\n\u00a0 '))).toBe(DIGEST);
  });

  it('both sides take the same characters for white space, whichever side is over the limit', () => {
    const kotlin = readFileSync(path.join(import.meta.dirname, '../../../native/android/kit/sources/shared/kotlin/agency/izzy/ds/kit/RenderModel.kt'), 'utf8');
    const list = JSON.parse(/const val WHITE_SPACE = ("[^"]+")/.exec(kotlin)![1]!) as string;
    expect(WHITE_SPACE).toBe(list);
    expect([...WHITE_SPACE].filter((c) => !/\s/u.test(c))).toEqual(['\u001c', '\u001d', '\u001e', '\u001f', '\u0085']);
    expect(Array.from({ length: 0x10000 }, (_, i) => String.fromCharCode(i)).filter((c) => /\s/u.test(c) && !WHITE_SPACE.includes(c))).toEqual([]);
    for (const c of WHITE_SPACE) expect(textDigest(`${c}One${c.repeat(3)}two${c}`)).toBe(textDigest('One two'));
    const over = `One${'\u001c'.repeat(250)}two`;
    expect(among(said({ text: over.slice(0, 201), count: 1, measured: 1, digest: textDigest('One two') }), low('One two'))).toEqual([0]);
    expect(among(said({ text: 'One\u001ctwo', count: 1, measured: 1 }), low(over.slice(0, 201), { elementTextDigest: textDigest('One two') }))).toEqual([0]);
  });

  it('no text, an older kit, and a text that was cut without a digest match nothing', () => {
    const long = 'x'.repeat(201);
    expect(among(said({ text: long, count: 1, measured: 1 }), low(long))).toEqual([]);
    expect(among(said({ text: 'x'.repeat(200), count: 1, measured: 1 }), low('x'.repeat(200)))).toEqual([0]);
    expect(among(FILTERS, low(null), low(undefined), low(' '))).toEqual([]);
  });

  it('nothing where the measurement is missing, was not completed, or may have missed text', () => {
    for (const c of [undefined, null, { ...FILTERS, strayPixels: 1 }, { ...FILTERS, problem: 'test input' }, { ...FILTERS, notVerified: [not('recording', 'test input', '')] }]) expect(among(c, low('Filters'))).toEqual([]);
    expect(among({ ...FILTERS, notVerified: [not('shadow', 'test input')] }, low('Filters'))).toEqual([0]); // another text of known words
  });

  it('the estimate stays for an element with a text that is weak without its outline, which the kit says on that element', () => {
    const long = 'x'.repeat(201);
    const digest = 'sha256:' + '1'.repeat(64);
    const beside = (outlined: number | null | undefined): TextContrast => ({
      ...texts({ text: 'OK', ratio: 1, outlinedRatio: 21 }),
      elements: [{ text: 'OK', count: 1, measured: 1, digest: null, ...(outlined === undefined ? {} : { outlined }) }, { text: long, count: 1, measured: 1, digest, ...(outlined === undefined ? {} : { outlined: null }) }, { text: 'It is OK', count: 1, measured: 1, digest: null, ...(outlined === undefined ? {} : { outlined: null }) }],
    });
    const results = [low('OK'), low(long, { elementTextDigest: digest }), low('It is OK')];
    expect(among(beside(1), ...results)).toEqual([1, 2]);
    expect(among(beside(15), ...results)).toEqual([0, 1, 2]);
    // a label that is drawn in other words than it says: its pieces hold nothing of its text
    expect(among({ ...texts({ text: 'VIEWDETAILS', ratio: 1, outlinedRatio: 21 }), elements: [{ text: 'View details', count: 1, measured: 1, digest: null, outlined: 1 }] }, low('View details'))).toEqual([]);
    expect(among(beside(undefined), ...results)).toEqual([]); // an older kit does not say whose the outline is
  });

  it('an estimate of a text the kit read in no element is told apart', () => {
    const other = (c: TextContrast | null, ...results: AtfResult[]) => [...otherTextEstimates(c, results)].map((r) => results.indexOf(r));
    expect(other(FILTERS, low('Filters'), low('Filters, 3 chosen'), low(null), low('Off', { elementOrAncestorNotEnabled: true }))).toEqual([1]);
    expect(other(said({ text: 'Filters', count: 1, measured: 0 }), low('Filters'))).toEqual([]);
    for (const c of [null, { ...FILTERS, problem: 'test input' }, { ...FILTERS, strayPixels: 1 }, { ...FILTERS, notVerified: [not('too-large', 'test input', '')] }]) expect(other(c, low('Sort'))).toEqual([]);
    expect(other(FILTERS, low('x'.repeat(201)))).toEqual([]); // cut by an older kit: which text it is, is not known
  });

  it("only ATF's estimate: no error, other check, or inactive control", () => {
    expect(among(FILTERS, low('Filters', { type: 'ERROR' }), low('Filters', { id: 9 }), low('Filters', { check: 'ImageContrastCheck' }), low('Filters', { elementOrAncestorNotEnabled: true }))).toEqual([]);
  });
});

// issue #324: what the measurement could not tell goes into the unit as data, by the name an exception would use
describe('what the text contrast unit left unjudged', () => {
  const OUTLINE = 'the same words are drawn around it, as an outline is, and it is weak without that';
  const outlined = { ratio: 1, outlinedRatio: 21 };

  it('names a text whose outline decides by its test tag, and says when it has none', () => {
    const u = judge(texts(outlined, { ...outlined, elementName: null }));
    expect(u.unjudged).toEqual([{ rule: 'android/text-contrast', why: OUTLINE, elements: ['save'], unnamed: true }]);
  });

  it('says of what the kit could not verify that its name is not known', () => {
    const u = judge({ ...texts({ ratio: 9 }), notVerified: [not('no-background', 'nothing opaque is drawn behind the text'), not('shadow', 'the text has a shadow')] });
    expect(u.unjudged).toEqual(['nothing opaque is drawn behind the text', 'the text has a shadow'].map((why) => ({ rule: 'android/text-contrast', why, elements: [], more: true })));
  });

  it('lists nothing where all was judged, nor what WCAG exempts', () => {
    for (const c of [texts({ ratio: 9 }), texts({}), texts({ inactive: true, ...outlined }), { ...texts({ ratio: 9 }), behindDim: 3 }]) expect(judge(c)).not.toHaveProperty('unjudged');
  });
});
