// The files the kit writes for one rendered run (Plan 6 Task 9; written by Tasks 22 and 24), and the one reader for
// them. The format is defined here and nowhere else; test/fixtures/android/rendered/example/ holds one of each file,
// for the kit's Kotlin to be tested against.
//
// A run's folder holds only what that run wrote:
// - the JVM run: `<izzyds.out>/<izzyds.run>/`, a folder the rendered stage makes fresh before Gradle starts;
// - the emulator run: `…/connected_android_test_additional_output/**/izzy-ds/<izzyds.run>/`, as AGP pulls it.
// In it: `planned-<anything>.json` and `gallery-<anything>.json` at the top, and one result per unit at
// `results/<resultFile name>.json`. A result is believed only when it parses, matches the strict schema, names this run
// and this engine and lies at the name its own identity gives; anything else is an error for the unit it names (or for
// the run, when it names none). Paths in a result are
// untrusted text, used only once they resolve inside the folder they must be in (screenshotFile, reportedRepoFile).
import type { Dirent } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { readBytesCapped, readTextCapped, resolveInside, sha256 } from '../../core/safe-fs.js';
import { readJsonSource } from '../../lifecycle/json.js';
import { MAX_ELEMENT_NAME } from './element-names.js';
import { reportedToAbsolute, resolveToolPath } from './paths.js';

/** A run id: what -Pizzyds.run carries and the run folder's name. */
export const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
/** An ATF check's class name: the last part of the rule id `android/a11y.<check>`. */
export const ATF_CHECK = /^[A-Za-z][A-Za-z0-9_]*$/;

const MAX_FILE = 4 * 1024 * 1024;

/** The caps of one run's reads, over every folder it reads and every screenshot it checks. */
export interface ReadLimits {
  entries: number; // files and folders walked
  bytes: number; // bytes read: result, plan and gallery JSON, and screenshots
  diagnostics: number; // problem texts kept
}
/**
 * Sized from the largest run Plan 6 foresees: its largest worked matrix is 42 configurations (plan, Task 7), and a run
 * of a large design system is taken as 500 component states, so 21,000 units per engine. Both engines write a result
 * and a PNG per unit: 84,000 files, plus their folders, under 100,000 entries. A result is a few KiB and a capture of a
 * phone screen well under 40 KiB on average: 84,000 × 48 KiB ≈ 3.9 GiB, under 4 GiB. One problem per walked file is
 * possible, but past 1,000 kept texts more say nothing new.
 */
export const RUN_LIMITS: ReadLimits = { entries: 100_000, bytes: 4 * 1024 ** 3, diagnostics: 1_000 };

/** What a run has read so far; past a cap, nothing more is read and `exceeded()` names the cap. */
export class ReadBudget {
  private entries = 0;
  private bytes = 0;
  private notes = 0;
  private over: 'entries' | 'bytes' | null = null;
  dropped = 0; // problem texts not kept
  readonly limits: ReadLimits;
  constructor(limits: ReadLimits = RUN_LIMITS) {
    this.limits = limits;
  }
  /** One more file or folder walked; false once the cap is passed. */
  entry(): boolean {
    if (this.over !== null) return false;
    this.entries += 1;
    if (this.entries > this.limits.entries) this.over = 'entries';
    return this.over === null;
  }
  /** The most a read may take now (0: none); a read past it is too large for the run. */
  allowance(): number {
    if (this.over !== null) return 0;
    return Math.max(0, this.limits.bytes - this.bytes);
  }
  /** `n` bytes read; `pastIt`: the read wanted more than the allowance gave. */
  spend(n: number, pastIt = false): void {
    this.bytes += n;
    if (pastIt || this.bytes > this.limits.bytes) this.over ??= 'bytes';
  }
  /** Whether one more problem text may be kept. */
  note(): boolean {
    this.notes += 1;
    if (this.notes > this.limits.diagnostics) this.dropped += 1;
    return this.notes <= this.limits.diagnostics;
  }
  /** How many problem texts there were so far: a point to go back to. */
  noted(): number {
    return this.notes;
  }
  /** Forgets the problem texts since `noted`: those of a copy that another one takes the place of. What was read stays spent. */
  forgetNotesSince(noted: number): void {
    this.notes = noted;
    this.dropped = Math.max(0, noted - this.limits.diagnostics);
  }
  /** Which caps were passed, as the run's error text; null when none was. */
  exceeded(): string | null {
    const out: string[] = [];
    if (this.over === 'entries') out.push(`more than ${this.limits.entries} files and folders`);
    if (this.over === 'bytes') out.push(`more than ${this.limits.bytes} bytes`);
    if (this.dropped > 0) out.push(`more than ${this.limits.diagnostics} problems (${this.dropped} not kept)`);
    return out.length === 0 ? null : `the run's files passed izzy-ds's read budget: ${out.join('; ')}; what was not read is an error for its units`;
  }
}
/** What stands in the place of a unit's problem text once a cap on them is passed. */
export const BUDGET_NOTE = 'one of more problems than izzy-ds keeps for a run';
const MAX_DEPTH = 8;
const text = z.string().min(1);
/**
 * Whether `s` can be a part of a unit's identity: well-formed Unicode (a lone surrogate can't be in a unit id, and two
 * of them hash to the same UTF-8) without NUL, the separator of resultFile's hash input.
 */
export const identityText = (s: string): boolean => s.isWellFormed() && !s.includes('\u0000');
const identity = text.refine(identityText, 'contains NUL or a lone surrogate');

