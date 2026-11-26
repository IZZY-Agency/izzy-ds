import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { packageRoot } from '../../core/package-root.js';
import { readTextSafe } from '../../core/safe-fs.js';
import type { AgentId, ApplyStep } from '../plan/types.js';

export const SKILL_DIRS: Record<AgentId, string> = {
  'claude-code': '.claude/skills/izzy-ds',
  codex: '.agents/skills/izzy-ds',
  cursor: '.cursor/skills/izzy-ds',
};
const SOURCE_DIR = 'skills/izzy-ds';

// Every regular file under the package's skill folder, as a path relative to it, in code point order. A symlink or other
// special entry is not copied.
async function skillFiles(pkgRoot: string, rel = ''): Promise<string[]> {
  const base = rel === '' ? SOURCE_DIR : `${SOURCE_DIR}/${rel}`;
  const entries = await readdir(join(pkgRoot, ...base.split('/')), { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const child = rel === '' ? e.name : `${rel}/${e.name}`;
    if (e.isDirectory()) out.push(...(await skillFiles(pkgRoot, child)));
    else if (e.isFile()) out.push(child);
  }
  return out;
}

/** One kit `create` per skill file and agent folder; `source` names the package file the contents came from. */
export async function skillSteps(agents: AgentId[], pkgRoot: string = packageRoot()): Promise<ApplyStep[]> {
  const files = await Promise.all((await skillFiles(pkgRoot)).map(async (rel) => ({ rel, contents: await readTextSafe(pkgRoot, `${SOURCE_DIR}/${rel}`) })));
  const steps: ApplyStep[] = [];
  for (const agent of new Set(agents)) {
    for (const { rel, contents } of files) {
      steps.push({ kind: 'create', path: `${SKILL_DIRS[agent]}/${rel}`, contents, owner: 'kit', source: `${SOURCE_DIR}/${rel}` });
    }
  }
  return steps;
}
