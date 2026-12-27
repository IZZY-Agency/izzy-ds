// The hook file impeccable's installer leaves for an agent, from the release table (IMPECCABLE_RELEASES), as a test input:
// an installed skill without it is a repository whose hook file was deleted (issue #83).
import fs from 'node:fs';
import path from 'node:path';
import { IMPECCABLE_RELEASES } from '../../../src/lifecycle/impeccable.js';
import type { AgentId } from '../../../src/lifecycle/plan/types.js';

const RELEASE = IMPECCABLE_RELEASES['4.7.0']!;

export const impeccableHookFile = (agent: AgentId): string => RELEASE.hooks[agent][0]!.file;

/** The file's hooks by event; Cursor's entries are bare handlers, the others' are matcher groups. */
export function impeccableHookDoc(agent: AgentId): { hooks: Record<string, unknown[]> } {
  const hooks: Record<string, unknown[]> = {};
  for (const h of RELEASE.hooks[agent]) {
    const handler = { command: h.command, timeout: h.timeout };
    const matcher = h.matcher === null ? {} : { matcher: h.matcher };
    (hooks[h.event] ??= []).push(agent === 'cursor' ? { ...matcher, ...handler } : { ...matcher, hooks: [{ type: 'command', ...handler }] });
  }
  return { hooks };
}

export function writeImpeccableHooks(root: string, agent: AgentId): void {
  const at = path.join(root, impeccableHookFile(agent));
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, JSON.stringify(impeccableHookDoc(agent), null, 2) + '\n');
}