/**
 * Where a result goes below its run folder, the same on both engines: `results/<h>.json`, where `<h>` is the first 16
 * lowercase hex digits of SHA-256 over the UTF-8 bytes of `component NUL state NUL matrixKey`. The name is bounded and
 * portable (no case clash, no length limit, no separator); the identity itself is read from the JSON only.
 */
export const resultFile = (component: string, state: string, matrixKey: string): string =>
  `results/${sha256(`${component}\u0000${state}\u0000${matrixKey}`).slice('sha256:'.length, 'sha256:'.length + 16)}.json`;

/** The most texts of a unit the kit measures (MAX_RUNS in its TextContrastMeasure.kt): each list below has no more. */
export const MAX_TEXTS = 2_000;
/** The longest text of an element that is written whole; the kit cuts a longer one to one character more (MAX_TEXT, RenderModel.kt). */
export const MAX_TEXT = 200;

/** One piece of text as it was painted. `ratio` is not rounded: the contrast that holds over its weakest patch (text-contrast.ts). */
export interface MeasuredText {
  text: string;
  element: string;
  window: number; // 1: the preview's own window
  inactive: boolean; // it belongs to a disabled element
  sizeSp: number; // the declared size, not rounded, without the user's font scale; never larger than the truth
  bold: boolean; // 700 or more; false when the weight is unknown
  weightKnown: boolean;
  foreground: string; // #rrggbb, with `background` a pair of the weakest patch
  background: string;
  ratio: number;
  // the name the text goes by (its test tag, or that of the nearest element that merges its descendants), how many elements
  // have it and how many texts go by it; null when it has none, absent from a kit older than this (exception-rules.ts)
  elementName?: { name: string; count: number; texts: number } | null | undefined;
  // the ratio with copies of the same words that border the letters, their outline, counted as what lies beside them; null
  // without a copy or where it adds nothing, absent from a kit older than this. `ratio` alone is then no verdict of failure
  outlinedRatio?: number | null | undefined;
}

/** What the kit measured, and what it could not (`reason`: an id of the kit's NotMeasured; `text` is '' where its words are not known). */
export interface TextContrast {
  texts: MeasuredText[];
  notVerified: { text: string; element: string; window: number; reason: string; detail: string }[];
  strayPixels: number; // above 0 a text was measured at a wrong place, so no entry of `texts` can be relied on
  // the texts the unit's elements say, which is what ATF knows a text by (`elementText`): how many elements say each, and of
  // how many of them all the letters were measured, none cut off or hidden, and belong to no inactive control
  // `digest`: of the whole text (textDigest), where it is written cut; null where it is not, absent from a kit older than this
  // `outlined`: the lowest ratio, alone, of their pieces that have an outline (`outlinedRatio`); null without one, absent as above
  elements: { text: string; count: number; measured: number; digest?: string | null | undefined; outlined?: number | null | undefined }[];
  behindDim: number; // pieces of text left out because a window above takes their input and dims or tints them
  problem: string | null; // why the measurement was not completed, and then nothing else is there; null: it was
}

/**
 * A part a view draws itself, beside another element of its name (`virtual`); an element that described itself differently
 * when it was read again (`element-changed`); a window whose tree had other elements then (`tree-changed`), or could not be
 * read (`tree-unread`); a window that opened or closed meanwhile (`windows-changed`).
 */
export type Unplaced = 'virtual' | 'element-changed' | 'tree-changed' | 'tree-unread' | 'windows-changed';

