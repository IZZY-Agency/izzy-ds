// Test helpers for the rendered pass (Plan 4 Task 12).
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { kitWebFiles } from '../../../src/adapters/web/kit-files.js';
import { classifyProject } from '../../../src/adapters/web/project.js';

/**
 * Writes the `.izzy-ds/web/` entries of `kitWebFiles` (the Playwright config and spec) into `root`, whose
 * `.izzy-ds/web/` is gitignored under test/fixtures. The entries Task 15 adds under `packageDir` are never written, so a
 * fixture never gains an untracked kit file.
 */
export function materializeKitFiles(root: string, packageDir = '.'): string[] {
  const written: string[] = [];
  for (const f of kitWebFiles(classifyProject({}, {}), packageDir)) {
    if (!f.path.startsWith('.izzy-ds/web/')) continue;
    const abs = path.join(root, f.path);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, f.contents);
    written.push(f.path);
  }
  return written;
}

/**
 * How long a waiter waits for the port lock, and the timeout of the tests that take it (the lock may be held through a
 * whole rendered run): a waiter never gives up before the test it belongs to does.
 */
export const PORT_WAIT_MS = 900_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const mtimeOf = (p: string): number => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return Date.now(); // gone already: the next mkdir decides
  }
};

/**
 * Runs `fn` while this process holds the machine-wide lock for a fixed test port. Vitest runs test files in parallel,
 * and both server.test.ts and run-rendered.slow.test.ts start test/fixtures/web-static's server on its fixed port 4391
 * (its config's baseUrl): each takes the lock around the time it holds the port, so neither sees the other's server.
 * The lock is a directory (mkdir is atomic) holding the owner's pid; a lock whose owner is gone is taken over.
 */
export async function withPortLock<T>(port: number, fn: () => Promise<T>, waitMs = PORT_WAIT_MS): Promise<T> {
  const release = await acquirePortLock(port, waitMs);
  try {
    return await fn();
  } finally {
    release();
  }
}

/** Takes the lock `withPortLock` describes and returns its release, for a lock held from a beforeAll to an afterAll. */
export async function acquirePortLock(port: number, waitMs = PORT_WAIT_MS): Promise<() => void> {
  const dir = path.join(tmpdir(), `izzy-ds-test-port-${port}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(path.join(dir, 'pid'), String(process.pid));
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      let owner = NaN;
      try {
        owner = Number(readFileSync(path.join(dir, 'pid'), 'utf8'));
      } catch {
        // the owner made the directory and hasn't written its pid yet (or died in between: taken over after 10 s)
      }
      const abandoned = Number.isNaN(owner) && Date.now() - mtimeOf(dir) > 10_000;
      if (abandoned || (Number.isInteger(owner) && owner > 0 && !alive(owner))) {
        rmSync(dir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) throw new Error(`port ${port} stayed locked by pid ${owner} for ${waitMs} ms (${dir})`);
      await sleep(200);
    }
  }
  return () => rmSync(dir, { recursive: true, force: true });
}

/** Whether anything answers HTTP at `url` now (any status). */
export async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
}

/**
 * A test input: the headless shell folder `folder` (`chromium_headless_shell-<revision>`) in the browsers folder `at`,
 * with an empty file where Playwright's executable for this platform sits, so a probe of the browser finds it installed.
 */
export function headlessShellAt(at: string, folder: string): void {
  const exe = headlessShellExecutable(path.join(at, folder));
  mkdirSync(path.dirname(exe), { recursive: true });
  writeFileSync(exe, '');
}

// Playwright's headless shell executable under its revision folder (playwright-core 1.64 registry: the
// chromium-headless-shell entry's executablePath per host platform).
export function headlessShellExecutable(folder: string): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  if (process.platform === 'win32') return path.join(folder, 'chrome-headless-shell-win64', 'chrome-headless-shell.exe');
  if (process.platform === 'darwin') return path.join(folder, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell');
  return path.join(folder, `chrome-headless-shell-linux${arch === 'arm64' ? '-arm64' : '64'}`, 'chrome-headless-shell');
}
