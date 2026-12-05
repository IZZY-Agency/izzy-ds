// Scratch copies of this repository for the release scripts' tests (test/repo/release*.test.ts): the scripts run as
// child processes on a temp copy, never on the real native-dist/ or README.md.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tempDir } from './temp.js';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** A temp repository: a copy of each `rel` from this one (scripts, manifests), at the same relative path. */
export function scratchRepo(rels: string[]): string {
  const dir = tempDir('izzy-release-');
  for (const rel of rels) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    copyFileSync(path.join(ROOT, rel), path.join(dir, rel));
  }
  return dir;
}

/** Runs `script` (a path inside `repo`) with Node from `cwd` (default: a folder outside the repository). */
export function runScript(repo: string, script: string, args: string[] = [], cwd: string = tempDir('izzy-release-cwd-')) {
  const r = spawnSync(process.execPath, [path.join(repo, script), ...args], { cwd, encoding: 'utf8' });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Writes `text` at `rel` under `dir`, making its folders. */
export function writeAt(dir: string, rel: string, text: string | Uint8Array): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
}