export interface AtfResult {
  check: string;
  type: 'ERROR' | 'WARNING' | 'INFO' | 'NOT_RUN' | 'RESOLVED' | 'SUPPRESSED';
  // the result id ATF gives the result within its check (getResultId(), a RESULT_ID_… constant): what tells a NOT_RUN that
  // does not apply from one that could not be done (atf-not-run.ts)
  id: number;
  element: string;
  // whether the element, or an ancestor of it in ATF's hierarchy, is not enabled: Compose marks a disabled control's node,
  // not the text inside it, so ATF's own "not enabled" rule never reaches Compose text (atf-not-run.ts, contrastOnInactive)
  elementOrAncestorNotEnabled: boolean;
  // ATF's own isAgainstScrollableEdge of the element: it reaches an edge of a scrollable container that can still scroll that
  // way, so the edge may cut it and ATF cannot know its full size (atf-not-run.ts, notRunAtScrollableEdge)
  elementAgainstScrollableEdge: boolean;
  // the element's uncut size in whole dp (a clickable's touch area, as Compose reports it) and whether less of it is on the
  // screen; null when not exactly one Compose node matches ATF's element
  elementFullSize: { width: number; height: number; cut: boolean } | null;
  message: string;
  // the element's own name (its test tag, or a View's resource name) and how many elements of the unit's windows have it;
  // null when it has none (exception-rules.ts, exceptable)
  elementName: { name: string; count: number } | null;
  // for an element printed by its name: which of the elements of its window with that name it is, from 1, in the
  // order of the live tree, failing or not, on the screen or not; null for one printed by its class and place, and for one
  // the kit could not place
  elementPlace: number | null;
  elementWindow: number; // the unit's window the element is in, from 1, the preview's own
  // what `element` is: the test tag or resource name an app gave (`name`), the class and number the kit writes for an element
  // without either
  // (`class`), or no element (`none`). Never read out of `element` itself, which can be any text (atfShape holds the rest to it)
  elementKind: 'name' | 'class' | 'none';
  // why the kit could not tell which element this is (element-names.ts, unplacedWhy); null when it could
  elementUnplaced: Unplaced | null;
  // ATF's number of the element in its window, null for a result on no element. Another element has it once the screen
  // changes: it tells the elements without a place apart in one report, and nothing is known by it from run to run
  elementId: number | null;
  // on a TextContrastCheck result, the text of its element (cut as MAX_TEXT says); null on any other, and for an element
  // without text; absent from a kit older than this
  elementText?: string | null | undefined;
  /** How many elements of the unit's windows say `elementText`, white space aside; `null` where not every window was read. */
  elementTextCount?: number | null | undefined;
  /** The digest of the whole `elementText` (textDigest) where it is written cut, as in `TextContrast.elements`. */
  elementTextDigest?: string | null | undefined;
}
/** Roborazzi's verdict for the capture, copied by the kit from its CaptureResult (Roborazzi 1.77.0). */
export interface RoborazziVerdict {
  type: 'added' | 'changed' | 'unchanged' | 'recorded';
  diffPercentage: number | null; // of a changed capture: the pixels that differ, in percent (0 to 100), which the kit computes from Roborazzi's fraction; null otherwise
  golden: string | null; // goldenFile, actualFile, compareFile as Roborazzi reports them (absolute, or relative to the module)
  actual: string | null;
  compare: string | null;
}
export interface RenderUnitResult {
  version: 1;
  run: string;
  engine: 'jvm' | 'emulator';
  component: string;
  state: string;
  // always MatrixConfig.key (`<brand>.<appearance>.<direction>.<textSize>.<locale>`), never Plan 2's comma-separated configKey
  matrixKey: string;
  // `path`: this run's capture, relative to the run folder; `roborazzi`: the JVM run's verdict, null on the emulator
  screenshot: { path: string; roborazzi: RoborazziVerdict | null } | null;
  a11y: AtfResult[] | null; // null: ATF did not run (izzyds.a11y=off, or unavailable)
  // ATF's own evidence that it ran on the screen: whether its run over the view hierarchy completed, and how many checks
  // it ran there (the applicable checks it evaluated, suppressed ones included). Both null exactly when a11y is null.
  a11yCompleted: boolean | null;
  a11yChecksRun: number | null;
  // the contrast of the unit's text, measured by the kit's JVM run as it is drawn (the kit's RenderModel.kt). null: it was
  // not measured (always so on the emulator); absent: a kit older than the measurement wrote the result.
  textContrast?: TextContrast | null | undefined;
  pseudoApplied: boolean | null; // for en-XA / ar-XB configs: whether the pseudo-locale canary resolved; null otherwise
  error: string | null; // the throwable's text when rendering this unit failed
}
export interface PlannedRun {
  version: 1;
  run: string;
  engine: 'jvm' | 'emulator';
  planned: { component: string; state: string; matrixKey: string }[];
}
export interface GalleryList {
  version: 1;
  run: string;
  entries: { component: string; state: string }[];
}

const KOTLIN_INT = 2 ** 31 - 1; // the kit's numbers

export /** A digest as izzy-ds writes them (`sha256`). */
const digestSchema = z.string().regex(/^sha256:[0-9a-f]{64}$/);

/**
 * The label [element] as the kit writes it in a name (ElementNames.kt): cut to one character more than an exception can use,
 * where a pair of surrogates that the cut divides is a "?" in the file's UTF-8.
 */
const asName = (element: string): string => element.slice(0, MAX_ELEMENT_NAME + 1).replace(/[\uD800-\uDBFF]$/, '?');

/** What of [a]'s fields about its element does not go with its kind; null when they all do. */
function atfShape(a: Pick<AtfResult, 'check' | 'element' | 'elementKind' | 'elementName' | 'elementPlace' | 'elementUnplaced' | 'elementId' | 'elementWindow'>): { key: string; message: string } | null {
  const { elementKind: kind, elementName: name, elementPlace: placed, elementUnplaced: why, elementId: id } = a;
  if (kind === 'none') {
    const label = a.check === 'WindowNotRead' ? `window ${a.elementWindow}` : 'none';
    if (a.element !== label) return { key: 'element', message: `no element, with a label other than ${label}` };
    if (id !== null || name !== null || placed !== null || why !== null) return { key: 'elementKind', message: 'no element, with a number, a name, a place or a reason of one' };
    return null;
  }
  if (id === null) return { key: 'elementId', message: 'an element without its number' };
  if (kind === 'class') {
    // a check of the file only: nothing reads the number out of the label
    if (!a.element.startsWith('class:') || !a.element.endsWith(`#${id}`)) return { key: 'element', message: "a label that is not the element's class and number" };
    if (name !== null) return { key: 'elementName', message: 'a name, of an element printed by its class' };
    if (placed !== null) return { key: 'elementPlace', message: 'a place among a name, of an element without one' };
    if (why === 'virtual') return { key: 'elementUnplaced', message: 'a reason that is about a shared name, of an element without one' };
    return null;
  }
  if (name === null) return { key: 'elementName', message: 'a named element without its name' };
  if (name.name !== asName(a.element)) return { key: 'elementName', message: 'another name than the one the element is printed by' };
  if ((placed === null) === (why === null)) return { key: 'elementPlace', message: 'a named element with neither a place nor a reason, or with both' };
  return null;
}

/** The first of [results] that says something else of an element than an earlier one does, and what; null when none does. A row of the kit before #214 has no number to know its element by. */
function contradiction(results: readonly AtfResult[]): { index: number; key: string; message: string } | null {
  const seen = new Map<string, AtfResult>();
  for (const [index, a] of results.entries()) {
    if (a.elementId == null) continue;
    const id = `${a.elementWindow} ${a.elementId}`;
    const first = seen.get(id) ?? a;
    seen.set(id, first);
    for (const key of ['elementKind', 'element', 'elementName', 'elementPlace', 'elementUnplaced'] as const) {
      if (JSON.stringify(a[key]) !== JSON.stringify(first[key])) return { index, key, message: `another ${key} than an earlier result gives element ${a.elementId} of window ${a.elementWindow}` };
    }
  }
  return null;
}

