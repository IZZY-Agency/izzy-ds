// The web rendered stage (Plan 4 Task 12): render each component state and route of the tier's matrix with the
// project's Playwright, and judge it with axe, the pseudo-locale text check, the screenshot comparison, the motion pass
// and (at the DESIGN.md projection) impeccable's rendered rules.
//
// runRendered builds the project (IZZY_DS_PSEUDO=1), starts its server (or serves a built Storybook), writes the plan,
// runs `playwright test` with the kit's config and spec, and maps each unit's outcome to CheckUnitResults: the component
// unit (axe, pseudo-locale, motion, impeccable) and its '#screenshot' unit, and in the default look a '#reflow',
// a '#text-spacing' and an '#axe-320' unit, which have page visits of their own: at 320 px (reflow.ts), with the text spacing a
// reader may set (text-spacing.ts), and at 320 px for axe (issue #270); routes split the same way, without axe. Forced colours are
// not judged: axe reads the author's colours, not what is painted under forced colours (PR #60). The server stops in a `finally`.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AdapterContext } from '../../../core/adapter.js';
import { readBytesSafe, readTextSafe, removeTreeSafe, resolveInside, sha256, writeFileSafe } from '../../../core/safe-fs.js';
import type { Spec } from '../../../core/seams.js';
import type { CheckUnitResult, Finding, Gap, RenderConfig, Tier } from '../../../core/types.js';
import type { UnjudgedItems } from '../../../core/unjudged.js';
import { fingerprintAll } from '../../../check/baseline.js';
import { withHint } from '../../../check/hints.js';
import { renderedUnitId } from '../../../check/units.js';
import { pseudoLocaleOf, type WebOptions } from '../options.js';
import { classifyProject, readWebProject, type WebProject } from '../project.js';
import type { TextItem } from '../pseudo/classify.js';
import { promote, runImpeccable, toFinding, type ImpeccableFinding } from '../source/impeccable-run.js';
import { binOf } from '../tools.js';
import { webDistDir, type ThemesManifest } from '../tokens/output.js';
import { entryUrl, galleryEntries, splitCollisions, routeUrl, type GalleryEntry } from './gallery.js';
import { homeFilesCommand } from '../../../core/layout.js';
import { cliCommand } from '../../../lifecycle/package.js';
import { missingChromium, missingChromiumDetail } from './browser.js';
import { impeccableBrowserEnv } from './impeccable-browser.js';
import { loopingAnimationConfig } from './looping-animations.js';
import { notWithin, within } from './page-clock.js';
import { defaultLooks, renderMatrix } from './matrix.js';
import { REFLOW_RULE, type ReflowFault } from './reflow.js';
import { TEXT_SPACING, TEXT_SPACING_RULE, type TextSpacingFault } from './text-spacing.js';
import {
  AXE_RULES, OWN_VISIT, PLAN_ENV, resultFile, RUNS_DIR, SCREENSHOTS_DIR, screenshotsComparable, UPDATE_ENV, type RenderCheck, type RenderPlan,
  type RenderUnit, type RunLayout, type UnitOutcome,
} from './plan-file.js';
import { runBuild, startServer, type Running } from './server.js';
import { serveStatic } from './static-server.js';
import { previewEnforcesA11y, projectA11yTags, runStorybookA11y, uncheckedTags, type StoryA11yResult } from './storybook-a11y.js';
import { hostTag, newRun } from './run-folder.js';
import { afterError, ANSI, leftRunning, spawnRunner, tail } from './spawn-runner.js';

export { screenshotsComparable };

/** The kit files the runner loads, at the repo root (Global Constraints); Task 15's install steps write them. */
export const KIT_CONFIG = '.izzy-ds/web/playwright.config.mjs';
export const KIT_SPEC = '.izzy-ds/web/rendered.spec.mjs';

/** The not-run unit of a web app with no rendered options (the unit setup excuses with a gap). */
export const RENDERED_SETUP_UNIT = 'web:rendered:setup';
const SETUP = RENDERED_SETUP_UNIT;
const SPECS = 'web:rendered:specs';
const BROWSER = 'web:rendered:browser';
// The project's own build and server: an operational failure, each its own error unit with its detail (issue #33;
// PR #47 review W01): exit 2 at every enforcement level, never excused by a gap
const BUILD = 'web:rendered:build';
const SERVER = 'web:rendered:server';
const GALLERY = 'web:rendered:gallery';
// a call that owes the platform-wide answer, for a project with no route: nothing platform-wide to render
const ROUTES = 'web:rendered:routes';
const IMPECCABLE = 'web:rendered:impeccable';
const STORYBOOK_A11Y = 'web:rendered:storybook-a11y';
const STORYBOOK_A11Y_LEVEL = 'web:rendered:storybook-a11y:wcag-level';
const NOT_LINUX = 'screenshots compare only on linux (the pinned CI image)';
const NO_AXE_320 = "axe did not run at 320 CSS px wide: in a Storybook gallery Storybook's own addon runs it, at its own width";
const NOT_WIRED = 'pseudo-locale not loaded on this page';
const A11Y_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const A11Y_AAA = ['wcag2aaa', 'wcag21aaa'];
const RUNNER_GRACE_MS = 10_000; // the runner's browsers close on its SIGTERM; SIGKILL after this

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const plain = (unit: string, outcome: CheckUnitResult['outcome'], detail: string): CheckUnitResult => ({
  unit, scope: 'web', stage: 'rendered', outcome, findings: [], detail,
});
const sameConfig = (a: RenderConfig, b: RenderConfig) =>
  a.brand === b.brand && a.appearance === b.appearance && a.direction === b.direction && a.textSize === b.textSize && a.locale === b.locale;
/** The five-part configuration text of renderedUnitId, which route unit ids share. */
const configKey = (c: RenderConfig) => renderedUnitId('web', 'x', 'y', c).slice('web:rendered:x/y@'.length);
const routeUnitId = (template: string, c: RenderConfig) => `web:rendered:route:${template}@${configKey(c)}`;

// A screenshot name Playwright keeps as it is (it turns every other character into '-'), short, and unique through the
// hash of the unit id.
const safePart = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
function screenshotName(id: string, component: string, state: string, c: RenderConfig): string {
  const parts = [component, state, c.brand, c.appearance, c.direction, c.textSize, c.locale].map(safePart);
  return `${parts.join('-')}-${sha256(id).slice('sha256:'.length, 'sha256:'.length + 8)}`;
}

function parseThemes(text: string, file: string): ThemesManifest {
  const t = JSON.parse(text) as Partial<ThemesManifest> | null;
  const permutation = (p: unknown) => typeof p === 'object' && p !== null && typeof (p as { brand?: unknown }).brand === 'string' &&
    typeof (p as { appearance?: unknown }).appearance === 'string';
  if (t === null || typeof t !== 'object' || t.v !== 1 || !Array.isArray(t.brands) || !Array.isArray(t.appearances) || !permutation(t.default) ||
    !permutation(t.projection)) {
    throw new Error(`${file} is not an izzy-ds themes manifest (v 1, brands, appearances, default, projection)`);
  }
  return t as ThemesManifest;
}

/**
 * The plan's units: one per entry or route and configuration, and one unit of each OWN_VISIT check per entry or route ('axe-320':
 * per entry that isn't a story) and each of `looks` (defaultLooks; [] for a screenshot update, which judges nothing).
 */
