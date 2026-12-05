// `izzy-ds adopt --level <scope>=<level> --reason "<who>: <why>"` (Plan 3 Task 13, spec §7.1, §9.2): the plan that changes
// one level in .izzy-ds/config.json and records why in its `levelChanges`. One `integrate` on the config, cut into the
// text as it is (sync's pin step does the same), so every other byte of the team's config stays. When the scope is ios,
// the kit's SwiftLint config follows the level (Plan 5 Task 10 step 3): the ios adapter's install steps are asked with
// the new level, and only their kit `create` of .izzy-ds/ios/swiftlint.yml is kept; finalizePlan keeps it as a
// replacement while the file is the kit's own (its manifest digest), drops it when unchanged and reports a hand-edited
// one as a conflict. Raising a level needs the readiness check (Task 23), which isn't built: it is refused.
import { adapters as registeredAdapters } from '../../adapters/index.js';
import type { Adapter } from '../../core/adapter.js';
import { CONFIG_PATH, ConfigError, parseConfig, type Config, type LevelChange } from '../../core/config.js';
import { readTextCapped } from '../../core/safe-fs.js';
import type { Level, Scope } from '../../core/types.js';
import { REASON } from '../../check/baseline.js';
import { isMissing } from '../errno.js';
import { readJsonSpans, type JsonSpan } from '../json.js';
import { cliCommand } from '../package.js';
import { finalizePlan } from '../plan/finalize.js';
import { PlanError, type ApplyStep, type Plan } from '../plan/types.js';
import { packageInfo } from '../wire/wire.js';
import { plannedContents } from '../setup.js';
import { setupLine } from './phases.js';

export const SWIFTLINT_CONFIG_PATH = '.izzy-ds/ios/swiftlint.yml';
export const LEVELS: readonly Level[] = ['observe', 'baseline', 'strict'];
export const SCOPES: readonly Scope[] = ['core', 'web', 'ios', 'android'];
// a config is a few kilobytes; one past this is refused rather than read whole
export const MAX_CONFIG_BYTES = 1024 * 1024;

export interface LevelChangeDeps {
  pkgRoot?: string;
  adapters?: readonly Adapter[]; // default: the registered ones
  env?: NodeJS.ProcessEnv; // locates the per-user folder for finalizePlan's gates; default process.env
  createdAt?: string; // the planning run's time (the CLI's planningTime); default now
}

/** The message a raise gets until the readiness check (Task 23) is built. It names no command. */
export const RAISE_REFUSED = "raising a level needs the readiness check (Task 23), which isn't built in this version; only lowering a level can be planned";

const where = (scope: Scope) => (scope === 'core' ? 'core' : `platforms.${scope}`);

// the object member `key` of `span`, or undefined
const memberOf = (span: JsonSpan | undefined, key: string) => (span?.kind === 'object' ? span.members.find((m) => m.key === key) : undefined);

// `value` as JSON at the indent of the line holding `at`, one level deeper for each nested line
function rendered(text: string, at: number, value: unknown, extra = ''): string {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))![0] + extra;
  return JSON.stringify(value, null, 2).split('\n').join(`\n${indent}`);
}

/** The config text with `scope`'s level set to `to` and `entry` appended to levelChanges, every other byte kept. */
function changedText(text: string, scope: Scope, to: Level, entry: LevelChange): string {
  const read = readJsonSpans(text);
  if (!read.ok || read.tree.kind !== 'object') throw new PlanError('invalid', `${CONFIG_PATH} isn't a JSON object izzy-ds can edit${read.ok ? '' : ` (${read.reason})`}`);
  const tree = read.tree;
  const holder = scope === 'core' ? memberOf(tree, 'core') : memberOf(memberOf(tree, 'platforms')?.value, scope);
  const level = memberOf(holder?.value, 'level');
  if (level === undefined) throw new PlanError('invalid', `${CONFIG_PATH} has no ${where(scope)}.level to change`);
  const edits: { start: number; end: number; text: string }[] = [{ start: level.value.start, end: level.value.end, text: JSON.stringify(to) }];
  const changes = memberOf(tree, 'levelChanges');
  if (changes !== undefined) {
    const list = changes.value;
    if (list.kind !== 'array') throw new PlanError('invalid', `${CONFIG_PATH}: levelChanges isn't a list`);
    const last = list.items.at(-1);
    if (last === undefined) edits.push({ start: list.start, end: list.end, text: rendered(text, changes.start, [entry]) });
    else edits.push({ start: last.end, end: last.end, text: `,\n${/^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', last.start - 1) + 1))![0]}${rendered(text, last.start, entry)}` });
  } else {
    const last = tree.members.at(-1)!; // a config has members: parseConfig loaded it
    const lineStart = text.lastIndexOf('\n', last.start - 1) + 1;
    const indent = /^[ \t]*/.exec(text.slice(lineStart))![0];
    edits.push({ start: last.value.end, end: last.value.end, text: `,\n${indent}"levelChanges": ${rendered(text, last.start, [entry])}` });
  }
  let after = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) after = after.slice(0, e.start) + e.text + after.slice(e.end);
  return after;
}

