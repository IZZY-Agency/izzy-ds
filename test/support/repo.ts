// Test-only helpers; every value passed through them is a labelled test input.
import { rm } from 'node:fs/promises';
import type { CommandIO } from '../../src/cli/command-io.js';
import { writeFileSafe } from '../../src/core/safe-fs.js';
import { tempDir } from '../helpers/temp.js';

/**
 * A temp folder holding `files`, removed after the test that made it (test/helpers/temp.ts); removeRepo removes it
 * sooner. One whose files can't be written is removed here at once.
 */
export async function makeRepo(files: Record<string, string>): Promise<string> {
  const root = tempDir('izzy-ds-test-');
  try {
    for (const [rel, text] of Object.entries(files)) await writeFileSafe(root, rel, text);
  } catch (err) {
    await rm(root, { recursive: true, force: true });
    throw err;
  }
  return root;
}

export async function writeRepoFile(root: string, rel: string, text: string): Promise<void> {
  await writeFileSafe(root, rel, text);
}

export async function removeRepo(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

export function fakeIO(root: string, env: NodeJS.ProcessEnv = {}): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    root,
    env,
    stdout,
    stderr,
    out: (s) => void stdout.push(s),
    err: (s) => void stderr.push(s),
    today: () => '2026-10-26', // test input
  };
}