// the count has the element itself in it (`settled` in ElementNames.kt)
const elementNameSchema = z.strictObject({ name: z.string(), count: z.number().int().min(1).max(KOTLIN_INT) });

const atfFields = z.strictObject({
  check: z.string().regex(ATF_CHECK),
  type: z.enum(['ERROR', 'WARNING', 'INFO', 'NOT_RUN', 'RESOLVED', 'SUPPRESSED']),
  id: z.number().int().min(0),
  element: text,
  elementOrAncestorNotEnabled: z.boolean(),
  elementAgainstScrollableEdge: z.boolean(),
  elementFullSize: z.strictObject({ width: z.number().int().min(0), height: z.number().int().min(0), cut: z.boolean() }).nullable(),
  message: z.string(),
  elementName: elementNameSchema.nullable(),
  elementPlace: z.number().int().min(1).max(KOTLIN_INT).nullable(),
  elementText: z.string().max(MAX_TEXT + 1).nullable().optional(),
  elementTextCount: z.number().int().min(1).max(KOTLIN_INT).nullable().optional(),
  elementTextDigest: digestSchema.nullable().optional(),
  elementWindow: z.number().int().min(1).max(KOTLIN_INT),
  elementKind: z.enum(['name', 'class', 'none']),
  elementUnplaced: z.enum(['virtual', 'element-changed', 'tree-changed', 'tree-unread', 'windows-changed']).nullable(),
  elementId: z.number().int().min(0).max(KOTLIN_INT).nullable(),
});
const atfResultSchema = atfFields.superRefine((a, ctx) => {
  const odd = atfShape(a);
  if (odd !== null) ctx.addIssue({ code: 'custom', message: odd.message, path: [odd.key] });
}).refine((a) => a.elementName === null || a.elementPlace === null || a.elementPlace <= a.elementName.count, { // it counts every element the place is among
  message: 'a place larger than the count of elements with that name', path: ['elementPlace'] }) satisfies z.ZodType<AtfResult>;

const verdictSchema = z.strictObject({
  type: z.enum(['added', 'changed', 'unchanged', 'recorded']),
  diffPercentage: z.number().finite().min(0).max(100).nullable(),
  golden: text.nullable(),
  actual: text.nullable(),
  compare: text.nullable(),
}) satisfies z.ZodType<RoborazziVerdict>;

const engineSchema = z.enum(['jvm', 'emulator']);
const runSchema = z.string().regex(RUN_ID);

const colourSchema = z.string().regex(/^#[0-9a-f]{6}$/);
const kotlinCount = z.number().int().min(0).max(KOTLIN_INT);
const windowSchema = z.number().int().min(1);
const pieceOfText = z.string().max(MAX_TEXT + 1);
const place = text.max(400);
const reasonInWords = text.max(2_000);
const textContrastSchema = z.strictObject({
  texts: z.array(z.strictObject({
    text: pieceOfText.min(1), element: place, window: windowSchema, inactive: z.boolean(), sizeSp: z.number().min(0), bold: z.boolean(), weightKnown: z.boolean(),
    foreground: colourSchema, background: colourSchema, ratio: z.number().min(1).max(21),
    elementName: z.strictObject({ name: z.string(), count: kotlinCount, texts: kotlinCount }).nullable().optional(),
    outlinedRatio: z.number().min(1).max(21).nullable().optional(),
  })).max(MAX_TEXTS),
  notVerified: z.array(z.strictObject({ text: pieceOfText, element: place, window: windowSchema, reason: text.max(100), detail: reasonInWords })).max(MAX_TEXTS),
  strayPixels: z.number().int().min(0),
  elements: z.array(z.strictObject({ text: pieceOfText.min(1), count: kotlinCount, measured: kotlinCount, digest: digestSchema.nullable().optional(), outlined: z.number().min(1).max(21).nullable().optional() })).max(MAX_TEXTS),
  behindDim: kotlinCount,
  problem: reasonInWords.nullable(),
});

export const renderUnitResultSchema = z.strictObject({
  version: z.literal(1),
  run: runSchema,
  engine: engineSchema,
  component: identity,
  state: identity,
  matrixKey: identity,
  screenshot: z.strictObject({ path: text, roborazzi: verdictSchema.nullable() }).nullable(),
  a11y: z.array(atfResultSchema).nullable(),
  a11yCompleted: z.boolean().nullable(),
  a11yChecksRun: z.number().int().min(0).nullable(),
  textContrast: textContrastSchema.nullable().optional(),
  pseudoApplied: z.boolean().nullable(),
  error: z.string().nullable(),
}).refine((r) => (r.a11y === null) === (r.a11yCompleted === null) && (r.a11y === null) === (r.a11yChecksRun === null), {
  message: 'a11y, a11yCompleted and a11yChecksRun are null together or not at all',
  path: ['a11y'],
}).superRefine((r, ctx) => {
  const odd = contradiction(r.a11y ?? []);
  if (odd === null) return;
  ctx.addIssue({ code: 'custom', path: ['a11y', odd.index, odd.key], message: odd.message });
}) satisfies z.ZodType<RenderUnitResult>;

export const plannedRunSchema = z.strictObject({
  version: z.literal(1),
  run: runSchema,
  engine: engineSchema,
  planned: z.array(z.strictObject({ component: identity, state: identity, matrixKey: identity })),
}) satisfies z.ZodType<PlannedRun>;

export const galleryListSchema = z.strictObject({
  version: z.literal(1),
  run: runSchema,
  entries: z.array(z.strictObject({ component: identity, state: identity })),
}) satisfies z.ZodType<GalleryList>;

/** The identity of one rendered unit (without its check), as a map key. */
export const unitKey = (component: string, state: string, matrixKey: string): string => JSON.stringify([component, state, matrixKey]);
/** The identity of one gallery entry, as a map key. */
export const entryKey = (component: string, state: string): string => JSON.stringify([component, state]);

export interface RunFolderRead {
  written: boolean; // the folder exists
  results: Map<string, RenderUnitResult>; // unitKey → the one result this run wrote for it
  unitProblems: Map<string, string[]>; // unitKey → why what was found for it is not believed
  problems: string[]; // what can't be tied to a unit
  planned: Set<string> | null; // unitKeys; null when no planned file of this run was found
  gallery: Set<string> | null; // entryKeys; null when no gallery file of this run was found
  olderKit: boolean; // a result of this run has a row of an older kit (isOlder), so none of the run's is judged
  cut: boolean; // the read budget stopped the scan: a file for any unit may be unseen, so none of these answers passes
}

export const emptyRead = (): RunFolderRead => ({ written: false, results: new Map(), unitProblems: new Map(), problems: [], planned: null, gallery: null, olderKit: false, cut: false });

/**
 * The value of a kit file's JSON, and whether an object in it repeats a member name. JSON.parse keeps the last copy, so a
 * finding followed by an empty list of the same name would read as a clean result: such a file is not believed, and its
 * value only names the unit its problem belongs to. Throws where JSON.parse does.
 */
function parseKitJson(body: string): { value: unknown; refused: string | null } {
  const value = JSON.parse(body) as unknown;
  const source = readJsonSource(body);
  if (source.ok) return { value, refused: null };
  return { value, refused: source.reason === 'duplicate-key' ? 'repeats a member name, which JSON readers read differently' : `is not readable JSON (${source.reason})` };
}

const addTo = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);
const errCode = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