export function planUnits(
  ctx: AdapterContext<WebOptions>, themes: ThemesManifest, configs: RenderConfig[], entries: GalleryEntry[], routes: string[], baseUrl: string, looks: RenderConfig[] = [],
): { units: RenderUnit[]; projection: RenderConfig } {
  const r = ctx.options.rendered!;
  const storybook = r.gallery.kind === 'storybook';
  const pseudo = pseudoLocaleOf(ctx.options, ctx.config);
  const loop = loopingAnimationConfig(configs, themes, ctx.config.sourceLocale);
  const checksAt = (c: RenderConfig, axe: boolean): RenderCheck[] => [
    'visual',
    ...(c.locale === pseudo ? (['pseudo'] as const) : []),
    ...(axe ? (['axe'] as const) : []),
    ...(loop !== undefined && sameConfig(c, loop) ? (['motion'] as const) : []),
  ];
  const units: RenderUnit[] = [];
  const entryUnit = (e: GalleryEntry, c: RenderConfig, checks: RenderCheck[]): RenderUnit => {
    const id = renderedUnitId('web', e.component, e.state, c);
    return { id, component: e.component, state: e.state, config: c, url: entryUrl(r.gallery, baseUrl, e, c), checks, screenshot: screenshotName(id, e.component, e.state, c), ...(storybook ? { gallery: 'storybook' as const } : {}) };
  };
  const routeUnit = (template: string, c: RenderConfig, checks: RenderCheck[]): RenderUnit => {
    const id = routeUnitId(template, c);
    return { id, component: template, state: 'route', config: c, url: routeUrl(template, baseUrl, c), checks, screenshot: screenshotName(id, template, 'route', c), route: template };
  };
  for (const e of entries) for (const c of configs) units.push(entryUnit(e, c, checksAt(c, !storybook)));
  for (const t of routes) for (const c of configs) units.push(routeUnit(t, c, checksAt(c, false)));

  for (const check of OWN_VISIT) {
    const own = (u: RenderUnit): RenderUnit => ({ ...u, id: checkUnitOf(u, check), screenshot: '' });
    // axe runs at 320 px where it runs at 1280: on a state, never on a Storybook story (Storybook's addon) or a route (#79)
    if (check === 'axe-320' && storybook) continue;
    for (const e of entries) for (const c of looks) units.push(own(entryUnit(e, c, [check])));
    if (check === 'axe-320') continue;
    for (const t of routes) for (const c of looks) units.push(own(routeUnit(t, c, [check])));
  }

  // impeccable's configuration, the DESIGN.md projection; a unit there that the matrix lacks carries only its findings
  const projection: RenderConfig = {
    brand: themes.default.brand, appearance: themes.projection.appearance, direction: 'ltr', textSize: 'default', locale: ctx.config.sourceLocale,
  };
  if (!configs.some((c) => sameConfig(c, projection))) {
    for (const e of entries) units.push(entryUnit(e, projection, []));
    for (const t of routes) units.push(routeUnit(t, projection, []));
  }
  const seen = new Set<string>();
  for (const u of units) {
    if (seen.has(u.id)) throw new Error(`two units have the id ${u.id}: two gallery entries or routes give one component, state and rendering`);
    seen.add(u.id);
  }
  return { units, projection };
}

/** The Playwright json report's error for each test (by title), and its run-wide error, if any. */
async function reportErrors(root: string, file: string): Promise<{ byTitle: Map<string, string>; runWide: string | null }> {
  const byTitle = new Map<string, string>();
  let report: unknown;
  try {
    report = JSON.parse(await readTextSafe(root, file));
  } catch {
    return { byTitle, runWide: null };
  }
  type Result = { status?: string; error?: { message?: string }; errors?: { message?: string }[] };
  type Suite = { specs?: { title?: string; tests?: { results?: Result[] }[] }[]; suites?: Suite[] };
  const walk = (s: Suite) => {
    for (const spec of s.specs ?? []) {
      const results = (spec.tests ?? []).flatMap((t) => t.results ?? []);
      const last = results.at(-1);
      const message = last?.error?.message ?? last?.errors?.[0]?.message ?? (last ? `the test ended ${last.status ?? 'without a status'}` : 'the test never ran');
      if (typeof spec.title === 'string') byTitle.set(spec.title, message.replace(ANSI, '').split('\n').filter((l) => l.trim() !== '').slice(0, 4).join(' '));
    }
    for (const child of s.suites ?? []) walk(child);
  };
  const r = report as { suites?: Suite[]; errors?: { message?: string }[] } | null;
  for (const s of r?.suites ?? []) walk(s);
  const first = r?.errors?.[0]?.message;
  return { byTitle, runWide: typeof first === 'string' ? first.replace(ANSI, '').split('\n').slice(0, 6).join(' ') : null };
}

async function readOutcome(root: string, id: string, results: string): Promise<UnitOutcome | null> {
  try {
    const o = JSON.parse(await readTextSafe(root, resultFile(id, results))) as UnitOutcome | null;
    return o !== null && typeof o === 'object' && o.id === id ? o : null;
  } catch {
    return null;
  }
}

// ---- outcomes to units ----

/**
 * The results of every planned unit: its outcome, or, when the run left none (a render that timed out, crashed or was
 * never reached), an error from `missing`. Every planned unit that carries a check gives at least one result (every
 * matrix unit carries `visual`), so a planned configuration is never silent: it passes, fails, errors or is not-run.
 * The core relies on this (rendered-exceptions.ts notJudgedBecause): one unit judged at a state stands for the state,
 * because a configuration the plan had and didn't render leaves an error or not-run unit there, never nothing.
 */
export function plannedResults(
  units: readonly RenderUnit[], outcomes: ReadonlyMap<string, UnitOutcome | null>, missing: (u: RenderUnit) => string,
  imp: ReadonlyMap<string, Impeccable>, comparable: boolean, update: string,
): CheckUnitResult[] {
  const byId = new Map(units.map((u) => [u.id, u]));
  const judged = (u: RenderUnit, wide?: AxeAtWide) => unitResults(u, outcomes.get(u.id) ?? { id: u.id, error: missing(u) }, imp.get(u.id), comparable, update, wide);
  // axe's findings at 1280 px as the state's own unit reports them in this run, at the look of `u`; undefined where that
  // unit is not in the run, runs no axe, could not run it or is an error, whatever its outcome holds
  const axeAtWide = (u: RenderUnit): AxeAtWide | undefined => {
    const wide = byId.get(renderedUnitId('web', u.component, u.state, u.config));
    if (wide === undefined || !wide.checks.includes('axe') || outcomes.get(wide.id)?.axeNotRun !== undefined) return undefined;
    const own = judged(wide).find((r) => r.unit === wide.id);
    return own === undefined || own.outcome === 'error' ? undefined
      : { findings: own.findings.filter((f) => f.rule.startsWith(AXE_RULES.axe)), atRest: outcomes.get(wide.id)?.axeUnrest === undefined, framesLeft: outcomes.get(wide.id)?.axeFramesLeft !== undefined };
  };
  return units.flatMap((u) => judged(u, u.checks.includes('axe-320') ? axeAtWide(u) : undefined));
}

/** The id of a unit's own unit for one check: renderedUnitId's for a gallery entry, the route unit's id + '#<check>' for a route. */
const checkUnitOf = (u: RenderUnit, check: string) => (u.route === undefined ? renderedUnitId('web', u.component, u.state, u.config, check) : `${routeUnitId(u.route, u.config)}#${check}`);
const shotUnitOf = (u: RenderUnit) => checkUnitOf(u, 'screenshot');

