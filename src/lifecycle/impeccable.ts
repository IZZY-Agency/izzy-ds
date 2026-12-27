// impeccable is installed, never copied (spec §9.1 step 2): `npx impeccable@<compat version> install -y
// --providers=<list> --scope=project`. The hooks that installer writes into the agents' settings are impeccable's own;
// this table lists them so the plan, `doctor` and `remove` can name them, and so they are never taken for izzy-ds's.
import { parse as parseYaml } from 'yaml';
import type { Compat } from '../core/compat.js';
import { readTextCapped, readTextHeadSafe } from '../core/safe-fs.js';
import { shellWord } from './shell.js';
import { isStrictSemver, type ImpeccableRecord, type KitManifest } from './plan/manifest.js';
import { isMissing } from './errno.js';
import type { AgentId, ApplyStep, HookListing } from './plan/types.js';

export interface ImpeccableRelease {
  version: string;
  source: string; // where the hook table was read from, and when
  providers: Record<AgentId, 'claude' | 'codex' | 'cursor'>;
  hooks: Record<AgentId, Omit<HookListing, 'agent' | 'owner'>[]>;
}

const CLAUDE_COMMAND =
  '[ ! -f "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" ] || "${CLAUDE_PROJECT_DIR}/.claude/skills/impeccable/scripts/impeccable" hook';
const CODEX_COMMAND = '[ ! -f ".agents/skills/impeccable/scripts/impeccable" ] || ".agents/skills/impeccable/scripts/impeccable" hook';
const CURSOR_COMMAND = '[ ! -f ".cursor/skills/impeccable/scripts/impeccable" ] || ".cursor/skills/impeccable/scripts/impeccable" hook-before-edit';

// Each entry is what `npx impeccable@<version> install -y --providers=claude,codex,cursor --scope=project` wrote into an
// empty `git init` directory on the date in `source`. For Cursor that is a `postToolUse` hook on `^Write$`, not the
// `preToolUse` the plan's first draft listed from the upstream manifests. Codex's entries also carry a
// `commandWindows` twin that a HookListing has no field for; the `command` is the one listed.
export const IMPECCABLE_RELEASES: Record<string, ImpeccableRelease> = {
  '4.7.0': {
    version: '4.7.0',
    source:
      'pbakaus/impeccable tag skill-v4.7.0 (.claude/settings.json, .cursor/hooks.json, crates/skills/src/hook_manifest.rs), checked against the files `npx impeccable@4.7.0 install -y --providers=claude,codex,cursor --scope=project` wrote on 2026-11-26',
    providers: { 'claude-code': 'claude', codex: 'codex', cursor: 'cursor' },
    hooks: {
      'claude-code': [
        { file: '.claude/settings.local.json', event: 'SessionStart', matcher: null, command: CLAUDE_COMMAND, timeout: 5 },
        { file: '.claude/settings.local.json', event: 'PostToolUse', matcher: 'Edit|Write', command: CLAUDE_COMMAND, timeout: 5 },
        { file: '.claude/settings.local.json', event: 'Stop', matcher: null, command: CLAUDE_COMMAND, timeout: 30 },
      ],
      codex: [
        { file: '.codex/hooks.json', event: 'PostToolUse', matcher: 'Edit|Write|apply_patch', command: CODEX_COMMAND, timeout: 5 },
        { file: '.codex/hooks.json', event: 'Stop', matcher: null, command: CODEX_COMMAND, timeout: 30 },
      ],
      cursor: [{ file: '.cursor/hooks.json', event: 'postToolUse', matcher: '^Write$', command: CURSOR_COMMAND, timeout: 5 }],
    },
  },
};

/**
 * The plan's impeccable install step, and the hooks that install writes. `--providers=` holds the agents' providers
 * sorted and de-duplicated, whatever order `agents` comes in; the hooks follow the same order. Throws when compat.json
 * pins a version this table has no entry for (so a compat bump forces a table update), or when no agent is given.
 */