// The unit a file names, when it names one (even a file the schema refuses), so its problem lands on that unit. A name
// that can't be an identity names none: the problem is then the file's alone, and no id is built from it.
function namedUnit(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const part = (x: unknown): x is string => typeof x === 'string' && identityText(x);
  return part(v.component) && part(v.state) && part(v.matrixKey) ? unitKey(v.component, v.state, v.matrixKey) : null;
}

// An accessibility result as the kits before #214 wrote it: without the four keys that came together then, and before #173 without
// a name and a place. It says neither its window nor why it has no place, so an exception or a baseline entry could take it for
// another's. A result with some of the four is malformed.
const beforeWindows = atfFields.omit({ elementKind: true, elementWindow: true, elementUnplaced: true, elementId: true })
  .extend({ elementName: elementNameSchema.extend({ count: z.number().int().min(0).max(KOTLIN_INT) }).nullable().optional(), elementPlace: atfFields.shape.elementPlace.optional() });

/**
 * Whether [a] is an accessibility result as only an older kit writes it: as before #214, or, as the kit before #235 wrote a
 * tagged element of a preview, a whole result printed by its class but for a name of its own beside it. Any other that this kit
 * can't write says nothing of the kit: it is malformed.
 */
function isOlder(a: unknown): boolean {
  if (beforeWindows.safeParse(a).success) return true;
  const row = atfFields.safeParse(a).data;
  const own = row?.elementName?.name ?? '';
  return row?.elementKind === 'class' && own !== '' && own.length <= MAX_ELEMENT_NAME + 1 && atfResultSchema.safeParse({ ...row, elementName: null }).success;
}

/**
 * The result file `value` read by today's schema but for its rows of an older kit ([isOlder]), and whether it has any: they hide
 * nothing else that is wrong in it, which is named by its place in the file.
 */
function parseResult(value: unknown): { result: RenderUnitResult; older: boolean } | { wrong: string } {
  const whole = renderUnitResultSchema.safeParse(value);
  if (whole.success) return { result: whole.data, older: false };
  const rows: unknown = (value as { a11y?: unknown } | null)?.a11y;
  const today = Array.isArray(rows) ? [...rows.keys()].filter((i) => !isOlder(rows[i])) : [];
  const older = Array.isArray(rows) && today.length < rows.length;
  const parsed = older ? renderUnitResultSchema.safeParse({ ...(value as object), a11y: today.map((i) => rows[i] as unknown) }) : whole;
  if (!parsed.success) {
    const { path: at, message } = parsed.error.issues[0]!;
    const inFile = older && at[0] === 'a11y' && typeof at[1] === 'number' ? ['a11y', today[at[1]], ...at.slice(2)] : at;
    return { wrong: `${inFile.join('.') || '(root)'}: ${message}` };
  }
  const odd = older ? contradiction(rows as AtfResult[]) : null; // each row is whole by now
  return odd === null ? { result: parsed.data, older } : { wrong: `a11y.${odd.index}.${odd.key}: ${odd.message}` };
}

/**
 * Reads the run folder `dir` (repo-relative to `root`). Provenance is the folder, never a clock: the JVM run's folder is
 * made by this run alone (it fails if it exists) under a fresh run id, and every file must name that id. A folder that
 * is a link is not read.
 */