interface Built {
  unit: string;
  findings: Finding[];
  errors: string[];
  notRun: { check: string; why: string }[]; // a check of the unit that didn't run, by the name its own unit takes
  notes: string[];
  unjudged: UnjudgedItems[]; // what a check that ran couldn't judge, by its rule
  partial?: true; // CheckUnitResult.partial
  requires?: 'ci-environment';
}
const built = (unit: string): Built => ({ unit, findings: [], errors: [], notRun: [], notes: [], unjudged: [] });
/**
 * Outcome precedence: error > fail > not-run > pass; detail lists what didn't run (and what the motion pass couldn't
 * judge). A fail unit holds nothing but its findings: a check that didn't run beside a finding is its own not-run unit,
 * `sibling(check)` (review finding 1 of #160). Otherwise suppressing or baselining every finding of the unit would
 * leave a pass, or a judged fail, where a check never ran: a fail outcome can't say that something else kept it from
 * passing, so the core (splitSuppressions, evaluate) relies on this.
 */
function resultsOf(b: Built, sibling: (check: string) => string = (c) => `${b.unit}#${c}`): CheckUnitResult[] {
  const unit = (id: string, outcome: CheckUnitResult['outcome'], findings: Finding[], parts: string[]): CheckUnitResult => {
    const detail = parts.join('; ');
    return {
      unit: id, scope: 'web', stage: 'rendered', outcome, findings, ...(detail === '' ? {} : { detail }), ...(b.requires === undefined ? {} : { requires: b.requires }),
    };
  };
  const left = { ...(b.unjudged.length === 0 ? {} : { unjudged: b.unjudged }), ...(b.partial === undefined ? {} : { partial: b.partial }) };
  if (b.errors.length > 0) return [unit(b.unit, 'error', [], [...b.errors, ...b.notRun.map((n) => n.why), ...b.notes])];
  if (b.findings.length === 0) return [{ ...unit(b.unit, b.notRun.length > 0 ? 'not-run' : 'pass', [], [...b.notRun.map((n) => n.why), ...b.notes]), ...left }];
  return [{ ...unit(b.unit, 'fail', b.findings, b.notes), ...left }, ...b.notRun.map((n) => unit(sibling(n.check), 'not-run', [], [n.why]))];
}

const renderOf = (u: RenderUnit, element?: string, check?: string): NonNullable<Finding['render']> => ({
  component: u.component, state: u.state, config: u.config, ...(element === undefined ? {} : { element }), ...(check === undefined ? {} : { check }),
});
/** axe's findings at 1280 px as the state's own unit reports them, whether the page was at rest when axe read it there, and whether it was kept out of a frame. */
interface AxeAtWide { findings: readonly Finding[]; atRest: boolean; framesLeft: boolean }
const UNREST: Record<NonNullable<UnitOutcome['axeUnrest']>, string> = {
  running: 'axe read the page while an animation was still running, so what it found can depend on the moment',
  'no-frame': 'axe read the page before its animations were known to be over (it gave no animation frame in time), so what it found can depend on the moment',
};
const UNREAD = 'a page was busy that long, or its scripts replaced what the check reads there';
/** Why the unit `id`, axe's own at either width, is not-run. */
const axeNotRun = (id: string, why: NonNullable<UnitOutcome['axeNotRun']>): string => {
  const gap = `, or, at level baseline, list ${id} in platforms.web.gaps with the reason`;
  return 'framesUnread' in why
    ? withHint(`axe did not run: ${why.framesUnread === 1 ? '1 frame' : `${why.framesUnread} frames`} of the page could not be read ${within(why.within)} (${UNREAD}), and axe would wait for good in one that gives no timer back`,
      `give the state frames that answer${gap}`)
    : withHint(`axe did not run: no timer of 0 ms called back ${notWithin(why.noTimerWithin)}, and axe waits for one after each rule`,
      `give the state the browser's own clock, without a fake one${gap}`);
};
type FrameLeft = NonNullable<UnitOutcome['axeFramesLeft']>[number];
const FRAMES_NAMED = 10; // in one sentence; a name longer than this many characters keeps its end, where the frame is
const FRAME_NAME = 300;
/** What axe was kept out of, one sentence for each reason: which frames, why, and what nobody judged there. */
function framesLeft(left: readonly FrameLeft[]): string[] {
  const sentence = (frames: readonly FrameLeft[], why: string, hint: string): string[] => {
    if (frames.length === 0) return [];
    const names = frames.slice(0, FRAMES_NAMED).map((f) => (f.frame.length > FRAME_NAME ? `…${f.frame.slice(-FRAME_NAME)}` : f.frame));
    const more = frames.length - names.length;
    const one = frames.length === 1;
    return [withHint(`axe left out the frame${one ? '' : 's'} ${names.join(', ')}${more === 0 ? '' : ` and ${more} more`}: ${why}, and axe waits for a timer after each rule; not judged: what ${one ? 'it shows, and its' : 'they show, and their'} title`, hint)];
  };
  const noTimer = left.filter((f) => f.noTimerWithin !== undefined);
  const noAnswer = left.filter((f) => f.noAnswerWithin !== undefined);
  return [
    ...sentence(left.filter((f) => !timed(f)), 'no script runs there, as in a sandbox without allow-scripts', 'check that by hand'),
    ...sentence(noTimer, `no timer of 0 ms called back there ${notWithin(...noTimer.map((f) => f.noTimerWithin!))}`, "give the frame's page the browser's own clock, without a fake one, or check that by hand"),
    ...sentence(noAnswer, `no answer came from there, or from a frame inside, ${within(...noAnswer.map((f) => f.noAnswerWithin!))} (${UNREAD})`, 'check that by hand'),
  ];
}
/** Whether the frame was left out for what it did not do in time: it may only have been busy, and the next run would judge it. */
const timed = (f: FrameLeft): boolean => f.noTimerWithin !== undefined || f.noAnswerWithin !== undefined;
type AxeNode = NonNullable<UnitOutcome['axe']>[number];
const axeFinding = (u: RenderUnit, a: AxeNode): Finding => ({
  rule: `${AXE_RULES.axe}${a.rule}`, scope: 'web', stage: 'rendered', message: `${a.help} (axe ${a.rule}${a.impact === null ? '' : `, ${a.impact}`})`,
  render: renderOf(u, a.target),
});
/**
 * What axe found at 320 px (issue #270), without what it also found at 1280 (`wide`; undefined: no result there in this
 * run). "Not at 1280" is said only of two pages at rest: where an animation may still have run, the moment may be the
 * difference. Nor is it said of a fault inside a frame where axe was kept out of any frame at 1280: a path doesn't tell whether that
 * was the same one, as the page can order its frames in another way there. What is in the page's own document was judged.
 * Two are the same when the finding at 1280 px would have the same id: the one a baseline and an exception know it by. The
 * rule is one of its own, web/axe-320/<rule>: under web/axe/<rule> what is accepted at 320 px alone would hide the same fault
 * at 1280 later.
 */