export function impeccableInstall(compat: Compat, agents: AgentId[]): { step: Extract<ApplyStep, { kind: 'run' }>; hooks: HookListing[] } {
  const version = Object.hasOwn(compat.tools, 'impeccable') ? compat.tools.impeccable : undefined;
  if (version === undefined) throw new Error('compat.json pins no impeccable version');
  if (!Object.hasOwn(IMPECCABLE_RELEASES, version)) throw new Error(`no impeccable hook table for ${version}`);
  const release = IMPECCABLE_RELEASES[version]!;
  if (agents.length === 0) throw new Error('impeccable installs for at least one agent; none was given');
  for (const a of agents) if (!Object.hasOwn(release.providers, a)) throw new Error(`impeccable ${version} has no provider for the agent ${String(a)}`);
  const ordered = [...new Set(agents)].sort((a, b) => (release.providers[a] < release.providers[b] ? -1 : release.providers[a] > release.providers[b] ? 1 : 0));
  const providers = ordered.map((a) => release.providers[a]);
  return {
    step: {
      kind: 'run',
      command: ['npx', `impeccable@${version}`, 'install', '-y', `--providers=${providers.join(',')}`, '--scope=project'],
      description: `Install impeccable ${version} for ${providers.join(', ')}`,
    },
    hooks: ordered.flatMap((agent) => release.hooks[agent].map((h): HookListing => ({ agent, owner: 'impeccable', ...h }))),
  };
}

// Where each agent's install puts the skill: claude-code, codex (`.agents`) and cursor, in that order.
export const IMPECCABLE_SKILL_FILES: Record<AgentId, string> = {
  'claude-code': '.claude/skills/impeccable/SKILL.md',
  codex: '.agents/skills/impeccable/SKILL.md',
  cursor: '.cursor/skills/impeccable/SKILL.md',
};
// Issue #139: the rest of what `npx impeccable@4.7.0 install` wrote for each agent besides the hooks IMPECCABLE_RELEASES
// lists (a real install for each provider, 2026-12-26): the skill's folder, and its agents beside the team's own (none for
// codex). `*` stands for the part of a file's name that differs.
export const IMPECCABLE_LEAVES: Record<AgentId, string[]> = {
  'claude-code': ['.claude/skills/impeccable/', '.claude/agents/impeccable-*.md'],
  codex: ['.agents/skills/impeccable/'],
  cursor: ['.cursor/skills/impeccable/', '.cursor/agents/impeccable-*.md'],
};
const objectOf = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
// Every handler under a hook file's `hooks.<event>`: a group's `hooks` entries, or a bare handler.
export function handlersOf(doc: unknown, event?: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const group of groupsOf(doc, event)) {
    out.push(group);
    if (Array.isArray(group['hooks'])) out.push(...(group['hooks'] as unknown[]).map(objectOf));
  }
  return out;
}
const groupsOf = (doc: unknown, event?: string): Record<string, unknown>[] =>
  Object.entries(objectOf(objectOf(doc)['hooks'])).flatMap(([e, list]) => (Array.isArray(list) && (event === undefined || e === event) ? (list as unknown[]).map(objectOf) : []));

// The Windows twin of CODEX_COMMAND, as the same install wrote it (2026-12-26)
const CODEX_WINDOWS_COMMAND = 'cmd /c if exist ".agents\\skills\\impeccable\\scripts\\impeccable.cmd" ".agents\\skills\\impeccable\\scripts\\impeccable.cmd" hook';
/**
 * Whether the hook file `file`, holding `text`, registers a handler impeccable's installer wrote, under the event it writes it
 * to (issue #139); null when `text` isn't a hook file's (no JSON object, or another shape anywhere on the way to
 * the handlers of those events).
 */
