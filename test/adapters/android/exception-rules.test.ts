// Which Android rendered rules a spec's rendered-exceptions may cover, and what an exception calls an element (issue #173).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATF_NOT_RUN_TABLE_VERSION } from '../../../src/adapters/android/atf-not-run.js';
import { ANDROID_CHECKS, atfUnjudged, exceptable, exceptableText, MAX_ELEMENT_NAME } from '../../../src/adapters/android/exception-rules.js';
import { androidAdapter } from '../../../src/adapters/android/index.js';
import { NAMELESS_ELEMENT } from './atf-fixtures.js';
import type { AtfResult, MeasuredText } from '../../../src/adapters/android/render-results.js';
import { parseVersionCatalog } from '../../../src/adapters/android/versions.js';

const verdict = (rule: string) => androidAdapter.renderedExceptionRules?.(rule);
const REFUSED = ['ClickableSpanCheck'];

describe('android renderedExceptionRules', () => {
  // The kit's own test holds this list equal to the checks of the ATF it runs, and it runs with every JVM run, so a newer
  // ATF with another check stops there. The check is then refused until someone names it in the table, with why.
  it('has a verdict on every check of the pinned ATF', () => {
    const kit = path.join(import.meta.dirname, '../../../native/android/kit');
    const catalog = parseVersionCatalog(readFileSync(path.join(kit, 'gradle/libs.versions.toml'), 'utf8'));
    expect(catalog['accessibility-test-framework']).toBe(ATF_NOT_RUN_TABLE_VERSION);
    const test = readFileSync(path.join(kit, 'sources/test/kotlin/agency/izzy/ds/kit/IzzyDsJvmCapabilityTest.kt'), 'utf8');
    const checks = [...(/fun jvmAtfHasTheChecksIzzyDsKnows\(\)[\s\S]*?atfChecks\(\)/.exec(test)?.[0] ?? '').matchAll(/"(\w+)"/g)].map((m) => m[1]!);
    expect(new Set(checks).size).toBe(checks.length); // the kit's test compares a sorted list, so no name stands twice
    expect([...ANDROID_CHECKS].filter(([, v]) => 'mayBeWrong' in v).map(([check]) => check).sort()).toEqual(checks.filter((c) => !REFUSED.includes(c)).sort());
    // every refusal is an entry of its own: a check of ATF's that is only missing from the table would be refused too
    expect([...ANDROID_CHECKS].filter(([, v]) => 'refused' in v).map(([check]) => check).sort()).toEqual([...REFUSED, 'WindowNotRead'].sort());
    for (const check of checks) expect([check, verdict(`android/a11y.${check}`)?.allowed]).toEqual([check, !REFUSED.includes(check)]);
  });

  it.each([
    'android/screenshot-changed', 'android/screenshot-missing-golden', // a comparison: record the golden again instead
    'android/rendered-exception-unmatched', 'web/axe/color-contrast', 'xandroid/a11y.TextContrastCheck',
    'android/text-contrast/x', 'android/text-contrast.x', 'xandroid/text-contrast',
    'android/a11y.', 'android/a11y', 'android/a11y-TextContrastCheck', 'android/a11y.TextContrastCheck/x',
  ])('refuses %s', (rule) => {
    expect(verdict(rule)).toEqual({ allowed: false, why: "only android/text-contrast and the accessibility framework's checks, android/a11y.<Check>, can be excepted on android" });
  });

  it("allows the kit's own measurement of text contrast (#167)", () => {
    expect(verdict('android/text-contrast')).toEqual({ allowed: true });
  });

  it.each(['TextContrastChek', 'textContrastCheck', 'UnexposedTextCheck', 'constructor'])('refuses android/a11y.%s, a check the table does not name', (check) => {
    expect(verdict(`android/a11y.${check}`)).toEqual({ allowed: false, why: `${check} is not one of the checks izzy-ds knows of the accessibility framework ${ATF_NOT_RUN_TABLE_VERSION}` });
  });

  it('refuses the check that never judges on the emulator, and a window that could not be read, each with why', () => {
    expect(verdict('android/a11y.ClickableSpanCheck')).toEqual({ allowed: false, why: "ClickableSpanCheck does not run on the emulator's Android version, so it has nothing to except" });
    expect(verdict('android/a11y.WindowNotRead')).toEqual({ allowed: false, why: 'WindowNotRead is a window the framework could not read: a check that was not done, not a finding' });
  });
});

