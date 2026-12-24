import { describe, expect, it } from 'vitest';
import type { MeasuredText, RenderUnitResult, TextContrast } from '../../../src/adapters/android/render-results.js';
import { LARGE_BOLD_SP, LARGE_SP, judgeTextContrast, measuredEveryText, neededRatio } from '../../../src/adapters/android/text-contrast.js';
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
const texts = (...t: Partial<MeasuredText>[]): TextContrast => ({ texts: t.map((o) => ({ ...TEXT, ...o })), notVerified: [], strayPixels: 0 });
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

  it('a measurement that did not happen names no empty text', () => {
    const u = judge({ texts: [], notVerified: [not('not-drawn', 'java.lang.IllegalStateException: test input', '', 'none')], strayPixels: 0 });
    expect(u.outcome).toBe('pass');
    expect(u.advice).toBe('the contrast of this unit\'s text is not verified: java.lang.IllegalStateException: test input (check it by eye)');
    expect(u.detail).toBe('no text measured');
  });

  it('many texts of one reason are counted after the fifth, and a long text is cut', () => {
    const many = Array.from({ length: 8 }, (_, i) => not('shadow', 'the text has a shadow', `t${i}`));
    const u = judge({ texts: [], notVerified: many, strayPixels: 0 });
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

describe('measuredEveryText: when the measurement stands in for the estimate', () => {
  const emoji = not('emoji', 'an emoji has colours of its own and is not judged', TEXT.text, TEXT.element);
  it('every text measured, or none drawn, inactive ones included', () => {
    expect(measuredEveryText(texts({}, { inactive: true }))).toBe(true);
    expect(measuredEveryText(texts())).toBe(true);
  });
  it('not with a missing, null or stray measurement, nor with a text that is not verified', () => {
    expect(measuredEveryText(undefined)).toBe(false);
    expect(measuredEveryText(null)).toBe(false);
    expect(measuredEveryText({ ...texts({}), strayPixels: 1 })).toBe(false);
    expect(measuredEveryText({ ...texts({}), notVerified: [not('shadow', 'the text has a shadow')] })).toBe(false);
  });
  it('an emoji beside measured letters does not count against it; an emoji alone does', () => {
    expect(measuredEveryText({ ...texts({}), notVerified: [emoji] })).toBe(true);
    expect(measuredEveryText({ ...texts(), notVerified: [emoji] })).toBe(false);
    // letters measured in another element or window are another piece's
    expect(measuredEveryText({ ...texts({ element: 'elsewhere' }), notVerified: [emoji] })).toBe(false);
    expect(measuredEveryText({ ...texts({ window: 2 }), notVerified: [emoji] })).toBe(false);
  });
});