function axeNarrowFindings(u: RenderUnit, narrow: readonly AxeNode[], atRest: boolean, wide: AxeAtWide | undefined): { findings: Finding[]; notes: string[] } {
  const at = narrow.map((a) => ({ a, twin: axeFinding(u, a) }));
  const ids = fingerprintAll([...at.map((x) => x.twin), ...(wide?.findings ?? [])]);
  const wideIds = new Set((wide?.findings ?? []).map((f) => ids.get(f)!.id));
  const only = at.filter((x) => !wideIds.has(ids.get(x.twin)!.id));
  const twice = at.length - only.length;
  const unseen = (a: AxeNode): boolean => wide?.framesLeft === true && a.target.includes(' >>> '); // the join of the path into a frame (targetText in suite.ts)
  return {
    findings: only.map(({ a, twin }) => ({
      ...twin, rule: `${AXE_RULES['axe-320']}${a.rule}`, message: `at 320 CSS px wide${atRest && wide?.atRest === true && !unseen(a) ? ', and not at 1280' : ''}: ${twin.message}`, render: renderOf(u, a.target, 'axe-320'),
    })),
    notes: [
      ...(twice === 0 ? [] : [twice === 1
        ? "1 fault that axe found at 320 CSS px is there at 1280 too, and is a finding of the state's own unit"
        : `${twice} faults that axe found at 320 CSS px are there at 1280 too, and are findings of the state's own unit`]),
      ...(wide === undefined && only.length > 0 ? ['axe has no result at 1280 CSS px in this run, so these faults may be there too'] : []),
      ...(wide?.atRest === false && only.length > 0 ? ['at 1280 CSS px axe read the page before its animations were known to be over, so these faults may be there too'] : []),
      ...(only.some((x) => unseen(x.a)) ? ['at 1280 CSS px axe left out a frame, so the faults that are inside a frame here may be there too'] : []),
    ],
  };
}
/**
 * What axe can't tell at 320 px, without the elements it found the same fault of at 1280: a finding of those is left out here
 * (axeNarrowFindings), so an exception for web/axe-320/<rule> can never match one, and none may be kept for it (issue #324).
 * They are compared in the same way, by the id a finding of each would have.
 */
function axeNarrowUnjudged(u: RenderUnit, narrow: readonly UnjudgedItems[], wide: AxeAtWide | undefined): UnjudgedItems[] {
  const twins = narrow.map((l) => l.elements.map((target) => ({ target, twin: axeFinding(u, { rule: l.rule.slice(AXE_RULES['axe-320'].length), impact: null, target, help: '' }) })));
  const ids = fingerprintAll([...twins.flat().map((x) => x.twin), ...(wide?.findings ?? [])]);
  const wideIds = new Set((wide?.findings ?? []).map((f) => ids.get(f)!.id));
  return narrow
    .map((l, i): UnjudgedItems => ({ ...l, elements: twins[i]!.filter((x) => !wideIds.has(ids.get(x.twin)!.id)).map((x) => x.target) }))
    .filter((l) => l.elements.length > 0 || l.unnamed === true || l.more === true);
}
const hardCodedFinding = (u: RenderUnit, t: TextItem): Finding => ({
  rule: 'web/hard-coded-string', scope: 'web', stage: 'rendered',
  message: `"${t.text}" renders outside the pseudo-locale's brackets, so it doesn't come from a translation catalog; move it into the catalog, or mark runtime data translate="no"`,
  snippet: t.text, render: renderOf(u, t.where),
});

/** How a finding of the unit is excused: a spec holds an exception, and a route has none. */
const excuseOf = (u: RenderUnit): string => (u.route === undefined
  ? 'add a rendered exception with that reason to the spec'
  : 'accept this finding into the baseline with that reason (check --accept): a route has no spec to hold an exception');

const reflowFinding = (u: RenderUnit, f: ReflowFault): Finding => {
  const what = f.text ? JSON.stringify(f.text) : 'a control';
  const excuse = excuseOf(u);
  const message = {
    scrolls: () => f.root ? withHint(`at 320 CSS px wide the page scrolls sideways: <html> itself ends ${f.by} px past its edge, and with its paint containment nothing in it reaches farther (WCAG 1.4.10)`,
      'let the width of <html> shrink with the window')
      : f.element === 'html' // what no element accounts for (contentAt)
      ? withHint(`at 320 CSS px wide the page scrolls sideways by ${f.by} px, from something the check could not name (WCAG 1.4.10)`,
        'look for what is no element of its own, such as a ::before or ::after that reaches past the edge, and let it wrap or shrink')
      : withHint(`at 320 CSS px wide the page scrolls sideways: this element ends ${f.by} px past its edge (WCAG 1.4.10)`,
        'let it wrap or shrink, or put content that needs two dimensions (a table, a map, code) in a region that scrolls by itself'),
    cut: () => withHint(`${what} is whole at 1280 CSS px wide and cut off by ${f.by} px at 320 (WCAG 1.4.10)`,
      `let it wrap or shrink, or, where the page shows it another way, ${excuse}`),
    unmatched: () => withHint(`${what} is cut off by ${f.by} px at 320 CSS px wide, and nothing at 1280 px is clearly the same to compare it with (WCAG 1.4.10)`,
      `let it wrap or shrink, or, where the page shows it another way or hides it on purpose, ${excuse}`),
  }[f.why]();
  return { rule: REFLOW_RULE, scope: 'web', stage: 'rendered', message, ...(f.text ? { snippet: f.text } : {}), render: renderOf(u, f.element, 'reflow') };
};

const SPACING = `line height ${TEXT_SPACING.lineHeight}, letters ${TEXT_SPACING.letterSpacing}em, words ${TEXT_SPACING.wordSpacing}em, paragraphs ${TEXT_SPACING.afterParagraph}em`;
const textSpacingFinding = (u: RenderUnit, f: TextSpacingFault): Finding => ({
  rule: TEXT_SPACING_RULE, scope: 'web', stage: 'rendered',
  message: withHint(`${f.text ? JSON.stringify(f.text) : 'a control'} is whole, and ${f.by === null ? 'nowhere in view' : `cut off by ${f.by} px`} when a reader spaces the text out (WCAG 1.4.12: ${SPACING})`,
    `let the box grow with its text (min-height for a set height, no set width), or, where the page shows it another way, ${excuseOf(u)}`),
  ...(f.text ? { snippet: f.text } : {}), render: renderOf(u, f.element, 'text-spacing'),
});

export type Impeccable = { findings: Finding[] } | { error: string };

/**
 * The screenshot update command a rendered finding names: `cli`, the pinned izzy-ds in cliCommand's form, and the run's
 * tier when it isn't the command's default, pr: nightly renders brands and units pr never records (Codex review of PR #29,
 * F10). It is stored in the report, so it names no checkout path and no --root (pinned2); a terminal prints it for the
 * reader's folder through printedTexts, which names the project with --root and a local launcher by its absolute path.
 */
export function screenshotUpdateCommand(cli: string, tier: Tier): string {
  return `${cli} web update-screenshots${tier === 'pr' ? '' : ` --tier ${tier}`}`;
}

/**
 * `update` is the screenshot update command the messages name (screenshotUpdateCommand). Required: a default is how a
 * bare form comes back (pinned2). `axeWide`: axe's result at 1280 px in this run at the unit's state and look, which a
 * unit of axe at 320 px is compared with (axeNarrowFindings).
 */
