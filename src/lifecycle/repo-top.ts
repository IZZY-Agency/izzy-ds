// In izzy-ds 0.1, init (the wire and the setup, and adopt's, which plan through them) needs the izzy-ds root at the top
// of its git repository (PR #21 review, ruling 1): GitHub reads the CI workflow and CODEOWNERS setup writes only there,
// the workflow's paths are the checkout's, and the Codex hook finds the CLI from `git rev-parse --show-toplevel`. A
// monorepo keeps the root at the top and names its package with packageDir (--package-dir). build, check and sync
// still work in a nested project.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { workTreeTop } from '../check/git.js';
import { PlanError } from './plan/types.js';

/** PlanError('invalid') naming --package-dir when `root` is inside a git work tree but not at its top; outside git, nothing. */
export async function assertRepoTop(root: string): Promise<void> {
  const top = await workTreeTop(root);
  if (top === null) return;
  let here: string;
  try {
    here = await realpath(root);
  } catch {
    here = path.resolve(root);
  }
  if (here === top) return;
  throw new PlanError(
    'invalid',
    `${here} is below the top of its git repository (${top}); in izzy-ds 0.1 init needs the izzy-ds root at the repository's top, where GitHub reads the CI workflow and CODEOWNERS: run init there, and name a package below it with --package-dir <dir>`,
  );
}
