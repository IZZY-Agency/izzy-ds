// Test-only FIFO helpers for the "a FIFO never blocks a read" cases. mkfifo is POSIX; Windows has no FIFOs in a
// directory tree, so callers skip there.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

export const noFifos = process.platform === 'win32';

const made: string[] = [];

/** Creates a FIFO at `abs` (replacing nothing: the caller removes any file first). */
export function mkfifo(abs: string): void {
  execFileSync('mkfifo', [abs]);
  made.push(abs);
}

/**
 * Frees every read still blocked opening one of the FIFOs made here (code that waits for a writer), by opening each
 * for writing without blocking and closing it at once. Call it in afterEach, before removing the directory: otherwise a
 * hung read keeps a worker thread forever.
 */
export function releaseFifos(): void {
  for (const abs of made.splice(0)) {
    try {
      fs.closeSync(fs.openSync(abs, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
    } catch {
      // ENXIO: no reader is waiting; ENOENT: already removed
    }
  }
}