export function unitResults(u: RenderUnit, o: UnitOutcome, imp: Impeccable | undefined, comparable: boolean, update: string, axeWide?: AxeAtWide): CheckUnitResult[] {
  const out: CheckUnitResult[] = [];
  const carried = u.checks.filter((c) => c !== 'visual');
  if (carried.length > 0 || imp !== undefined) {
    const main = built(u.id);
    let axeUnit: CheckUnitResult | undefined;
    if (o.error !== undefined && carried.length > 0) main.errors.push(o.error);
    else {
      if (o.axeUnrest !== undefined) main.notes.push(UNREST[o.axeUnrest]);
      main.notes.push(...framesLeft(o.axeFramesLeft ?? []));
      // a frame without scripts is the same the next time; one that gave no answer in time may only have been busy
      if (o.axeFramesLeft?.some(timed)) main.partial = true;
      main.unjudged.push(...(carried.includes('axe-320') ? axeNarrowUnjudged(u, o.axeUnjudged ?? [], axeWide) : o.axeUnjudged ?? []), ...(o.reflowUnjudged ?? []), ...(o.textSpacingUnjudged ?? []));
      if (carried.includes('axe')) {
        // An axe that did not run is one unit, `#axe`, whatever else the visit found: a team lists that id as a gap, and it
        // must not move when another check finds something. This unit then has only what ran, and says so first. A visit
        // that never reported (`o.error` above) is the state's error: nobody knows whether axe could have run in it.
        if (o.axeNotRun !== undefined) {
          const id = checkUnitOf(u, 'axe');
          axeUnit = plain(id, 'not-run', axeNotRun(id, o.axeNotRun));
          main.partial = true;
          main.notes.push(`axe did not run: see ${id}`);
          if (carried.length === 1 && imp === undefined) main.notes.push('no other check was planned for this unit');
        } else if (o.axe === undefined) main.errors.push('axe recorded no result');
        else main.findings.push(...o.axe.map((a) => axeFinding(u, a)));
      }
      if (carried.includes('axe-320')) {
        if (o.axeNotRun !== undefined) main.notRun.push({ check: 'axe-320', why: axeNotRun(u.id, o.axeNotRun) });
        else if (o.axe === undefined) main.errors.push('axe recorded no result');
        else {
          const { findings, notes } = axeNarrowFindings(u, o.axe, o.axeUnrest === undefined, axeWide);
          main.findings.push(...findings);
          main.notes.push(...notes);
        }
      }
      if (carried.includes('pseudo')) {
        if (o.pseudo === undefined) main.errors.push('the pseudo-locale check recorded no result');
        else if (!o.pseudo.wired) main.notRun.push({ check: 'pseudo-locale', why: NOT_WIRED });
        else main.findings.push(...o.pseudo.hardCoded.map((t) => hardCodedFinding(u, t)));
      }
      if (carried.includes('motion')) {
        if (o.motion === undefined) main.errors.push('the motion pass recorded no result');
        else main.findings.push(...o.motion);
        main.notes.push(...(o.motionNotes ?? []));
        if (o.motionUnjudged !== undefined) {
          main.unjudged.push(...o.motionUnjudged);
          main.partial = true;
        }
      }
      if (carried.includes('reflow')) {
        if (o.reflow === undefined) main.errors.push('the reflow check recorded no result');
        else main.findings.push(...o.reflow.map((f) => reflowFinding(u, f)));
        main.notes.push(...(o.reflowNotes ?? []));
        if (u.gallery === 'storybook') main.notes.push(NO_AXE_320);
      }
      if (carried.includes('text-spacing')) {
        if (o.textSpacing === undefined) main.errors.push('the text spacing check recorded no result');
        else main.findings.push(...o.textSpacing.map((f) => textSpacingFinding(u, f)));
        main.notes.push(...(o.textSpacingNotes ?? []));
      }
      if (imp !== undefined) {
        if ('error' in imp) main.notRun.push({ check: 'impeccable', why: `impeccable didn't run (${IMPECCABLE})` });
        else main.findings.push(...imp.findings);
      }
    }
    out.push(...resultsOf(main, (c) => checkUnitOf(u, c)), ...(axeUnit === undefined ? [] : [axeUnit]));
  }
  if (u.checks.includes('visual')) {
    const shot = built(shotUnitOf(u));
    const finding = (rule: string, message: string): Finding => ({
      rule, scope: 'web', stage: 'rendered', message, snippet: u.screenshot, render: renderOf(u, undefined, 'screenshot'),
    });
    if (!comparable) {
      shot.notRun.push({ check: 'screenshot', why: NOT_LINUX });
      shot.requires = 'ci-environment';
    } else if (o.error !== undefined) shot.errors.push(o.error);
    else if (o.visual === undefined) shot.errors.push('the screenshot check recorded no result');
    else if (o.visual.status === 'diff') {
      shot.findings.push(finding('web/visual-diff', `the page no longer matches screenshot ${u.screenshot}.png${o.visual.message ? `: ${o.visual.message}` : ''}; if the change is intended, run ${update}`));
    } else if (o.visual.status === 'missing') {
      shot.findings.push(finding('web/screenshot-missing', `no committed screenshot ${u.screenshot}.png; run ${update} on linux (the pinned CI image) and commit it`));
    }
    out.push(...resultsOf(shot));
  }
  return out;
}

// ---- impeccable at the projection ----

/** The units that carry impeccable's findings: those at the projection, never a check's own unit (OWN_VISIT). */
export const impeccableUnits = (units: readonly RenderUnit[], projection: RenderConfig): RenderUnit[] =>
  units.filter((u) => sameConfig(u.config, projection) && !OWN_VISIT.some((check) => u.checks.includes(check)));

/** What `runImpeccable` returns, as `impeccableByUnit` reads it. */
export interface ImpeccableOut {
  raw?: ImpeccableFinding[];
  error?: string;
  failed?: { file: string; error: string }[];
}

/**
 * Maps impeccable's run to the units whose URL it scanned: each unit's findings, or, when the run failed (an error, a URL
 * it couldn't scan, a finding for a URL no unit asked for), the same error on each of them and one
 * `web:rendered:impeccable` error unit.
 */
export function impeccableByUnit(units: RenderUnit[], out: ImpeccableOut, root: string): { byId: Map<string, Impeccable>; unit: CheckUnitResult | null } {
  const byId = new Map<string, Impeccable>();
  if (units.length === 0) return { byId, unit: null };
  const fail = (error: string) => {
    for (const u of units) byId.set(u.id, { error });
    return { byId, unit: plain(IMPECCABLE, 'error', error) };
  };
  if (out.error !== undefined) return fail(out.error);
  const failed = out.failed ?? [];
  if (failed.length > 0) return fail(failed.map((f) => `${f.file}: ${f.error}`).join('; '));
  const byUrl = new Map<string, ImpeccableFinding[]>();
  for (const f of promote(out.raw ?? [])) byUrl.set(f.file, [...(byUrl.get(f.file) ?? []), f]);
  for (const u of units) {
    const raw = byUrl.get(u.url) ?? [];
    byUrl.delete(u.url);
    byId.set(u.id, { findings: raw.map((f) => toFinding(f, root, renderOf(u, f.selector))) });
  }
  if (byUrl.size > 0) return fail(`impeccable reported findings for ${[...byUrl.keys()].join(', ')}, which no rendered unit asked for`);
  return { byId, unit: null };
}

