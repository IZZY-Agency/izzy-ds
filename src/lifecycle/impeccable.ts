// impeccable is installed, never copied (spec §9.1 step 2): `npx impeccable@<compat version> install -y
// --providers=<list> --scope=project`. The hooks that installer writes into the agents' settings are impeccable's own;
// this table lists them so the plan, `doctor` and `remove` can name them, and so they are never taken for izzy-ds's.
import { parse as parseYaml } from 'yaml';
import type { Compat } from '../core/compat.js';
import { readTextSafe } from '../core/safe-fs.js';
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
const SKILL_FILES = ['.claude/skills/impeccable/SKILL.md', '.agents/skills/impeccable/SKILL.md', '.cursor/skills/impeccable/SKILL.md'] as const;
const MAX_FRONTMATTER = 16 * 1024;

function frontmatterVersion(text: string): string | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text.slice(0, MAX_FRONTMATTER));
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
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

/**
 * The `version` in the frontmatter of the first existing of the claude-code, codex and cursor skill files, or null
 * when none exists, that file has no version, or it can't be read (a link is never followed).
 */
export async function installedImpeccableVersion(root: string): Promise<string | null> {
  for (const rel of SKILL_FILES) {
    let text: string;
    try {
      text = await readTextSafe(root, rel);
    } catch {
      continue; // absent, or not a plain file inside the repo
    }
    return frontmatterVersion(text);
  }
  return null;
}
