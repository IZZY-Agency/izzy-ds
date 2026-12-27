// The hook files impeccable's real installer wrote (test/fixtures/impeccable-hooks, whose README says when and how), never
// built from the kit's own table: an installed skill without its hook file is a repository whose file was deleted (#83).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentId } from '../../../src/lifecycle/plan/types.js';

const FILES: Record<AgentId, string> = { 'claude-code': '.claude/settings.local.json', codex: '.codex/hooks.json', cursor: '.cursor/hooks.json' };
export const DECLINED_CONFIG = '.impeccable/config.local.json';
export const SHARED_CONFIG = '.impeccable/config.json';

export const capturedHooks = (name: string): string => fs.readFileSync(fileURLToPath(new URL(`../../fixtures/impeccable-hooks/${name}`, import.meta.url)), 'utf8');
export const impeccableHookFile = (agent: AgentId): string => FILES[agent];

/** The file's hooks by event; Cursor's entries are bare handlers, the others' are matcher groups. */
export const impeccableHookDoc = (agent: AgentId): { hooks: Record<string, unknown[]> } => JSON.parse(capturedHooks(`${agent}.fresh.json`)) as { hooks: Record<string, unknown[]> };

function write(root: string, rel: string, text: string): void {
  const at = path.join(root, rel);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, text);
}
export const writeImpeccableHooks = (root: string, agent: AgentId): void => write(root, FILES[agent], capturedHooks(`${agent}.fresh.json`));

/** What the installer's run leaves of `agent`'s hook file: the captured output for the file it found. A state no real run
 * was captured over throws, so no test passes on an output nobody saw. */
export function replayInstaller(root: string, agent: AgentId): void {
  const at = path.join(root, FILES[agent]);
  const found = fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : null;
  // "Skills are up to date": the same run with the answer in either file
  for (const config of [DECLINED_CONFIG, SHARED_CONFIG].map((c) => path.join(root, c))) if (fs.existsSync(config) && fs.readFileSync(config, 'utf8') === capturedHooks('declined.config.local.json')) return;
  if (found === null) return writeImpeccableHooks(root, agent);
  if (found === '{}\n') return write(root, FILES[agent], capturedHooks(`${agent}.from-empty.json`));
  for (const kit of agent === 'codex' ? ['izzy-ds-only', 'izzy-ds-in-empty'] : []) {
    if (found === capturedHooks(`codex.${kit}.json`)) return write(root, FILES[agent], capturedHooks(`codex.from-${kit}.json`));
  }
  throw new Error(`no run of the installer was captured over this ${FILES[agent]}: ${found}`);
}
