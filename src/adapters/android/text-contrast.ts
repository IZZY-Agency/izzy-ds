// The judge of the Android `contrast` unit (issue #167). The kit measures each text as it is drawn (its
// TextContrastMeasure.kt) and writes the numbers into the JVM run's results (render-results.ts, TextContrast); the
// thresholds and the words are here.
import { withHint } from '../../check/hints.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../core/types.js';
import { THRESHOLDS, floor2 } from '../../tokens/contrast.js';
import { exceptableText, TEXT_CONTRAST_RULE, type Exceptable } from './exception-rules.js';
import type { MeasuredText, RenderUnitResult, TextContrast } from './render-results.js';

/**
 * WCAG 2.2, "large scale (text)": "with at least 18 point or 14 point bold", which Understanding 1.4.3 gives as
 * "approximately 18.5px and 24px". An sp is taken as a CSS pixel. The size is the declared one: "Font size is the size when
 * the content is delivered. It does not include resizing that may be done by a user."
 */
export const LARGE_SP = 24;
export const LARGE_BOLD_SP = 18.5;

export type ContrastLevel = keyof typeof THRESHOLDS;
export interface ContrastUnit {
  unit: string;
  component: string;
  state: string;
  key: string; // MatrixConfig.key
  config: RenderConfig;
}

const isLarge = (t: MeasuredText): boolean => t.sizeSp >= LARGE_SP || (t.bold && t.sizeSp >= LARGE_BOLD_SP);

/** The ratio [t] needs at [level]: the spec stage's own numbers for the token pairs. */
export const neededRatio = (t: MeasuredText, level: ContrastLevel): number => THRESHOLDS[level][isLarge(t) ? 'large-text' : 'body'];

/**
 * What a contrast unit answers outside CI, given what it answers in CI. The same: unlike a screenshot, the measurement
 * needs no pinned image (a Mac and CI's Linux gave the same numbers but for the last digits of the ratio), so weak text
 * fails on a developer's machine too. The one place that decides it.
 */
export const outsideCi = (judged: CheckUnitResult): CheckUnitResult => judged;

/**
 * Whether [t] is under the ratio it needs. The last digits of a measured ratio differ between machines (by up to 1.8e-15
 * between a Mac and CI's Linux), so it is judged at nine decimals: a pair that lands on the threshold gets one answer.
 */
const isWeak = (t: MeasuredText, level: ContrastLevel): boolean => Number(t.ratio.toFixed(9)) < neededRatio(t, level);

const MAX_QUOTE = 60;
const MAX_LISTED = 5;
const quoted = (s: string): string => {
  const chars = [...s];
  return JSON.stringify(chars.length <= MAX_QUOTE ? s : `${chars.slice(0, MAX_QUOTE - 1).join('')}…`);
};
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

function sizeWords(t: MeasuredText): string {
  if (isLarge(t)) return `large text of ${t.sizeSp} sp${t.sizeSp < LARGE_SP ? ' bold' : ''}`;
  // the weight is named only where it would decide
  const unknown = !t.weightKnown && t.sizeSp >= LARGE_BOLD_SP ? ' (its weight could not be read, so it counts as regular)' : '';
  return `text of ${t.sizeSp} sp${unknown}`;
}

/** A text's element as it is printed: one of another window than the preview's own says so, as ATF's elements do. */
const placeOf = (t: { element: string; window: number }): string => (t.window === 1 ? t.element : `window ${t.window}: ${t.element}`);

function weakness(t: MeasuredText, level: ContrastLevel): string {
  const need = neededRatio(t, level);
  return `${quoted(t.text)} in ${placeOf(t)} is ${floor2(t.ratio, need)}:1 (${t.foreground} on ${t.background}); ${sizeWords(t)} needs ${need}:1 (WCAG 2.2 ${level})`;
}

/** The name for all of [texts], drawn at one place: none when one of them has none, or when they differ. */
function oneName(texts: readonly MeasuredText[], cli: string): Exceptable {
  const names = texts.map((t) => exceptableText(t, cli));
  const refused = names.find((n) => 'refused' in n);
  if (refused !== undefined) return refused;
  const [first, ...rest] = names;
  return rest.every((n) => JSON.stringify(n) === JSON.stringify(first)) ? first! : { refused: 'texts with different names are drawn at this place' };
}

/** One finding per place: a text drawn twice there (an outline) is one, as two findings of one element are an error. */
function findingsOf(weak: readonly MeasuredText[], u: ContrastUnit, level: ContrastLevel, cli: string): Finding[] {
  const places = new Map<string, MeasuredText[]>();
  for (const t of weak) places.set(placeOf(t), [...(places.get(placeOf(t)) ?? []), t]);
  return [...places].map(([element, texts]) => ({
    rule: TEXT_CONTRAST_RULE,
    scope: 'android',
    stage: 'rendered',
    message: `${u.component}/${u.state} at ${u.key}: ${[...new Set(texts.map((t) => weakness(t, level)))].join('; ')}`,
    render: { component: u.component, state: u.state, config: u.config, element, check: 'contrast', exceptable: oneName(texts, cli) },
  }));
}

