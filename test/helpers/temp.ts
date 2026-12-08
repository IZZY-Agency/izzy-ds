// The one way tests make temp folders (test/repo/hygiene.test.ts refuses the raw call anywhere else in test/). A
// folder made in a test, or in a beforeEach, is removed when that test finishes, through vitest's onTestFinished:
// vitest 5 runs it after every test, one that fails or times out included, while a test's own `finally` never runs
// once it has timed out (vitest moves on and ends the worker). onTestFinished can't be called outside a test, so a
// folder made in a beforeAll or at a module's top level is removed after the file's last test instead
// (temp-setup.ts, a vitest setup file, calls removeFileTemps in an afterAll).
import { chmodSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { onTestFinished } from 'vitest';

const fileScoped: string[] = [];

/** A new folder `<parent>/<prefix>XXXXXX` (parent: the OS temp directory), removed after the test, or after the file. */
export function tempDir(prefix: string, parent: string = tmpdir()): string {
  const dir = mkdtempSync(path.join(parent, prefix));
  try {
    onTestFinished(() => removeTemp(dir));
  } catch {
    fileScoped.push(dir); // outside a test
  }
  return dir;
}

/** Removes the folders made outside a test; temp-setup.ts calls it once the file's tests are done. */
export function removeFileTemps(): void {
  for (const dir of fileScoped.splice(0).reverse()) removeTemp(dir);
}

// rm -rf; when that fails, once more after making every folder in it listable and writable again (a test that locks
// one, chmod 000, may time out before it unlocks it).
function removeTemp(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    unlock(dir);
    rmSync(dir, { recursive: true, force: true });
  }
}
function unlock(dir: string): void {
  try {
    chmodSync(dir, 0o700);
  } catch {
    return; // gone, or not ours to change
  }
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) if (e.isDirectory() && !e.isSymbolicLink()) unlock(path.join(dir, e.name));
}