export function registersImpeccable(file: string, text: string): boolean | null {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  if (!isObject(doc)) return null;
  const hooks = doc['hooks'];
  if (hooks === undefined) return false;
  if (!isObject(hooks)) return null;
  const listings = Object.values(IMPECCABLE_RELEASES).flatMap((r) => Object.values(r.hooks).flat()).filter((l) => l.file === file);
  for (const { event } of listings) {
    const groups = Object.hasOwn(hooks, event) ? hooks[event] : [];
    if (!Array.isArray(groups)) return null;
    for (const g of groups as unknown[]) {
      if (!isObject(g) || (g['hooks'] !== undefined && !(Array.isArray(g['hooks']) && g['hooks'].every(isObject)))) return null;
    }
  }
  // Cursor's handlers name no type
  const runs = (h: Record<string, unknown>) => h['type'] === undefined || h['type'] === 'command';
  return listings.some((l) =>
    handlersOf(doc, l.event).some((h) => runs(h) && (h['command'] === l.command || (l.command === CODEX_COMMAND && h['commandWindows'] === CODEX_WINDOWS_COMMAND))),
  );
}
// Claude Code's shared settings: impeccable's installer leaves its hooks there when it finds them, and writes no other file.
const SHARED_HOOKS: Partial<Record<AgentId, string>> = { 'claude-code': '.claude/settings.json' };
const MAX_HOOK_FILE = 1024 * 1024;
// The folder every command of impeccable's hooks names, in either spelling of a path: any release's, and one a team edited.
const runsImpeccable = (h: Record<string, unknown>) => ['command', 'commandWindows'].some((k) => typeof h[k] === 'string' && /skills[\\/]impeccable[\\/]/.test(h[k]));

type ReleaseHook = ImpeccableRelease['hooks'][AgentId][number];

/**
 * impeccable's hooks of `agent` on disk, against what its `installer` writes (issue #83): one reading for the plans that
 * repair them and for doctor. The states follow what the repairs do (real runs of impeccable@4.7.0, 2026-12-27):
 * - `gone`: no hook of impeccable's is there, and `file` is where the installer writes them. Only here does it write any:
 *   over a file with one event removed or a command the team edited it says "up to date", so an install planned there
 *   would change nothing and be planned again by every later run;
 * - `there`: at least one is, in `file`. `missing`: the events without one; `edited`: the events whose hook runs another
 *   command; `ownRepair`: whether impeccable's `hooks on` adds the missing ones and changes nothing else (it resets each
 *   command, matcher and timeout to its own, and repeats in the local file what the shared settings hold);
 * - `unread`: `file` can't be read as a hook file, so nothing is judged.
 * Null for a release with no hook table here.
 */
export type ImpeccableHooks =
  | { kind: 'gone'; file: string }
  | { kind: 'there'; file: string; missing: ReleaseHook[]; edited: ReleaseHook[]; ownRepair: boolean }
  | { kind: 'unread'; file: string };
export async function impeccableHooks(root: string, agent: AgentId, installer: string): Promise<ImpeccableHooks | null> {
  const listings = Object.hasOwn(IMPECCABLE_RELEASES, installer) ? IMPECCABLE_RELEASES[installer]!.hooks[agent] : [];
  const file = listings[0]?.file;
  if (file === undefined) return null;
  const shared = SHARED_HOOKS[agent];
  const holding: { at: string; doc: unknown }[] = [];
  for (const at of shared === undefined ? [file] : [file, shared]) {
    try {
      const { text } = await readTextCapped(root, at, MAX_HOOK_FILE); // '' for a file past the cap, which is no hook file
      if (registersImpeccable(at, text) === null) return { kind: 'unread', file: at };
      const doc = JSON.parse(text) as unknown;
      if (handlersOf(doc).some(runsImpeccable)) holding.push({ at, doc });
    } catch (e) {
      if (!isMissing(e)) return { kind: 'unread', file: at };
    }
  }
  if (holding.length === 0) return { kind: 'gone', file };
  const missing: ReleaseHook[] = [];
  const edited: ReleaseHook[] = [];
  let asWritten = true;
  for (const l of listings) {
    // a group with its handlers, or a bare handler, which is its own group
    const mine = holding.flatMap(({ doc }) => groupsOf(doc, l.event).flatMap((g) => [g, ...(Array.isArray(g['hooks']) ? (g['hooks'] as unknown[]).map(objectOf) : [])].filter(runsImpeccable).map((h) => ({ g, h }))));
    if (mine.length === 0) missing.push(l);
    else if (!mine.some(({ h }) => h['command'] === l.command)) edited.push(l);
    if (mine.some(({ g, h }) => h['command'] !== l.command || h['timeout'] !== l.timeout || (g['matcher'] ?? null) !== l.matcher)) asWritten = false;
  }
  return { kind: 'there', file: holding[0]!.at, missing, edited, ownRepair: asWritten && holding.every(({ at }) => at === file) };
}

