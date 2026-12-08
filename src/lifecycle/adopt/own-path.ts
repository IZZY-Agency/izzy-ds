// The adoption report, the proposal and its page are izzy-ds's own files: written with no plan and no rollback copy. So
// each is reached only through real folders spelled exactly (real-path.ts), never through a link to another folder of
// the repository, where the write would replace a team file (review D01; PR #21 review, A4-2).
import { walkRealPath } from '../../check/real-path.js';
import { PlanError } from '../plan/types.js';

/**
 * Throws, naming what is there, unless each part of `rel` is absent, or a real folder (the last one a regular file when
 * `leaf` is 'file') spelled as written. `use` says what izzy-ds does there; `again` is what to run afterwards.
 */
export async function assertOwnPath(root: string, rel: string, leaf: 'file' | 'folder', use: string, again = 'the command again'): Promise<void> {
  const w = await walkRealPath(root, rel, leaf);
  if (w.kind !== 'refused') return;
  const refuse = (found: string): never => {
    throw new PlanError('invalid', `${found}, then run ${again}`);
  };
  if (w.problem === 'spelling') refuse(`${w.at} is spelled otherwise than ${w.wanted}; izzy-ds ${use} only at that exact spelling. Rename it to ${w.name}`);
  const isLeafFile = leaf === 'file' && w.at === rel;
  const link = w.problem === 'symlink';
  if (isLeafFile) refuse(`${w.at} is ${link ? 'a symbolic link' : 'not a regular file'}; izzy-ds ${use} only as a regular file. Remove it`);
  if (link) refuse(`${w.at} is a symbolic link; izzy-ds ${use} only in a plain folder of its own. Replace the link with a folder`);
  refuse(`${w.at} is a file, not a folder; izzy-ds ${use} only in a plain folder of its own. Fix or delete ${w.at}`);
}