// `cli`: the izzy-ds impeccable's config findings name, in cliCommand's form (stored in the report)
async function impeccableAt(p: WebProject, units: RenderUnit[], cli: string): Promise<{ byId: Map<string, Impeccable>; unit: CheckUnitResult | null }> {
  if (units.length === 0) return { byId: new Map(), unit: null };
  // one browser for the stage, Playwright's own, unless the user's IMPECCABLE_BROWSER names another (impeccable-browser.ts)
  const browser = await impeccableBrowserEnv(p.dir, process.env, { root: p.root });
  if ('error' in browser) return impeccableByUnit(units, { error: browser.error }, p.root);
  let out: ImpeccableOut;
  try {
    out = await runImpeccable(p, [...new Set(units.map((u) => u.url))], { env: browser.env, cli });
  } catch (err) {
    out = { error: errorText(err) };
  }
  return impeccableByUnit(units, out, p.root);
}

// ---- Storybook accessibility (storybook-a11y.ts) ----

/**
 * Adds Storybook's accessibility results to the component units they belong to. A story's unit that the Playwright pass
 * made no unit for (a story has no axe check there) is made here: `pass` when its Vitest run was clean, `fail` with
 * findings, `error` when the pass can't say. A unit's error stays; the Storybook pass's error makes the unit an error,
 * keeping its findings. Findings make only a `pass` unit `fail`: a `not-run` unit stays not-run and carries them, so the
 * check that didn't run still blocks once they are all suppressed or baselined (splitSuppressions). This pass gets the
 * unit, not the checks behind it, so it can't give that check a unit of its own as resultsOf does.
 */
export function mergeStorybookA11y(results: CheckUnitResult[], byUnit: ReadonlyMap<string, StoryA11yResult | Finding[]>): CheckUnitResult[] {
  const out = [...results];
  for (const [unit, raw] of byUnit) {
    const r0: StoryA11yResult = Array.isArray(raw) ? { findings: raw } : raw;
    const i = out.findIndex((r) => r.unit === unit);
    if ('error' in r0) {
      const detail = `the Storybook accessibility pass: ${r0.error}`;
      if (i === -1) out.push(plain(unit, 'error', detail));
      else if (out[i]!.outcome !== 'error') out[i] = { ...out[i]!, outcome: 'error', detail: out[i]!.detail === undefined ? detail : `${out[i]!.detail}; ${detail}` };
      continue;
    }
    const { findings } = r0;
    if (i === -1) {
      out.push({ unit, scope: 'web', stage: 'rendered', outcome: findings.length > 0 ? 'fail' : 'pass', findings });
      continue;
    }
    const r = out[i]!;
    if (findings.length === 0 || r.outcome === 'error') continue;
    out[i] = { ...r, outcome: r.outcome === 'pass' ? 'fail' : r.outcome, findings: [...r.findings, ...findings] };
  }
  return out;
}

/**
 * The Vitest run of a Storybook gallery: its results by unit, and the units that say what it didn't answer: why it didn't
 * run, and the plan's WCAG tags the project's addon-a11y options leave out (`not-run`, naming them). Without
 * `parameters.a11y.test = 'error'` in the project's preview, addon-a11y violations never reach CI, so the run is skipped
 * (spec §7.2) and the other Storybook units still run.
 */
export async function storybookA11yAt(
  ctx: AdapterContext<WebOptions>, p: WebProject, configs: RenderConfig[], entries: GalleryEntry[],
  opts: { a11yTags?: readonly string[] } = {},
): Promise<{ byUnit: Map<string, StoryA11yResult>; units: CheckUnitResult[] }> {
  const gallery = ctx.options.rendered!.gallery;
  const none = new Map<string, StoryA11yResult>();
  if (gallery.kind !== 'storybook') return { byUnit: none, units: [] };
  try {
    const preview = await previewEnforcesA11y(p.dir, gallery.configDir);
    if (!preview.enforced) {
      return {
        byUnit: none,
        units: [plain(STORYBOOK_A11Y, 'not-run', `${gallery.configDir}/preview.* doesn't set parameters.a11y.test = 'error', so addon-a11y violations never reach CI (spec §7.2)`)],
      };
    }
    const units: CheckUnitResult[] = [];
    const planTags = opts.a11yTags ?? A11Y_AA;
    const missing = uncheckedTags(projectA11yTags(preview.text ?? ''), planTags, A11Y_AA);
    if (missing === null || missing.length > 0) {
      const level = ctx.config.a11yLevel;
      units.push(plain(STORYBOOK_A11Y_LEVEL, 'not-run', missing === null
        ? `addon-a11y runs axe with ${preview.file}'s own parameters.a11y.options, which izzy-ds can't read, so the WCAG ${level} tags (${planTags.join(', ')}) aren't confirmed as checked; write runOnly as a literal list of tags`
        : `addon-a11y runs axe with ${preview.file}'s own parameters.a11y.options, which leave out the WCAG ${level} tags ${missing.join(', ')}, so their rules weren't checked; add them to parameters.a11y.options.runOnly`));
    }
    const byUnit = await runStorybookA11y(ctx, configs, entries);
    return { byUnit, units };
  } catch (err) {
    return { byUnit: none, units: [plain(STORYBOOK_A11Y, 'error', errorText(err))] };
  }
}

// The project, as webToolVersions reads it: a package directory without a package.json has no traits, and its tools
// still resolve from it.
async function projectOf(ctx: AdapterContext<WebOptions>): Promise<WebProject> {
  try {
    return await readWebProject(ctx.root, ctx.config.packageDir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    return { ...classifyProject({}, {}), root: ctx.root, dir: await resolveInside(ctx.root, ctx.config.packageDir) };
  }
}

/**
 * The unit for a gallery that shows nothing of the spec components and has no route to render: not-run, naming what to
 * add. Null when there is a state or a route to render, or no component. (A component with some states missing is the
 * check layer's `web:coverage` unit.)
 */
/**
 * The environment of the build and the server over the process's own. astro preview and astro dev (7.2 and later) detach
 * and exit 0 when they see an AI coding agent (AI_AGENT, CLAUDECODE); the stage owns its server and stops it, so Astro's
 * documented opt-out keeps both in the foreground (docs: guides/build-with-ai, "Background mode").
 */
export function renderedEnv(kind: 'states-route' | 'storybook'): Record<string, string> {
  return {
    IZZY_DS_PSEUDO: '1',
    ASTRO_PREVIEW_BACKGROUND: '0',
    ASTRO_DEV_BACKGROUND: '0',
    ...(kind === 'storybook' ? { STORYBOOK_DISABLE_TELEMETRY: '1' } : {}),
  };
}

export function galleryGap(components: readonly string[], entries: readonly GalleryEntry[], routes: readonly string[], kind: 'states-route' | 'storybook'): CheckUnitResult | null {
  if (components.length === 0 || entries.length > 0 || routes.length > 0) return null;
  const add = kind === 'storybook'
    ? 'add a story for each, with a title that ends in its name'
    : "add a <Component>.states.ts file beside each component's gallery file (src/izzy-ds/gallery/ in a project izzy-ds init set up)";
  return plain(GALLERY, 'not-run', `the gallery shows no state of ${components.join(', ')}, so none is rendered; ${add}`);
}

// ---- the run folder (Codex review of PR #29, F05, F02) ----

// A run folder's name: this host (a hash of its name), the izzy-ds process, and a random part. Two runs in one checkout
// never share one, so neither reads the other's plan, report or outcomes.
const RUN_NAME = /^([0-9a-f]{8})-([0-9]+)-[0-9a-f]{8}$/;
const processGone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ESRCH';
  }
};

/**
 * Removes the run folders a stopped run left (a signal or a crash ends izzy-ds before its `finally`): only this host's,
 * and only those whose process is gone, so a run still going, here or on another host sharing the checkout, keeps its
 * own. A leftover never breaks a run (each has its own folder); this keeps them from piling up.
 */