/** The fields of a release's hook, as a person adds them by hand. */
export function hookFields(l: ReleaseHook): string {
  const fields = { matcher: l.matcher ?? undefined, command: l.command, commandWindows: l.command === CODEX_COMMAND ? CODEX_WINDOWS_COMMAND : undefined, timeout: l.timeout };
  return Object.entries(fields).flatMap(([k, v]) => (v === undefined ? [] : [`${JSON.stringify(k)}: ${JSON.stringify(v)}`])).join(', ');
}

/** Where impeccable's hooks are gone, what is said of it: the plan's note and doctor's line name the init that repairs it. */
export function hooksGoneMessage(file: string, agent: AgentId, cli: string, packageDir: string): string {
  return `impeccable's hooks are missing from ${file}; run ${cli} init${dirFlagOf(packageDir)} --agents ${agent} to install them again`;
}
// the init that repairs it plans the same package: a repository wired from a nested packageDir before scaffold wrote
// the config would otherwise plan from '.' (PR #21 review)
const dirFlagOf = (packageDir: string): string => (packageDir === '.' ? '' : ` --package-dir ${shellWord(packageDir)}`);

const MAX_FRONTMATTER = 16 * 1024;

// The frontmatter's version: the text must open with `---` and hold a closing `---` line ended by a line break, or
// ending the file. `complete` says the read reached the file's end; a read the 16 KiB limit cut short never takes the
// buffer's end for the file's, so a cut after the dashes of a longer `---x` line is no closing line (PR #21 review).
// The version passes manifest.ts's isStrictSemver, the one validator the record uses too, so a planted value (escape
// sequences, a long string, leading zeros) never reaches a printed message or the manifest.
function frontmatterVersion(text: string, complete: boolean): string | null {
  const m = (complete ? /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/ : /^---\r?\n([\s\S]*?)\r?\n---\r?\n/).exec(text);
  if (m === null) return null;
  let doc: unknown;
  try {
    doc = parseYaml(m[1]!);
  } catch {
    return null;
  }
  const own = (o: unknown, k: string): unknown => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? (o as Record<string, unknown>)[k] : undefined);
  // the Claude Code and Cursor installs write `version:`; the Codex one writes it under `metadata:`
  const v = own(doc, 'version') ?? own(own(doc, 'metadata'), 'version');
  return typeof v === 'string' && isStrictSemver(v) ? v : null;
}

// One agent's SKILL.md: absent (no file), or present with its version (null when it holds none that reads: no
// frontmatter, no strict SemVer version, or a file izzy-ds doesn't read, such as a link out of the repository).
async function readBundle(root: string, agent: AgentId): Promise<{ present: boolean; version: string | null }> {
  let text: string;
  try {
    text = await readTextHeadSafe(root, IMPECCABLE_SKILL_FILES[agent], MAX_FRONTMATTER);
  } catch (e) {
    return { present: !isMissing(e), version: null };
  }
  // readTextHeadSafe drops at most 3 bytes of a character the limit cuts, so a text this short is the whole file
  const complete = Buffer.byteLength(text, 'utf8') + 4 <= MAX_FRONTMATTER;
  return { present: true, version: frontmatterVersion(text, complete) };
}

/** The skill version in one agent's SKILL.md (first 16 KB), or null when it is absent, unreadable or has no strict SemVer version. */
export async function readBundleVersion(root: string, agent: AgentId): Promise<string | null> {
  return (await readBundle(root, agent)).version;
}

// readBundleVersion reads the version of the installed skill bundle, not of the impeccable CLI that installed it, and it
// is not comparable to compat.tools.impeccable: `npx impeccable@4.7.0 install` downloads the current skill release, so on
// 2026-11-26 it wrote skills whose SKILL.md says 4.11.1. The manifest records what was installed (`impeccable` in
// plan/manifest.ts, written by apply from impeccableRecordAfter) and checkImpeccableRecord compares the files with it.

const PROVIDER_AGENT: Record<string, AgentId> = { claude: 'claude-code', codex: 'codex', cursor: 'cursor' };
const AGENT_ORDER: AgentId[] = ['claude-code', 'codex', 'cursor'];

/** The installer pin and agents of an impeccable install run step's command, or null for any other command. `npx --prefix=/`, the
 * form that never runs the project's own copy, is read as `npx` is (issue #139). */