export async function readRunFolder(
  root: string,
  dir: string,
  runId: string,
  engine: 'jvm' | 'emulator',
  budget: ReadBudget = new ReadBudget(),
): Promise<RunFolderRead> {
  const read = emptyRead();
  let top: string;
  try {
    if ((await lstat(path.join(root, dir))).isSymbolicLink()) {
      read.problems.push(`${dir} is a link, not the run's folder; nothing in it is read`);
      return read;
    }
    top = await resolveInside(root, dir);
    await readdir(top);
  } catch (err) {
    if (errCode(err) === 'ENOENT' || errCode(err) === 'ENOTDIR') return read;
    throw err;
  }
  read.written = true;
  const seen = new Map<string, string>(); // unitKey → the file that answered it
  const twice = new Set<string>();

  const visit = async (relDir: string, depth: number): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(path.join(top, ...relDir.split('/').filter(Boolean)), { withFileTypes: true });
    } catch (err) {
      problem('run', null, `${relDir || '.'}: can't be listed (${errCode(err) ?? (err as Error).message})`);
      return;
    }
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (!budget.entry()) {
        read.cut = true;
        return;
      }
      const rel = relDir === '' ? e.name : `${relDir}/${e.name}`;
      if (e.isSymbolicLink()) {
        problem('run', null, `${rel}: a link in the run folder; the kit writes files, never links, so it is not read`);
        continue;
      }
      if (e.isDirectory()) {
        if (depth >= MAX_DEPTH) problem('run', null, `${rel}: deeper than ${MAX_DEPTH} folders; not read`);
        else await visit(rel, depth + 1);
        continue;
      }
      if (!e.isFile() || !e.name.endsWith('.json') || (depth === 0 && e.name === MODULE_RECORD)) continue;
      await readOne(rel, depth === 0);
    }
  };

  const readOne = async (rel: string, atTop: boolean): Promise<void> => {
    const kind = atTop && /^planned-.*\.json$/.test(path.posix.basename(rel)) ? 'planned' : atTop && /^gallery-.*\.json$/.test(path.posix.basename(rel)) ? 'gallery' : 'result';
    const where = `${dir}/${rel}`;
    let value: unknown;
    let refused: string | null;
    try {
      const cap = Math.min(MAX_FILE, budget.allowance());
      if (cap === 0) {
        read.cut = true;
        return budget.spend(0, true);
      }
      const { text: body, tooLarge } = await readTextCapped(root, where, cap);
      budget.spend(tooLarge ? cap + 1 : Buffer.byteLength(body), tooLarge && cap < MAX_FILE);
      if (tooLarge && cap < MAX_FILE) {
        read.cut = true;
        return;
      }
      if (tooLarge) return problem(kind, null, `${rel}: larger than ${MAX_FILE} bytes; not read`);
      ({ value, refused } = parseKitJson(body));
    } catch (err) {
      return problem(kind, null, `${rel}: not valid JSON or not readable (${(err as Error).message})`);
    }
    const unit = namedUnit(value);
    if (refused !== null) return problem(kind, unit, `${rel}: ${refused}`);
    if (kind === 'result') {
      const parsed = parseResult(value);
      if ('wrong' in parsed) return problem(kind, unit, `${rel}: not an izzy-ds render result of version 1 (${parsed.wrong})`);
      const r = parsed.result;
      if (r.run !== runId) return problem(kind, unit, `${rel}: written by run "${r.run}", not this run "${runId}"`);
      if (r.engine !== engine) return problem(kind, unit, `${rel}: written by engine "${r.engine}", not "${engine}"`);
      const key = unitKey(r.component, r.state, r.matrixKey);
      const name = resultFile(r.component, r.state, r.matrixKey);
      if (rel !== name) return problem(kind, key, `${rel}: not where the kit writes this unit's result (${name}, from its identity)`);
      if (parsed.older) {
        read.olderKit = true;
        return;
      }
      const first = seen.get(key);
      if (first !== undefined) {
        twice.add(key);
        return problem(kind, key, `two results for one unit: ${first} and ${rel}`);
      }
      seen.set(key, rel);
      read.results.set(key, r);
      return;
    }
    const parsed = (kind === 'planned' ? plannedRunSchema : galleryListSchema).safeParse(value);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      return problem(kind, null, `${rel}: not an izzy-ds ${kind} file of version 1 (${issue.path.join('.') || '(root)'}: ${issue.message})`);
    }
    const data = parsed.data;
    if (data.run !== runId) return problem(kind, null, `${rel}: written by run "${data.run}", not this run "${runId}"`);
    if ('planned' in data) {
      if (data.engine !== engine) return problem(kind, null, `${rel}: written by engine "${data.engine}", not "${engine}"`);
      read.planned ??= new Set();
      for (const p of data.planned) read.planned.add(unitKey(p.component, p.state, p.matrixKey));
    } else {
      read.gallery ??= new Set();
      for (const g of data.entries) read.gallery.add(entryKey(g.component, g.state));
    }
  };

  // past the diagnostics cap a unit still gets its error (a short shared text); a run problem is only counted
  const problem = (kind: string, unit: string | null, why: string): void => {
    const keep = budget.note();
    if (kind === 'result' && unit !== null) addTo(read.unitProblems, unit, keep ? why : BUDGET_NOTE);
    else if (keep) read.problems.push(why);
  };

  await visit('', 0);
  for (const key of twice) read.results.delete(key);
  for (const key of read.unitProblems.keys()) read.results.delete(key); // a unit with a file not believed has no answer
  return read;
}

/** The kit's run record, written at the top of the run folder by a task that runs before the tests, in both run modes. */
export const MODULE_RECORD = 'module.json';
/**
 * The ATF on the classpath of the run's tests, as Gradle resolved it (the highest version anything asks for), and who asked
 * for that very version: a library's coordinates or `project <path>`, none where a version range or a rule of the build set it. `version` is
 * null where Gradle found no ATF.
 */