describe('what an exception calls an Android element', () => {
  // test input
  const at = (over: Partial<AtfResult>): AtfResult => ({ check: 'TouchTargetSizeCheck', type: 'ERROR', id: 3, element: 'class:android.view.View#5', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input', ...over });
  const of = (over: Partial<AtfResult>) => exceptable(at(over));

  it.each(['card-link', ' card link ', 'android:id/button1', 'none', 'class:android.view.View#5'])('its own name, exactly, when it is the only one with it: %s', (name) => {
    expect(of({ elementName: { name, count: 1 } })).toEqual({ name });
  });

  it('the longest name that is one', () => {
    expect(of({ elementName: { name: 'x'.repeat(200), count: 1 } })).toEqual({ name: 'x'.repeat(200) });
  });

  // the kit cuts a longer name to one character over the limit, so that it is still known to be too long
  it('holds the limit the kit cuts a name at', () => {
    const kit = readFileSync(path.join(import.meta.dirname, '../../../native/android/kit/sources/shared/kotlin/agency/izzy/ds/kit/ElementNames.kt'), 'utf8');
    expect(Number(/const val MAX_ELEMENT_NAME = (\d+)/.exec(kit)?.[1])).toBe(MAX_ELEMENT_NAME);
  });

  it.each<[string, Partial<AtfResult>, string]>([
    ['no name', { elementName: null }, 'it has no test tag; give it a Modifier.testTag that no other element of the screen has'],
    ['a name of nothing', { elementName: { name: '', count: 1 } }, 'its test tag is only white space; give it one that no other element of the screen has'],
    ['a name of white space', { elementName: { name: ' \t', count: 1 } }, 'its test tag is only white space; give it one that no other element of the screen has'],
    ['a shared name', { elementName: { name: 'services.card', count: 12 } }, '12 elements of the screen have the name services.card; give each one a Modifier.testTag of its own'],
    ['a name only ATF saw', { elementName: { name: 'x', count: 0 } }, "its name was not in the screen's own tree when it was judged"],
    ['a result of the whole screen', { element: 'none', elementKind: 'none', elementName: null }, 'the check speaks of no one element'],
    ['the same in another window', { element: 'none', elementKind: 'none', elementWindow: 2, elementName: null }, 'the check speaks of no one element'],
    ...(['virtual', 'element-changed', 'tree-changed', 'tree-unread', 'windows-changed'] as const).map((elementUnplaced): [string, Partial<AtfResult>, string] => [`a name of its own, on an element without a place (${elementUnplaced})`, { elementUnplaced, elementName: { name: 'x', count: 1 } }, 'its place is not known']),
    ['a name longer than any name is', { elementName: { name: 'x'.repeat(201), count: 1 } }, 'its test tag is longer than 200 characters; give it a shorter one'],
    ['such a name that others have too', { elementName: { name: 'x'.repeat(201), count: 2 } }, 'its test tag is longer than 200 characters; give it a shorter one'],
  ])('%s: refused, and says what to do', (_what, over, refused) => {
    expect(of(over)).toEqual({ refused });
  });
});

describe('what an exception calls a measured text', () => {
  // test input
  const TEXT: MeasuredText = { text: 'Pay', element: 'pay at 1,2 (3x4 px)', window: 1, inactive: false, sizeSp: 14, bold: false, weightKnown: true, foreground: '#777777', background: '#ffffff', ratio: 4.478 };
  const of = (elementName?: MeasuredText['elementName']) => exceptableText({ ...TEXT, ...(elementName === undefined ? {} : { elementName }) }, 'npx izzy-ds');

  it('the name that leads to it alone', () => {
    expect(of({ name: 'pay', count: 1, texts: 1 })).toEqual({ name: 'pay' });
  });

  it.each<[string, MeasuredText['elementName'], string]>([
    ['no name', null, 'no test tag leads to this text; give the text a Modifier.testTag that no other element of the screen has (the tag of an element around it counts only where that element merges its descendants)'],
    ['an element that holds other texts too', { name: 'row', count: 1, texts: 2 }, '2 texts of the screen go by the name row; give this text a Modifier.testTag of its own'],
    ['a shared name', { name: 'row', count: 3, texts: 3 }, '3 elements of the screen have the name row; give each one a Modifier.testTag of its own'],
    ['a name the screen does not hold', { name: 'row', count: 0, texts: 1 }, "its name was not in the screen's own tree when it was judged"],
    ['a name that leads to no text', { name: 'row', count: 1, texts: 0 }, "its name was not in the screen's own tree when it was judged"],
    ['a name longer than any name is', { name: 'x'.repeat(201), count: 1, texts: 1 }, 'its test tag is longer than 200 characters; give it a shorter one'],
    ['a name of white space', { name: ' ', count: 1, texts: 1 }, 'its test tag is only white space; give it one that no other element of the screen has'],
    ['a kit from before', undefined, "this project's copy of the kit is older than this izzy-ds and reports no test tag; run npx izzy-ds update"],
  ])('%s: refused, and says what to do', (_what, name, refused) => {
    expect(of(name)).toEqual({ refused });
  });
});

// issue #324: which results of ATF leave an accepted exception undecided
describe('atfUnjudged', () => {
  // test input
  const edge = (over: Partial<AtfResult>): AtfResult => ({
    check: 'TextContrastCheck', type: 'NOT_RUN', id: 16, element: 'title', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: true,
    elementFullSize: { width: 281, height: 44, cut: true }, ...NAMELESS_ELEMENT, elementKind: 'name', elementName: { name: 'title', count: 1 }, message: 'test input', ...over,
  } as AtfResult);
  const RULE = 'android/a11y.TextContrastCheck';
  const why = 'its text is cut by a scrollable edge in this configuration';

  it('names a text cut at a scrollable edge as its finding would, and says when no exception can', () => {
    expect(atfUnjudged([edge({})])).toEqual([{ rule: RULE, why, elements: ['title'] }]);
    expect(atfUnjudged([edge({ elementName: null })])).toEqual([{ rule: RULE, why, elements: [], unnamed: true }]);
  });

  it('leaves out what was judged another way, what a rule exempts, and what fails the unit', () => {
    expect(atfUnjudged([
      edge({ check: 'TouchTargetSizeCheck', id: 3, elementFullSize: { width: 281, height: 48, cut: true } }), // checked by its full size
      edge({ type: 'WARNING', id: 11, elementOrAncestorNotEnabled: true }), edge({ type: 'WARNING', id: 11 }), edge({ id: 4 }),
      edge({ elementFullSize: { width: 281, height: 44, cut: false } }), edge({ elementAgainstScrollableEdge: false }),
    ])).toEqual([]);
  });
});