export function installOf(argv: readonly string[]): { installer: string; agents: AgentId[] } | null {
  const command = argv[1] === '--prefix=/' ? [argv[0], ...argv.slice(2)] : argv;
  if (command[0] !== 'npx' || !command[1]?.startsWith('impeccable@') || command[2] !== 'install') return null;
  const flag = argv.find((a) => a.startsWith('--providers='));
  const agents = (flag === undefined ? [] : flag.slice('--providers='.length).split(',')).flatMap((p) => (Object.hasOwn(PROVIDER_AGENT, p) ? [PROVIDER_AGENT[p]!] : []));
  return { installer: command[1].slice('impeccable@'.length), agents };
}

/**
 * The record apply saves in the manifest once the plan's steps ran: when `steps` hold an impeccable install, the installer
 * pin it ran at and, for every agent it installed, the bundle version now on disk (an agent whose skill holds no readable
 * version is left out); the agents it did not install keep what `previous` recorded. Without an install step, `previous`.
 */
export async function impeccableRecordAfter(root: string, steps: readonly ApplyStep[], previous: ImpeccableRecord | undefined): Promise<ImpeccableRecord | undefined> {
  let record = previous;
  for (const step of steps) {
    const install = step.kind === 'run' ? installOf(step.command) : null;
    if (install === null) continue;
    const bundles: ImpeccableRecord['bundles'] = { ...record?.bundles };
    for (const agent of install.agents) {
      const found = await readBundleVersion(root, agent);
      if (found === null) delete bundles[agent];
      else bundles[agent] = found;
    }
    record = { installer: install.installer, bundles };
  }
  return record;
}

export interface ImpeccableFinding {
  agent: AgentId;
  state: 'ok' | 'drift' | 'unrecorded' | 'no-hooks'; // no-hooks: the recorded bundle is there, its hooks are not (issue #83)
  recorded: string | null;
  onDisk: string | null;
  message: string | null; // null when ok
}

/**
 * Compares each agent's installed impeccable skill with what the manifest recorded, never with compat's pin: that is the
 * installer's version, and the bundle it downloads is a different one. One finding per agent that has a record or a skill
 * file, in the order claude-code, codex, cursor. `cli` is the izzy-ds prefix for printed commands (cliCommand); the way
 * out of drift, and the way to record, is the command that runs the install again (with `--package-dir` for a nested
 * `packageDir`). A skill file that is there but holds no readable version is reported too, never taken for an absent one.
 * The recorded bundle without its hooks is a finding of its own (issue #83): init's re-run and update install again over
 * every state but `ok`.
 */
export async function checkImpeccableRecord(root: string, manifest: KitManifest, cli: string, packageDir = '.'): Promise<ImpeccableFinding[]> {
  const findings: ImpeccableFinding[] = [];
  for (const agent of AGENT_ORDER) {
    const recorded = manifest.impeccable?.bundles[agent] ?? null;
    const { present, version: onDisk } = await readBundle(root, agent);
    const file = IMPECCABLE_SKILL_FILES[agent];
    const again = `run ${cli} init${dirFlagOf(packageDir)} --agents ${agent} to install it again and record it`;
    if (recorded === null && !present) continue;
    if (recorded !== null && recorded === onDisk) {
      const hooks = await impeccableHooks(root, agent, manifest.impeccable!.installer);
      if (hooks?.kind === 'gone') findings.push({ agent, state: 'no-hooks', recorded, onDisk, message: hooksGoneMessage(hooks.file, agent, cli, packageDir) });
      else findings.push({ agent, state: 'ok', recorded, onDisk, message: null });
    } else if (recorded === null) {
      const what = onDisk === null ? `impeccable in ${file} holds no readable version and is` : `impeccable ${onDisk} in ${file} is`;
      findings.push({ agent, state: 'unrecorded', recorded, onDisk, message: `${what} not recorded in the manifest (an older manifest, or installed by hand); ${again}` });
    } else {
      const now = !present ? `${file} is missing` : onDisk === null ? `${file} holds no readable version` : `${file} holds ${onDisk}`;
      findings.push({ agent, state: 'drift', recorded, onDisk, message: `impeccable changed since izzy-ds installed it: the manifest recorded ${recorded}, ${now}; ${again}` });
    }
  }
  return findings;
}