export async function sweepRuns(root: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(await resolveInside(root, RUNS_DIR));
  } catch {
    return; // no runs folder yet, or one izzy-ds can't read: nothing of its own to sweep
  }
  const host = hostTag();
  for (const name of names) {
    const m = RUN_NAME.exec(name);
    if (m === null || m[1] !== host || Number(m[2]) === process.pid || !processGone(Number(m[2]))) continue;
    await removeTreeSafe(root, `${RUNS_DIR}/${name}`).catch(() => undefined); // another run swept it, or it can't be: left
  }
}

/**
 * The run's Playwright config: the installed kit config with this run's paths. Its relative paths would resolve against
 * the run folder, so every one is given absolute: the tests (the kit folder), outputDir and the json report in the run
 * folder, and, for an update, the screenshots into the run folder, where izzy-ds takes them from (publishScreenshots).
 */
export async function runConfig(root: string, run: RunLayout, update: boolean): Promise<string> {
  const kit = await resolveInside(root, KIT_CONFIG);
  const dir = await resolveInside(root, run.dir);
  const at = (rel: string) => JSON.stringify(path.join(dir, path.relative(run.dir, rel)));
  return [
    "// izzy-ds's Playwright config for one rendered run: the kit's own, with this run's paths. Written and removed by izzy-ds.",
    `import kit from ${JSON.stringify(pathToFileURL(kit).href)};`,
    'export default {',
    '  ...kit,',
    `  testDir: ${JSON.stringify(path.dirname(kit))},`,
    `  outputDir: ${at(run.output)},`,
    `  reporter: [['json', { outputFile: ${at(run.report)} }]],`,
    ...(update ? [`  snapshotPathTemplate: ${JSON.stringify(`${path.join(dir, path.relative(run.dir, run.shots))}${path.sep}{arg}{ext}`)},`] : []),
    '};',
    '',
  ].join('\n');
}

// The rendered stage's own prerequisites: a not-run one stops the stage, so an update records nothing
const STAGE_UNIT = /^web:rendered:(setup|specs|browser|gallery)$/;
/** A missing spec state's unit, as check's stateCoverage names it. */
export const COVERAGE_PREFIX = 'web:coverage:';

/**
 * The results that refuse an update (`izzy-ds web update-screenshots`): an error; a not-run stage prerequisite; a
 * screenshot unit that didn't record its screenshot (F04); a spec state with no gallery entry (uncoveredStates).
 * runRendered publishes nothing when one exists, and the updater names each and exits 2.
 */
export function updateBlockers(results: readonly CheckUnitResult[]): CheckUnitResult[] {
  return results.filter((u) => u.outcome === 'error' ||
    (u.outcome === 'not-run' && (STAGE_UNIT.test(u.unit) || u.unit.startsWith(COVERAGE_PREFIX))) ||
    (u.unit.endsWith('#screenshot') && u.outcome !== 'pass'));
}

/**
 * Each declared state of each web spec in `components` that the discovered gallery gives no entry, as the not-run
 * unit check's stateCoverage names (`web:coverage:<component>/<state>`), except one a configured gap names exactly, as
 * check's evaluation excuses it. Read from the gallery itself, so no other not-run unit can hide it (PR #47 review W05).
 */
export function uncoveredStates(specs: readonly Spec[], components: readonly string[], entries: readonly { component: string; state: string }[], gaps: readonly Gap[]): CheckUnitResult[] {
  const given = new Set(entries.map((e) => JSON.stringify([e.component, e.state])));
  const excused = new Set(gaps.map((g) => g.unit));
  const out: CheckUnitResult[] = [];
  for (const name of [...new Set(components)].sort()) {
    const spec = specs.find((s) => s.name === name); // the first, as the graph takes it
    for (const state of spec?.states ?? []) {
      const unit = `${COVERAGE_PREFIX}${name}/${state}`;
      if (given.has(JSON.stringify([name, state])) || excused.has(unit)) continue;
      out.push({ unit, scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [],
        detail: 'the gallery gives no entry for this state, so no screenshot was recorded or published' });
    }
  }
  return out;
}

/**
 * An update run's screenshots go to the run folder; each one its unit recorded is written to SCREENSHOTS_DIR through
 * writeFileSafe, so a linked folder or a linked screenshot there is refused, never written through (F02). Returns the
 * error of each screenshot unit that couldn't be written, by unit id.
 */
async function publishScreenshots(root: string, run: RunLayout, recorded: { shotUnit: string; screenshot: string }[]): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  for (const { shotUnit, screenshot } of recorded) {
    const dest = `${SCREENSHOTS_DIR}/${screenshot}.png`;
    try {
      await writeFileSafe(root, dest, await readBytesSafe(root, `${run.shots}/${screenshot}.png`));
    } catch (err) {
      failed.set(shotUnit, `couldn't write ${dest}: ${errorText(err)}`);
    }
  }
  return failed;
}

/**
 * The rendered stage of a web project. `mode.update` writes every screenshot (izzy-ds web update-screenshots).
 * Throws nothing a project can cause. A prerequisite the project did not meet is a not-run unit that names it (no rendered
 * options, no spec, no browser, a failed build, a server that never answers); anything else that stops the stage is
 * the `web:rendered:setup` unit's error.
 */
