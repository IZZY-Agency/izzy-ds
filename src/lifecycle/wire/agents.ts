import { packageRoot } from '../../core/package-root.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { AgentId, ApplyStep } from '../plan/types.js';

// Both pairs are entries of PROTECTED_KIT_BLOCKS (plan/ownership.ts): remove empties, and update replaces without asking,
// only these (path, marker) pairs holding the text agentsBlock() and the import line regenerate. A test keeps them in step.
export const AGENTS_MARKER = 'izzy-ds';
export const CLAUDE_IMPORT_MARKER = 'izzy-ds-agents';
export const CLAUDE_IMPORT = '@AGENTS.md'; // CLAUDE.md's izzy-ds block: the import line
const TEMPLATE = 'templates/agents/agents-block.md';

/** The AGENTS.md block, from the package's template with its trailing newline trimmed (upsertBlock adds one). */
export async function agentsBlock(pkgRoot: string = packageRoot()): Promise<string> {
  return (await readTextSafe(pkgRoot, TEMPLATE)).replace(/(\r?\n)+$/, '');
}

/** AGENTS.md always; CLAUDE.md imports it for Claude Code, which reads CLAUDE.md alone when one exists. */
export async function agentsSteps(agents: AgentId[], pkgRoot: string = packageRoot()): Promise<ApplyStep[]> {
  const steps: ApplyStep[] = [{ kind: 'managed-block', path: 'AGENTS.md', marker: AGENTS_MARKER, block: await agentsBlock(pkgRoot) }];
  if (agents.includes('claude-code')) steps.push({ kind: 'managed-block', path: 'CLAUDE.md', marker: CLAUDE_IMPORT_MARKER, block: CLAUDE_IMPORT });
  return steps;
}
