// The rendered pass's hand-off between izzy-ds and the Playwright suite (Plan 4 Task 12). Each runRendered call has its
// own run folder, <root>/.izzy-ds/cache/web/runs/<run>/ (runLayout), so two runs in one checkout (a check and a
// screenshot update) never read each other's plan, report or outcomes (Codex review of PR #29, F05). runRendered writes
// the plan there and starts Playwright with its absolute path in IZZY_DS_WEB_PLAN; the suite renders each unit once and
// writes its outcome to <plan.results>/<sha256(id)>.json under the plan's root.
// This module is a leaf: the suite bundle (dist/web/rendered.js) imports it, so it imports nothing heavy.
import { sha256 } from '../../../core/safe-fs.js';
import type { Finding, RenderConfig } from '../../../core/types.js';
import type { TextItem } from '../pseudo/classify.js';

export const RUNS_DIR = '.izzy-ds/cache/web/runs';
/** The committed screenshots the visual check compares with; only `izzy-ds web update-screenshots` writes them. */
export const SCREENSHOTS_DIR = '.izzy-ds/web/screenshots';
export const PLAN_ENV = 'IZZY_DS_WEB_PLAN';
export const UPDATE_ENV = 'IZZY_DS_UPDATE'; // 'all': write every screenshot (izzy-ds web update-screenshots)

export type RenderCheck = 'axe' | 'visual' | 'pseudo' | 'motion';

/**
 * axe's rules that decide from computed colours, which the pass under forced colours leaves out (every other rule runs
 * there). Under forced colours the palette is the user's: Chromium paints its own colours, while getComputedStyle keeps
 * the author's `-webkit-text-fill-color`, which axe 4.14.0 reads as the text colour before `color`. So all three would
 * compare an author's foreground with a forced background, and fail or pass whatever is painted.
 */
export const FORCED_COLORS_UNJUDGED_RULES = ['color-contrast', 'color-contrast-enhanced', 'link-in-text-block'] as const;
/** What a '#forced-colors' unit's detail says, so its pass is never read as a pass of those rules. */
export const FORCED_COLORS_NOTE =
  "axe color-contrast, color-contrast-enhanced and link-in-text-block not judged under forced colours: the palette is the user's, and axe reads the author's colours";
/** Storybook's own markup in iframe.html (its loaders, docs placeholder, no-preview and error panels): never the project's. */
export const STORYBOOK_CHROME = '.sb-wrapper';

export interface RenderUnit {
  id: string;
  component: string;
  state: string;
  config: RenderConfig;
  url: string;
  checks: RenderCheck[]; // [] = no page visit (the unit that only carries rendered impeccable findings)
  forcedColors: boolean; // true only on the nightly '#forced-colors' unit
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
export interface UnitOutcome {
  id: string;
  error?: string;
  axe?: { rule: string; impact: string | null; target: string; help: string }[];
  pseudo?: { wired: boolean; hardCoded: TextItem[] };
  motion?: Finding[]; // loopingAnimations' findings
  motionNotes?: string[]; // what the motion pass couldn't judge (a hover that failed, a covered parking point)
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