/**
 * The plan for one level change (see the header). A same-level change gives an empty plan; a raise throws
 * PlanError('invalid') with RAISE_REFUSED; a reason that isn't `<who decided>: <why>` (Plan 2's REASON) throws
 * PlanError('invalid') naming --reason.
 */
export async function planLevelChange(
  root: string,
  change: { scope: Scope; to: Level; reason: string; date: string },
  deps: LevelChangeDeps = {},
): Promise<Plan> {
  if (!REASON.test(change.reason)) throw new PlanError('invalid', `--reason must say who decided and why, as "<who>: <why>" (got ${JSON.stringify(change.reason)})`);
  let text: string;
  try {
    const read = await readTextCapped(root, CONFIG_PATH, MAX_CONFIG_BYTES);
    if (read.tooLarge) throw new PlanError('invalid', `${CONFIG_PATH} is larger than ${MAX_CONFIG_BYTES} bytes; izzy-ds doesn't edit it`);
    text = read.text;
  } catch (e) {
    if (!isMissing(e)) throw e;
    const cli = await cliCommand(root, '.', deps.pkgRoot);
    throw new PlanError('invalid', `${CONFIG_PATH} is missing: a level is changed in a project izzy-ds is set up in; plan the setup first: run ${cli} adopt --wire and apply its plan, then ${setupLine(cli, 'import')} (in a consumer, ${setupLine(cli, 'home')})`);
  }
  let config: Config;
  try {
    config = parseConfig(text);
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `${CONFIG_PATH}: ${e.message}`);
    throw e;
  }
  const from = change.scope === 'core' ? config.core.level : config.platforms[change.scope]?.level;
  if (from === undefined) throw new PlanError('invalid', `${CONFIG_PATH} doesn't set up ${change.scope}, so it has no level to change`);
  const draft = { command: 'adopt' as const, phase: 'level', createdAt: deps.createdAt ?? new Date().toISOString(), packageDir: config.packageDir };
  if (from === change.to) return finalizePlan(root, { ...draft, steps: [] }, deps.pkgRoot, deps.env);
  if (LEVELS.indexOf(change.to) > LEVELS.indexOf(from)) throw new PlanError('invalid', RAISE_REFUSED);

  const entry: LevelChange = { scope: change.scope, from, to: change.to, reason: change.reason, date: change.date };
  const after = changedText(text, change.scope, change.to, entry);
  let next: Config;
  try {
    next = parseConfig(after);
  } catch (e) {
    if (e instanceof ConfigError) throw new PlanError('invalid', `the level change would leave a config izzy-ds can't load: ${e.message}`);
    throw e;
  }
  const steps: ApplyStep[] = [
    { kind: 'integrate', path: CONFIG_PATH, before: text, after, description: `lower ${where(change.scope)}.level from ${from} to ${change.to} (${change.reason})` },
  ];
  if (change.scope === 'ios') {
    const ios = (deps.adapters ?? registeredAdapters).find((a) => a.platform === 'ios');
    // no ios adapter registered (before Plan 5): the config step alone; the kit file, if any, follows on the next update
    if (ios !== undefined) {
      const { pm } = await packageInfo(root, config.packageDir);
      const planned = await ios.installSteps({ root, config: next, mode: 'adopt', packageManager: pm, plannedFiles: await plannedContents(root, steps) });
      for (const s of planned) if (s.kind === 'create' && s.path === SWIFTLINT_CONFIG_PATH) steps.push(s);
    }
  }
  return finalizePlan(root, { ...draft, steps }, deps.pkgRoot, deps.env);
}