export async function runRendered(ctx: AdapterContext<WebOptions>, mode: { update: boolean } = { update: false }): Promise<CheckUnitResult[]> {
  const r = ctx.options.rendered;
  if (r === null) {
    return [plain(SETUP, 'not-run', 'no rendered options: set platforms.web.options.rendered in .izzy-ds/config.json (a build, a server and a ' +
      'gallery of component states) to render components in a browser; izzy-ds init writes it for an Astro project and for a Storybook project; a React/Vite app without Storybook gets source checks only, and its rendered checks need Storybook or your own options')];
  }
  const themesFile = `${webDistDir(ctx.config)}/themes.json`;
  let themes: ThemesManifest;
  try {
    themes = parseThemes(await readTextSafe(ctx.root, themesFile), themesFile);
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
    // cliCommand's form, stored in the report; check's terminal output rewrites it for the reader (printedTexts)
    // the command that restores it for the role: a consumer's manifest is its home's, synced (PR #37 review G09)
    return [plain(SETUP, 'error', missing ? `${themesFile} is missing; run ${await cliCommand(ctx.root, ctx.config.packageDir)} ${homeFilesCommand(ctx.config)}` : `${themesFile}: ${errorText(err)}`)];
  }
  const configs = renderMatrix(themes, ctx.config, pseudoLocaleOf(ctx.options, ctx.config), ctx.tier);
  const webSpecs = ctx.specs.filter((s) => s.platforms.includes('web')).map((s) => s.name);
  const components = ctx.scope.all ? webSpecs : ctx.scope.components;
  // A call with `all` or with files owes the platform-wide answer (check/rendered.ts stores what it returns as the
  // platform's whole '@platform' result); a call for components only (no files) owes none.
  const platformWide = ctx.scope.all || ctx.scope.files.length > 0;
  const routes = platformWide ? r.routes : [];
  if (configs.length === 0) return [];
  if (components.length === 0 && routes.length === 0) {
    // A project with nothing to render says so in every call that owes the platform-wide answer, a file-scoped one
    // included: an empty answer there would be cached as the platform's pass (Codex review of PR #29, F03). A project
    // that has web specs answers a call naming none of them with nothing.
    // A call that owes it, for a project with specs but no route, confirms the empty platform-wide answer with a pass
    // unit, which check caches as one (PR #47 review W12); a call for components only is answered with nothing.
    if (!platformWide) return [];
    return webSpecs.length === 0 && r.routes.length === 0
      ? [plain(SPECS, 'not-run', 'no component spec lists web, so there is nothing to render; ' +
        "write a spec for each web component (its platforms list web) and give it states in the gallery")]
      : [plain(ROUTES, 'pass', 'platforms.web.options.rendered.routes lists no route and this check names no web component, so nothing platform-wide is rendered')];
  }
  for (const kit of [KIT_CONFIG, KIT_SPEC]) {
    try {
      await readTextSafe(ctx.root, kit);
    } catch (err) {
      const why = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'is missing' : `can't be read (${errorText(err)})`;
      return [plain(SETUP, 'error', `${kit} ${why}; izzy-ds init writes the kit's Playwright files`)];
    }
  }

  let running: Running | null = null;
  const run = newRun();
  try {
    await sweepRuns(ctx.root);
    const p = await projectOf(ctx);
    const cli = await cliCommand(ctx.root, ctx.config.packageDir); // cliCommand's form, stored in the report
    const update = screenshotUpdateCommand(cli, ctx.tier);
    // before the build and the server: with no browser to render in, nothing else is worth starting
    const noBrowser = await missingChromium(p.dir, process.env, p.root);
    if (noBrowser !== null) return [plain(BROWSER, 'not-run', await missingChromiumDetail(p.dir, noBrowser, process.env, p.root))];
    const env = renderedEnv(r.gallery.kind);
    if (r.build !== null) {
      try {
        await runBuild(r.build, p.dir, env, r.startTimeoutMs);
      } catch (err) {
        return [plain(BUILD, 'error', `the project's build (platforms.web.options.rendered.build) did not succeed, so nothing was rendered: ${errorText(err)}`)];
      }
    }
    let baseUrl: string;
    if (r.gallery.kind === 'storybook') {
      running = await serveStatic(await resolveInside(p.dir, r.gallery.staticDir));
      baseUrl = running.url;
    } else {
      try {
        running = await startServer(r.serve!, p.dir, r.baseUrl!, r.startTimeoutMs, env);
      } catch (err) {
        return [plain(SERVER, 'error', `the project's server (platforms.web.options.rendered.serve) did not start answering, so nothing was rendered: ${errorText(err)}`)];
      }
      baseUrl = r.baseUrl!;
    }
    const wanted = new Set(components);
    // two entries that give one component and state would share every unit id: each is an error, never an overwrite
    const { unique: entries, collided } = splitCollisions((await galleryEntries(r.gallery, baseUrl, p.dir)).filter((e) => wanted.has(e.component)));
    const collisions = collided.flatMap(({ component, state, entries: same }) => configs.map((c) => plain(renderedUnitId('web', component, state, c), 'error',
      `${same.length} gallery entries give ${component}/${state} (${same.map((e) => e.storyId ?? `${e.component}/${e.state}`).join(', ')}); a unit id names one, so none is checked`)));
    if (entries.length === 0 && routes.length === 0) {
      const gap = galleryGap(components, entries, routes, r.gallery.kind);
      return gap === null ? collisions : [gap, ...collisions];
    }
    // an update records a whole set or nothing: a spec state the discovered gallery doesn't give, and that no exact gap
    // excuses, stops it before anything renders (PR #47 review W04, W05, W11)
    if (mode.update) {
      const uncovered = uncoveredStates(ctx.specs, components, [...entries, ...collided], ctx.config.platforms.web?.gaps ?? []);
      if (uncovered.length > 0) return [...uncovered, ...collisions];
    }
    const { units, projection } = planUnits(ctx, themes, configs, entries, routes, baseUrl, mode.update ? [] : defaultLooks(themes, ctx.config, ctx.tier));
    const plan: RenderPlan = { v: 1, root: ctx.root, results: run.results, a11yTags: ctx.config.a11yLevel === 'AAA' ? [...A11Y_AA, ...A11Y_AAA] : A11Y_AA, units };

    // the run's own folder, new: no outcome, report or screenshot in it is another run's, or stale
    await writeFileSafe(ctx.root, run.plan, `${JSON.stringify(plan, null, 2)}\n`);
    await writeFileSafe(ctx.root, run.config, await runConfig(ctx.root, run, mode.update));
    const runner = await binOf(p.dir, '@playwright/test', 'playwright', ctx.root);
    const ran = await spawnRunner([process.execPath, runner, 'test', '-c', await resolveInside(ctx.root, run.config)], p.dir, {
      [PLAN_ENV]: await resolveInside(ctx.root, run.plan),
      [UPDATE_ENV]: mode.update ? 'all' : '',
    }, RUNNER_GRACE_MS);

    const comparable = screenshotsComparable(process.platform);
    const report = await reportErrors(ctx.root, run.report);
    const runError = ran.code === 0 || ran.code === 1 ? null
      : ran.error !== null ? `playwright test ${afterError(ran)}`
      : `playwright test exited with ${ran.code ?? 'a signal'}${tail(ran.stderr || ran.stdout, 10) === '' ? '' : `: ${tail(ran.stderr || ran.stdout, 10)}`}`;
    // for the units with no result of their own: the wait for the output was cut short, so what is quoted of it may be too
    const lingering = leftRunning(ran, 'playwright', 'a browser or another program that it left');
    const left = lingering === '' ? '' : `its output may be incomplete, and ${lingering}`;
    const a11y = await storybookA11yAt(ctx, p, configs, entries, { a11yTags: plan.a11yTags });
    const atProjection = impeccableUnits(units, projection);
    const imp = await impeccableAt(p, atProjection, cli);

    const outcomes = new Map<string, UnitOutcome | null>();
    for (const u of units) outcomes.set(u.id, await readOutcome(ctx.root, u.id, run.results));

    const rendered = plannedResults(units, outcomes, (u) => withHint(report.byTitle.get(u.id) ?? report.runWide ?? runError ??
      `Playwright wrote no result for this unit${tail(ran.stderr, 6) === '' ? '' : `: ${tail(ran.stderr, 6)}`}`, left), imp.byId, comparable, update);
    if (imp.unit !== null) rendered.push(imp.unit);
    rendered.push(...a11y.units, ...collisions);
    const results = mergeStorybookA11y(rendered, a11y.byUnit);
    // an update publishes only a whole set: any result that refuses it (updateBlockers, the updater's own rule) leaves
    // every screenshot already in SCREENSHOTS_DIR byte for byte as it was (PR #47 review W04)
    if (!mode.update || updateBlockers(results).length > 0) return results;
    const unpublished = await publishScreenshots(ctx.root, run, units.filter((u) => u.screenshot !== '' && outcomes.get(u.id)?.visual?.status === 'updated')
      .map((u) => ({ shotUnit: shotUnitOf(u), screenshot: u.screenshot })));
    return results.map((r) => (unpublished.has(r.unit) ? plain(r.unit, 'error', unpublished.get(r.unit)!) : r));
  } catch (err) {
    return [plain(SETUP, 'error', errorText(err))];
  } finally {
    await running?.stop();
    await removeTreeSafe(ctx.root, run.dir).catch(() => undefined); // a folder left here is a stopped run's: sweepRuns
  }
}
