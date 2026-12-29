// The rendered pass's hand-off between izzy-ds and the Playwright suite (Plan 4 Task 12). Each runRendered call has its
// own run folder, <root>/.izzy-ds/cache/web/runs/<run>/ (runLayout), so two runs in one checkout (a check and a
// screenshot update) never read each other's plan, report or outcomes (Codex review of PR #29, F05). runRendered writes
// the plan there and starts Playwright with its absolute path in IZZY_DS_WEB_PLAN; the suite renders each unit once and
// writes its outcome to <plan.results>/<sha256(id)>.json under the plan's root.
// This module is a leaf: the suite bundle (dist/web/rendered.js) imports it, so it imports nothing heavy.
import { sha256 } from '../../../core/safe-fs.js';
import type { Finding, RenderConfig } from '../../../core/types.js';
import type { UnjudgedItems } from '../../../core/unjudged.js';
import type { TextItem } from '../pseudo/classify.js';
import type { ReflowFault } from './reflow.js';
import type { TextSpacingFault } from './text-spacing.js';

export const RUNS_DIR = '.izzy-ds/cache/web/runs';
/** The committed screenshots the visual check compares with; only `izzy-ds web update-screenshots` writes them. */
export const SCREENSHOTS_DIR = '.izzy-ds/web/screenshots';
export const PLAN_ENV = 'IZZY_DS_WEB_PLAN';
export const UPDATE_ENV = 'IZZY_DS_UPDATE'; // 'all': write every screenshot (izzy-ds web update-screenshots)

/** The checks that are always alone in their unit, each in page visits of its own: 'reflow' at its viewports (REFLOW_VIEWPORTS), 'text-spacing' with a reader's spacing, 'axe-320' as 'axe' at the reflow check's narrow viewport (issue #270). */
export const OWN_VISIT = ['reflow', 'text-spacing', 'axe-320'] as const;
export type RenderCheck = 'axe' | 'visual' | 'pseudo' | 'motion' | (typeof OWN_VISIT)[number];

/** Storybook's own markup in iframe.html (its loaders, docs placeholder, no-preview and error panels): never the project's. */
export const STORYBOOK_CHROME = '.sb-wrapper';

export interface RenderUnit {
  id: string;
  component: string;
  state: string;
  config: RenderConfig;
  url: string;
  checks: RenderCheck[]; // [] = no page visit (the unit that only carries rendered impeccable findings)
  screenshot: string; // the screenshot's name without '.png' ('' where the unit takes none)
  route?: string;
  gallery?: 'storybook'; // a Storybook story: the suite waits for Storybook to render it and judges none of Storybook's own markup
}
export interface RenderPlan {
  v: 1;
  root: string; // the repo root (absolute), which the suite writes under
  results: string; // the run's outcome folder, repo-relative (runLayout's `results`)
  a11yTags: string[];
  units: RenderUnit[];
}
/** What goes before axe's own rule id in a finding, by the check: at 320 px alone it is another rule (issue #270). */
export const AXE_RULES = { 'axe': 'web/axe/', 'axe-320': 'web/axe-320/' } as const;

export interface UnitOutcome {
  id: string;
  error?: string;
  axe?: { rule: string; impact: string | null; target: string; help: string; framed?: true }[]; // at the width of the unit's visit; `framed`: in a frame, or the element of one
  axeUnjudged?: UnjudgedItems[]; // what axe says it can't tell (its `incomplete`), by the rule of its finding (AXE_RULES)
  axeNotRun?: { noTimerWithin: number } | { framesUnread: number; within: number }; // axe did not run: the ms the page was given for a timer (timersRun), or how many of its frames could not be read in how many ms (silentFrames); absent: it did, or it is no check of the unit
  axeFramesLeft?: { frame: string; noTimerWithin?: number; noAnswerWithin?: number }[]; // the frames axe was kept out of (silentFrames)
  axeUnrest?: 'running' | 'no-frame'; // why the page may not have been at rest when axe read it (endEntrances); absent: it was
  pseudo?: { wired: boolean; hardCoded: TextItem[] };
  motion?: Finding[]; // loopingAnimations' findings
  motionNotes?: string[]; // what the motion pass couldn't judge (a hover that failed, a covered parking point)
  motionUnjudged?: UnjudgedItems[]; // what the hover step did not judge: it was left out, stopped, or could not reach an element; absent: it judged all
  reflow?: ReflowFault[];
  reflowNotes?: string[]; // what the reflow check couldn't look at (content in a shadow root or a frame, under a clip-path; what only the narrow page has, out of view)
  reflowUnjudged?: UnjudgedItems[]; // the same as data (CheckUnitResult.unjudged)
  textSpacing?: TextSpacingFault[];
  textSpacingNotes?: string[]; // what the text spacing check couldn't look at, or compare
  textSpacingUnjudged?: UnjudgedItems[]; // the same as data
  visual?: { status: 'match' | 'diff' | 'missing' | 'updated'; message?: string };
}

/** The files of one run, repo-relative, under RUNS_DIR/<name>. */
export interface RunLayout {
  dir: string;
  plan: string;
  config: string; // the run's Playwright config: the kit's, with this run's paths
  report: string; // the json reporter's outputFile
  results: string;
  output: string; // Playwright's outputDir
  shots: string; // where an update run's Playwright writes screenshots, before izzy-ds publishes them to SCREENSHOTS_DIR
}
export function runLayout(name: string): RunLayout {
  const dir = `${RUNS_DIR}/${name}`;
  return {
    dir, plan: `${dir}/plan.json`, config: `${dir}/playwright.config.mjs`, report: `${dir}/report.json`, results: `${dir}/results`,
    output: `${dir}/test-results`, shots: `${dir}/screenshots`,
  };
}

/** Where the suite writes a unit's outcome: in the run's `results` folder, named by the hex of sha256(id). */
export function resultFile(id: string, results: string): string {
  return `${results}/${sha256(id).slice('sha256:'.length)}.json`;
}

/** Whether screenshots compare here: only on linux, the pinned CI image's platform (spec §7.2). */
export function screenshotsComparable(platform: NodeJS.Platform): boolean {
  return platform === 'linux';
}
