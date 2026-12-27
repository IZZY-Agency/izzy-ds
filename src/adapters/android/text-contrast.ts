// The judge of the Android `contrast` unit (issue #167). The kit measures each text as it is drawn (its
// TextContrastMeasure.kt) and writes the numbers into the JVM run's results (render-results.ts, TextContrast); the
// thresholds and the words are here.
import { withHint } from '../../check/hints.js';
import { sha256 } from '../../core/safe-fs.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../core/types.js';
import { unjudgedItems } from '../../core/unjudged.js';
import { THRESHOLDS, floor2 } from '../../tokens/contrast.js';
import { exceptableText, TEXT_CONTRAST_RULE, type Exceptable } from './exception-rules.js';
import { estimatedLow } from './atf-not-run.js';
import { MAX_TEXT, type AtfResult, type MeasuredText, type RenderUnitResult, type TextContrast } from './render-results.js';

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

/**
 * Whether [t] can't be judged for a copy of its words that is drawn around it, as an outline is: it is weak alone, and with
 * the copy counted as what lies beside its letters it is not. What people read is then the two together.
 */
const hangsOnItsCopy = (t: MeasuredText, level: ContrastLevel): boolean => t.outlinedRatio != null && isWeak(t, level) && !isWeak({ ...t, ratio: t.outlinedRatio }, level);
const OUTLINED = { reason: 'outlined', detail: 'the same words are drawn around it, as an outline is, and it is weak without that' };

const MAX_QUOTE = 60;
const MAX_LISTED = 5;
const quoted = (s: string): string => {
  const chars = [...s];
  return JSON.stringify(chars.length <= MAX_QUOTE ? s : `${chars.slice(0, MAX_QUOTE - 1).join('')}…`);
};
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** A size as it is printed: cut after two decimals, so that one just under a limit does not read as the limit. */
const sp = (t: MeasuredText): string => `${Number(floor2(t.sizeSp, Infinity))} sp`;

function sizeWords(t: MeasuredText): string {
  if (isLarge(t)) return `large text of ${sp(t)}${t.sizeSp < LARGE_SP ? ' bold' : ''}`;
  // the weight is named only where it would decide
  const unknown = !t.weightKnown && t.sizeSp >= LARGE_BOLD_SP ? ' (its weight could not be read, so it counts as regular)' : '';
  return `text of ${sp(t)}${unknown}`;
}

/** A text's element as it is printed: one of another window than the preview's own says so, as ATF's elements do. */
const placeOf = (t: { element: string; window: number }): string => (t.window === 1 ? t.element : `window ${t.window}: ${t.element}`);