// what a team can do, by the kit's reason id (RenderModel.kt, NotMeasured)
const WHAT_TO_DO: ReadonlyMap<string, string> = new Map([
  ['no-background', 'put an opaque surface into the preview, behind its content, such as a Surface in the page colour'],
]);
const BY_EYE = 'check it by eye';

/** What was not verified, as one sentence: by reason, which texts, and what to do about them. */
function notVerifiedAdvice(notVerified: TextContrast['notVerified']): { advice?: string } {
  if (notVerified.length === 0) return {};
  const groups = new Map<string, TextContrast['notVerified']>();
  for (const t of notVerified) {
    const k = JSON.stringify([t.reason, t.detail]);
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const parts = [...groups.values()].map((texts) => {
    const { reason, detail } = texts[0]!;
    const named = texts.filter((t) => t.text !== ''); // a measurement that threw has no text to name
    const more = named.length > MAX_LISTED ? ` and ${named.length - MAX_LISTED} more` : '';
    const list = named.slice(0, MAX_LISTED).map((t) => `${quoted(t.text)} in ${placeOf(t)}`).join(', ');
    return `${detail}${list === '' ? '' : `: ${list}${more}`} (${WHAT_TO_DO.get(reason) ?? BY_EYE})`;
  });
  const whole = notVerified.some((t) => t.text === '');
  const what = whole ? "this unit's text" : count(notVerified.length, 'text');
  return { advice: `the contrast of ${what} is not verified: ${parts.join('; ')}` };
}

function summary(active: readonly MeasuredText[], inactive: number, c: TextContrast, level: ContrastLevel): string {
  const parts: string[] = [];
  if (active.length > 0) {
    const lowest = active.reduce((a, b) => (b.ratio < a.ratio ? b : a));
    parts.push(`${count(active.length, 'text')} measured, the lowest contrast is ${floor2(lowest.ratio, isWeak(lowest, level) ? neededRatio(lowest, level) : Infinity)}:1`);
  } else if (c.notVerified.length > 0) parts.push('no text measured');
  else if (inactive === 0) parts.push('no text is drawn');
  if (inactive > 0) parts.push(`${count(inactive, 'text')} of an inactive control not judged (WCAG 1.4.3)`);
  return parts.join('; ');
}

/** The `contrast` unit of [r], a JVM result the stage believes. [cli]: how this project runs izzy-ds. */
export function judgeTextContrast(r: RenderUnitResult, u: ContrastUnit, level: ContrastLevel, cli: string): CheckUnitResult {
  const update = `${cli} update`;
  const base = { unit: u.unit, scope: 'android' as const, stage: 'rendered' as const, findings: [] };
  const at = `${u.component}/${u.state} at ${u.key}`;
  const c = r.textContrast;
  if (c === undefined) {
    return { ...base, outcome: 'not-run', detail: `the installed kit does not measure text contrast: the kit in this project is older than this izzy-ds; run ${update}, then check again` };
  }
  if (c === null) {
    return { ...base, outcome: 'error', detail: withHint(`${at}: the JVM run did not measure the text (textContrast is null)`, `run ${update}, then check again`) };
  }
  if (c.strayPixels > 0) {
    return {
      ...base, outcome: 'error',
      detail: `${at}: ${count(c.strayPixels, 'pixel')} of text lie where the kit measured no text, so no text of this unit is verified; this is a fault of the kit's measurement: report it to izzy-ds with this preview`,
    };
  }
  const active = c.texts.filter((t) => !t.inactive);
  const findings = findingsOf(active.filter((t) => isWeak(t, level)), u, level, cli);
  return {
    ...base,
    outcome: findings.length > 0 ? 'fail' : 'pass',
    findings,
    detail: summary(active, c.texts.length - active.length, c, level),
    ...notVerifiedAdvice(c.notVerified),
  };
}

/**
 * Whether the measurement judged every text of a unit, so that ATF's estimate of the same texts adds nothing to it. An
 * emoji beside letters that were measured does not count against it: no estimate judges an emoji either.
 */
export function measuredEveryText(c: TextContrast | null | undefined): boolean {
  if (c === undefined || c === null || c.strayPixels > 0) return false;
  const lettersMeasured = (n: TextContrast['notVerified'][number]) => c.texts.some((t) => t.text === n.text && t.element === n.element && t.window === n.window);
  return c.notVerified.every((n) => n.reason === 'emoji' && lettersMeasured(n));
}