export type RunAtf = { version: string | null; requestedBy: string[] };
export interface ModuleRecord {
  version: 1;
  run: string;
  module: string; // the Gradle project path, as -P/the task path names it (":app")
  projectDir: string; // absolute: Project.projectDir
  buildDir: string; // absolute: Project.layout.buildDirectory
  atf?: RunAtf; // absent from a kit older than #178
}
// The refusal prints the version and who asked for it, so neither may be a file's path (#178): a version, Maven
// coordinates, or a Gradle project path. A version is spelled in any way without a path's separator, a colon, white space
// (a line or paragraph separator is some) or a control character: a legitimate build is never refused for one. A
// project's name may hold a space (Gradle 9.7.1 takes it).
const VERSION = String.raw`[^/\\:\s\p{Cc}]+`;
const atfVersion = z.string().regex(new RegExp(`^${VERSION}$`, 'u'));
const atfRequester = z.union([
  z.string().regex(new RegExp(`^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:${VERSION}$`, 'u')),
  z.string().regex(/^project (?::|(?::[^:/\\<>"?*|\p{Cc}\u2028\u2029]+)+)$/u),
]);
export const moduleRecordSchema = z.strictObject({
  version: z.literal(1),
  run: runSchema,
  module: text,
  projectDir: text,
  buildDir: text,
  atf: z.union([
    z.strictObject({ version: atfVersion, requestedBy: z.array(atfRequester) }),
    z.strictObject({ version: z.null(), requestedBy: z.array(atfRequester).max(0) }),
  ]).optional(),
}) satisfies z.ZodType<ModuleRecord>;

/** `atf` is null for the record of an older kit, which does not say it. */
export type RecordRead = { ok: true; projectDir: string; buildDir: string; atf: RunAtf | null } | { ok: false; missing: boolean; detail: string };

// An absolute folder the kit reported, as the repo-relative POSIX path of where it really is: resolved as reported (the
// system follows a link before a ".." after it, which normalising the text first would not), an existing folder, below
// the real repository root.
async function repoFolder(root: string, abs: string): Promise<string | null> {
  if (!path.isAbsolute(abs)) return null;
  try {
    const real = await realpath(abs);
    const rel = path.relative(await realpath(root), real);
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return (await stat(real)).isDirectory() ? rel.split(path.sep).join('/') : null;
  } catch {
    return null; // missing, or not to be resolved
  }
}

/**
 * The run record in the run folder `dir`: this run's, for the module asked, with both folders inside the repository.
 * Where the module and its build output live is taken from it, never from the module path.
 */
export async function readModuleRecord(root: string, dir: string, runId: string, module: string): Promise<RecordRead> {
  const rel = `${dir}/${MODULE_RECORD}`;
  let value: unknown;
  let refused: string | null;
  try {
    if ((await lstat(path.join(root, rel))).isSymbolicLink()) return { ok: false, missing: false, detail: `${rel} is a link; the kit writes files, never links` };
    const { text: body, tooLarge } = await readTextCapped(root, rel, 64 * 1024);
    if (tooLarge) return { ok: false, missing: false, detail: `${rel} is larger than 64 KiB` };
    ({ value, refused } = parseKitJson(body));
  } catch (err) {
    if (errCode(err) === 'ENOENT') return { ok: false, missing: true, detail: `the run wrote no ${rel}` };
    return { ok: false, missing: false, detail: `${rel}: not valid JSON or not readable (${(err as Error).message})` };
  }
  if (refused !== null) return { ok: false, missing: false, detail: `${rel}: ${refused}` };
  const parsed = moduleRecordSchema.safeParse(value);
  if (!parsed.success) return { ok: false, missing: false, detail: `${rel}: not an izzy-ds run record of version 1` };
  const r = parsed.data;
  if (r.run !== runId) return { ok: false, missing: false, detail: `${rel}: written by run "${r.run}", not this run "${runId}"` };
  if (r.module !== module) return { ok: false, missing: false, detail: `${rel}: names the module ${r.module}, not ${module}` };
  const projectDir = await repoFolder(root, r.projectDir);
  const buildDir = await repoFolder(root, r.buildDir);
  if (projectDir === null) return { ok: false, missing: false, detail: `${rel}: the module folder ${JSON.stringify(r.projectDir)} is not a folder inside the repository` };
  if (buildDir === null) return { ok: false, missing: false, detail: `${rel}: the build folder ${JSON.stringify(r.buildDir)} is not a folder inside the repository` };
  return { ok: true, projectDir, buildDir, atf: r.atf ?? null };
}

export type Checked = { ok: true; file: string } | { ok: false; detail: string; missing?: true };

/** A screenshot path from a result: a PNG file inside the run folder `dir`; `file` is relative to that folder. A file
 * or folder the system refuses (EACCES, say) is this screenshot's failure, never a throw. */
export async function screenshotFile(root: string, dir: string, reported: string, budget: ReadBudget = new ReadBudget()): Promise<Checked> {
  try {
    return await checkScreenshot(root, dir, reported, budget);
  } catch (err) {
    return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} can't be read (${(err as Error).message})` };
  }
}

/** The size of the file a result's screenshot path names, read by nobody: 0 where there is none inside the run folder. */
export async function screenshotSize(root: string, dir: string, reported: string): Promise<number> {
  try {
    const top = await resolveInside(root, dir);
    const place = await screenshotPlace(top, dir, reported);
    if (!place.ok) return 0;
    const st = await stat(path.join(top, place.file));
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

/** Where a screenshot path leads: a .png inside the run folder, or why not. */
async function screenshotPlace(top: string, dir: string, reported: string): Promise<Checked> {
  const abs = reportedToAbsolute(reported, top);
  if (abs.kind === 'unresolvable') return { ok: false, detail: `the screenshot path ${abs.detail}` };
  const found = await resolveToolPath(top, abs.path);
  if (found.kind === 'outside-root') return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} is outside the run folder ${dir}` };
  if (found.kind === 'missing') return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} is missing` };
  if (found.kind === 'unresolvable') return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} can't be resolved: ${found.detail}` };
  if (!/\.png$/i.test(found.file)) return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} is not a .png file` };
  return { ok: true, file: found.file };
}

async function checkScreenshot(root: string, dir: string, reported: string, budget: ReadBudget): Promise<Checked> {
  const found = await screenshotPlace(await resolveInside(root, dir), dir, reported);
  if (!found.ok) return found;
  const cap = Math.min(MAX_PNG, budget.allowance());
  const overBudget = { ok: false as const, detail: `the screenshot ${JSON.stringify(reported)} was not read: the run's read budget is spent` };
  if (cap === 0) {
    budget.spend(0, true);
    return overBudget;
  }
  const png = await readBytesCapped(root, `${dir}/${found.file}`, cap);
  budget.spend(png.tooLarge ? cap + 1 : png.bytes.length, png.tooLarge && cap < MAX_PNG);
  if (png.tooLarge && cap < MAX_PNG) return overBudget;
  if (png.tooLarge) return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} is larger than ${MAX_PNG} bytes; not read` };
  const why = notPng(png.bytes);
  if (why !== null) return { ok: false, detail: `the screenshot ${JSON.stringify(reported)} is not a PNG image (${why})` };
  return { ok: true, file: found.file };
}

/** The largest capture read (a full-screen capture at the largest text size is well under it). */
export const MAX_PNG = 16 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IEND_CRC = 0xae426082; // the CRC of the empty IEND chunk, the same in every PNG

/**
 * Why `b` is not a whole PNG file, or null: the signature, then chunk after chunk (length, type, data, CRC) to the end
 * of the file: IHDR first (length 13, non-zero width and height), at least one IDAT with data, and the empty IEND last,
 * with nothing after it (PNG spec, ISO/IEC 15948 §5.2, §5.3, §11.2), so a file cut short anywhere is caught. No CRC is
 * computed and the pixels are not decoded: the kit has no PNG library and the check needs none. Each step moves at least
 * 12 bytes on, so the walk is bounded by the file's size (MAX_PNG).
 */
export function notPng(b: Uint8Array): string | null {
  if (b.length === 0) return 'an empty file';
  if (!PNG_SIGNATURE.every((x, i) => b[i] === x)) return 'no PNG signature';
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let image = false;
  for (let at = 8; b.length - at >= 12; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
    if (at === 8 && (type !== 'IHDR' || length !== 13)) return 'no IHDR chunk first';
    if (!/^[A-Za-z]{4}$/.test(type)) return 'a chunk whose type is not four letters';
    if (length > b.length - at - 12) return `cut short inside the ${type} chunk`;
    if (at === 8 && (view.getUint32(16) === 0 || view.getUint32(20) === 0)) return 'a width or height of 0';
    if (type === 'IDAT' && length > 0) image = true;
    if (type === 'IEND') {
      if (length !== 0 || view.getUint32(at + 8) !== IEND_CRC) return 'a damaged IEND chunk';
      if (at + 12 !== b.length) return 'bytes after the IEND chunk';
      return image ? null : 'no IDAT chunk with data, so no image';
    }
    at += 12 + length;
  }
  return 'cut short: it does not end with the IEND chunk';
}

/**
 * Why a path that does not exist could not become a file of the repository, or null when it could: its deepest existing
 * ancestor, resolved, is the real repository root or below it (so the root may be spelled through a link), and nothing
 * past that ancestor is ".." or a link, which would lead somewhere the ancestor does not say.
 */
async function missingElsewhere(root: string, abs: string): Promise<string | null> {
  const rootReal = await realpath(root);
  let at = abs;
  for (;;) {
    try {
      const rel = path.relative(rootReal, await realpath(at));
      return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? 'is outside the repository' : null;
    } catch (err) {
      if (errCode(err) !== 'ENOENT' && errCode(err) !== 'ENOTDIR') return `can't be resolved (${errCode(err) ?? (err as Error).message})`;
    }
    if (path.basename(at) === '..' || path.dirname(at) === at) return 'is outside the repository, or may be: ".." follows a folder that does not exist';
    if (await lstat(at).then(() => true, () => false)) return 'goes through a link that leads nowhere';
    at = path.dirname(at);
  }
}

/** A path Roborazzi reported (absolute, or relative to the module folder `moduleAbs`): a file in the repository. A
 * folder the system refuses to list is this path's failure, never a throw. */
export async function reportedRepoFile(root: string, moduleAbs: string, reported: string): Promise<Checked> {
  try {
    return await checkReported(root, moduleAbs, reported);
  } catch (err) {
    return { ok: false, detail: `${JSON.stringify(reported)} can't be read (${(err as Error).message})` };
  }
}

async function checkReported(root: string, moduleAbs: string, reported: string): Promise<Checked> {
  const abs = reportedToAbsolute(reported, moduleAbs);
  if (abs.kind === 'unresolvable') return { ok: false, detail: abs.detail };
  const found = await resolveToolPath(root, abs.path);
  if (found.kind === 'file') return { ok: true, file: found.file };
  if (found.kind === 'unresolvable') return { ok: false, detail: found.detail };
  const elsewhere = found.kind === 'outside-root' ? 'is outside the repository' : await missingElsewhere(root, abs.path);
  if (elsewhere !== null) return { ok: false, detail: `${JSON.stringify(reported)} ${elsewhere}` };
  return { ok: false, detail: `${JSON.stringify(reported)} is missing`, missing: true };
}