function weakness(t: MeasuredText, level: ContrastLevel): string {
  const need = neededRatio(t, level);
  const outlined = t.outlinedRatio == null ? '' : `, and ${floor2(t.outlinedRatio, need)}:1 with its outline`;
  return `${quoted(t.text)} in ${placeOf(t)} is ${floor2(t.ratio, need)}:1 (${t.foreground} on ${t.background})${outlined}; ${sizeWords(t)} needs ${need}:1 (WCAG 2.2 ${level})`;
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
  for (const t of weak) {
    const there = places.get(placeOf(t));
    if (there === undefined) places.set(placeOf(t), [t]);
    else there.push(t);
  }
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

/** The reason the kit gives a unit whose drawing is above its budget: then nothing of it was measured. */
const TOO_LARGE = 'too-large';

type Unverified = TextContrast['notVerified'][number];
/** Whether the words of [t] are not known: something was drawn that may hold any text. */
const isUnseen = (t: Unverified): boolean => t.text === '';

/** What was not verified, as one sentence: by reason, which texts, and what to do about them. */
function notVerifiedAdvice(notVerified: readonly Unverified[]): string | null {
  if (notVerified.length === 0) return null;
  // of each reason how many, and the first few as examples: a result can hold thousands
  const groups = new Map<string, { of: Unverified; n: number; examples: string[] }>();
  let known = 0;
  for (const t of notVerified) {
    if (!isUnseen(t)) known += 1;
    const k = JSON.stringify([t.reason, t.detail]);
    let group = groups.get(k);
    if (group === undefined) groups.set(k, (group = { of: t, n: 0, examples: [] }));
    group.n += 1;
    if (group.examples.length < MAX_LISTED) group.examples.push(isUnseen(t) ? placeOf(t) : `${quoted(t.text)} in ${placeOf(t)}`);
  }
  const parts = [...groups.values()].map(({ of, n, examples }) => {
    const more = n > examples.length ? ` and ${n - examples.length} more` : '';
    return `${of.detail}: ${examples.join(', ')}${more} (${WHAT_TO_DO.get(of.reason) ?? BY_EYE})`;
  });
  const what = known === 0 ? 'text in this unit may not be verified' : `the contrast of ${count(known, 'text')} is not verified${known < notVerified.length ? ', and more text may not be' : ''}`;
  return `${what}: ${parts.join('; ')}`;
}

/** What was left out under a window that dims the screen, a dialog's or a sheet's scrim: said once, however many they are. */
const behindDimAdvice = (n: number): string | null =>
  n === 0 ? null : `${count(n, 'text')} under a window that dims ${n === 1 ? 'it is' : 'them are'} not judged: what lies behind a modal window cannot be used (WCAG 1.4.3)`;

function summary(active: readonly MeasuredText[], inactive: number, c: TextContrast, level: ContrastLevel): string {
  const parts: string[] = [];
  if (active.length > 0) {
    const lowest = active.reduce((a, b) => (b.ratio < a.ratio ? b : a));
    parts.push(`${count(active.length, 'text')} measured, the lowest contrast is ${floor2(lowest.ratio, isWeak(lowest, level) ? neededRatio(lowest, level) : Infinity)}:1`);
  } else if (c.notVerified.length > 0 || c.behindDim > 0) parts.push('no text measured');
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
  if (c.problem !== null) {
    return { ...base, outcome: 'error', detail: `${at}: the measurement of the text was not completed, so no text of this unit is verified: ${c.problem}` };
  }
  const tooLarge = c.notVerified.find((t) => t.reason === TOO_LARGE);
  if (tooLarge !== undefined) return { ...base, outcome: 'not-run', detail: `text contrast is not verified: ${tooLarge.detail}` };
  if (c.strayPixels > 0) {
    return {
      ...base, outcome: 'error',
      detail: `${at}: ${count(c.strayPixels, 'pixel')} of text lie where the kit measured no text, so no text of this unit is verified; this is a fault of the kit's measurement: report it to izzy-ds with this preview`,
    };
  }
  const judged: MeasuredText[] = [];
  const undecided: MeasuredText[] = [];
  for (const t of c.texts) (t.inactive || !hangsOnItsCopy(t, level) ? judged : undecided).push(t);
  const active = judged.filter((t) => !t.inactive);
  const notVerified = [...c.notVerified, ...undecided.map(({ text, element, window }) => ({ text, element, window, ...OUTLINED }))];
  const advice = [notVerifiedAdvice(notVerified), behindDimAdvice(c.behindDim)].filter((a) => a !== null).join('; ');
  const findings = findingsOf(active.filter((t) => isWeak(t, level)), u, level, cli);
  // the kit gives no test tag for what it could not verify, so which exception speaks of it is not known (issue #324)
  const unjudged = unjudgedItems(TEXT_CONTRAST_RULE, [
    ...c.notVerified.map((t) => ({ why: t.detail, unknown: true as const })),
    ...undecided.map((t) => {
      const name = exceptableText(t, cli);
      return { why: OUTLINED.detail, ...('name' in name ? { element: name.name } : {}) };
    }),
  ]);
  return {
    ...base,
    outcome: findings.length > 0 ? 'fail' : 'pass',
    findings,
    detail: summary(active, judged.length - active.length, { ...c, notVerified }, level),
    ...(advice === '' ? {} : { advice }),
    ...(unjudged.length === 0 ? {} : { unjudged }),
  };
}

/** What counts as white space between words, as the kit has it too: the languages' own lists differ (`WHITE_SPACE` in its RenderModel.kt). */
export const WHITE_SPACE = '\u0009\u000a\u000b\u000c\u000d\u001c\u001d\u001e\u001f\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
const WHITE = new RegExp(`[${WHITE_SPACE}]+`, 'gu');

/** A text as the two sides compare it: a line break or a run of spaces is one space, and there is none around it. */
const asCompared = (s: string): string => s.replace(WHITE, ' ').replace(/^ | $/gu, '');

/** What a text is matched by, however long it is; the kit writes it for one it cuts (`digestOf` in its RenderModel.kt). */
export const textDigest = (s: string): string => sha256(asCompared(s));

/** The digest of the whole of a text the kit wrote with the [digest] of what it cut; null where it is cut and has none. */
const wholeDigest = (text: string, digest: string | null | undefined): string | null => digest ?? (text.length > MAX_TEXT ? null : textDigest(text));

/**
 * Those of ATF's [results] that estimate too low a contrast for a text the kit measured, so that the estimate adds nothing to
 * it. An estimate is about one element, which both sides know by the text it says ([textDigest]): every element of the JVM's
 * screen that says it must have been measured whole, and the screen ATF read must hold no more of them than that
 * (`elementTextCount`, which counts those it finds nothing on too): the emulator's may show another one. A text the
 * preview never drew, one without words, and one an older kit cut at its length limit match nothing, and nothing matches where the kit
 * may have missed text: the estimate then keeps the force a11yFailOn gives it. So it does for an element of which a piece is
 * weak, at the strictest level, without its outline, which the kit says on the element (`outlined`); where an older kit does
 * not say whose an outline is, it does for all.
 */
export function measuredEstimates(c: TextContrast | null | undefined, results: readonly AtfResult[]): ReadonlySet<AtfResult> {
  const out = new Set<AtfResult>();
  if (!isWhole(c)) return out;
  const said = saidIn(c);
  if (c.texts.some((t) => t.outlinedRatio != null) && c.elements.some((e) => e.outlined === undefined)) return out;
  for (const a of results) {
    const digest = estimatedText(a);
    const there = digest === null ? undefined : said.get(digest);
    if (there !== undefined && there.measured === there.count && a.elementTextCount != null && a.elementTextCount <= there.count && there.outlined >= THRESHOLDS.AAA.body) out.add(a);
  }
  return out;
}

/**
 * Those of ATF's [results] that estimate too low a contrast for a text no element says in the kit's drawing: what the two read of an
 * element can differ (it can have more than one text), and another screen can hold other elements. Such an estimate is about a
 * text the contrast unit says nothing of. None where the texts are not all known.
 */
export function otherTextEstimates(c: TextContrast | null | undefined, results: readonly AtfResult[]): ReadonlySet<AtfResult> {
  if (!isWhole(c)) return new Set();
  const said = saidIn(c);
  return new Set(results.filter((a) => {
    const digest = estimatedText(a);
    return digest !== null && !said.has(digest);
  }));
}

/** Whether the kit may have missed no text: it was completed, and every text it saw is known by its words. */
const isWhole = (c: TextContrast | null | undefined): c is TextContrast => c != null && c.problem === null && c.strayPixels === 0 && !c.notVerified.some(isUnseen);

/** The digest of the text [a] estimates too low a contrast for, or null when it is no such estimate or the text is not known. */
const estimatedText = (a: AtfResult): string | null => (!estimatedLow(a) || a.elementText == null || asCompared(a.elementText) === '' ? null : wholeDigest(a.elementText, a.elementTextDigest));

/** What the elements of [c] say, by the digest of the text. */
function saidIn(c: TextContrast): ReadonlyMap<string, { count: number; measured: number; outlined: number }> {
  const said = new Map<string, { count: number; measured: number; outlined: number }>();
  for (const e of c.elements) {
    const digest = wholeDigest(e.text, e.digest);
    if (digest === null) continue;
    const seen = said.get(digest) ?? { count: 0, measured: 0, outlined: Infinity };
    said.set(digest, { count: e.count + seen.count, measured: e.measured + seen.measured, outlined: Math.min(e.outlined ?? Infinity, seen.outlined) });
  }
  return said;
}
