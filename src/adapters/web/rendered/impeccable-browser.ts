// The browser impeccable's URL scan uses in the rendered stage (Plan 4 Task 12, controller ruling on concern 1): one
// browser for the whole stage, Playwright's own.
//
// impeccable 4.7.0 finds a browser for a URL scan on its own: IMPECCABLE_BROWSER first (README.npm.md line 83, "set
// `IMPECCABLE_BROWSER` to point at one"; the engine's error "Browser was not found at the configured executablePath
// (…) from IMPECCABLE_BROWSER"), then PUPPETEER_EXECUTABLE_PATH and CHROME_PATH, then an installed Chrome, Edge or
// Brave. It never downloads one, and the Playwright CI image has none of those. Probed on 4.7.0: IMPECCABLE_BROWSER
// wins over a missing CHROME_PATH and PUPPETEER_EXECUTABLE_PATH, and Playwright's chrome-headless-shell serves it.
//
// So the stage sets IMPECCABLE_BROWSER to the executable Playwright itself launches for headless chromium, unless the
// user's environment sets IMPECCABLE_BROWSER already, which wins (and then the rest of their environment is left as it
// is). impeccable launches its browser without `--no-sandbox` unless PUPPETEER_DANGEROUS_NO_SANDBOX=true, while
// Playwright launches the same binary with `--no-sandbox` by default (`chromiumSandbox` is false), as it must in the
// root container the web CI job runs in: so when the stage supplies Playwright's binary it also sets
// PUPPETEER_DANGEROUS_NO_SANDBOX=true, launching it as Playwright itself does. Playwright's public API for that executable is
// `chromium.launchServer()` (headless by default) and its `process().spawnfile`: `chromium.executablePath()` names the
// full chromium build, which a headless launch doesn't use (1.64.1 launches chrome-headless-shell 1248). It is asked
// in a child process with cwd = the package directory, through the project's own @playwright/test, the copy the
// runner uses; so no browser starts in izzy-ds's own process, and the child gets the environment it is given.
import { spawn } from 'node:child_process';
import { terminateGroup, track } from '../../../core/process-guard.js';
import { resolveFromProject } from '../tools.js';
import { playwrightInstallCommand } from './browser.js';

const ASK_TIMEOUT_MS = 60_000;
const LAUNCH_TIMEOUT_MS = 30_000; // Playwright's own launch timeout is 180 s
const GRACE_MS = 3000; // SIGTERM lets Playwright's handler close the browser it leads; SIGKILL after this
// The child: argv[1] is @playwright/test's entry. It prints one JSON line, { path } or { error }. `chromium` is a named
// export of @playwright/test's entry (its default export carries it only because the package copies its exports onto it).
const ASK = `
import { pathToFileURL } from 'node:url';
let server;
try {
  const m = await import(pathToFileURL(process.argv[1]).href);
  const chromium = m.chromium ?? m.default?.chromium;
  server = await chromium.launchServer({ timeout: ${LAUNCH_TIMEOUT_MS} });
  process.stdout.write(JSON.stringify({ path: server.process().spawnfile }));
} catch (err) {
  process.stdout.write(JSON.stringify({ error: String((err && err.message) || err) }));
} finally {
  await server?.close();
}
`;

const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? s;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// argv array, no shell, its own process group, ended on timeout (SIGTERM, then SIGKILL) and when izzy-ds is stopped
// (src/core/process-guard.ts); resolves once the child is gone.
function ask(entry: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ path: string } | { error: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', ASK, entry], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    track(child, GRACE_MS);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-4000);
    });
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateGroup(child, GRACE_MS);
    }, timeoutMs);
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
    child.once('close', () => {
      clearTimeout(timer);
      if (timedOut) return resolve({ error: `Playwright didn't start its headless chromium within ${timeoutMs / 1000} s` });
      try {
        const got = JSON.parse(stdout) as { path?: unknown; error?: unknown };
        if (typeof got.path === 'string' && got.path !== '') return resolve({ path: got.path });
        if (typeof got.error === 'string') return resolve({ error: got.error });
      } catch {
        // no JSON: the child failed before it could answer
      }
      resolve({ error: firstLine(stderr) || 'no answer' });
    });
  });
}

/**
 * The environment impeccable's URL scan runs with: `{ IMPECCABLE_BROWSER }`, the user's own when `env` sets it (nothing
 * else is added then), else `{ IMPECCABLE_BROWSER, PUPPETEER_DANGEROUS_NO_SANDBOX: 'true' }` with the executable
 * Playwright launches for headless chromium from the project's @playwright/test under `dir` (the package directory),
 * which Playwright launches without the sandbox. `{ error }` when there is none: Playwright's headless chromium isn't installed (the error names
 * the install command of the project's own Playwright and the folder to run it from), @playwright/test can't be loaded, or the browser doesn't start.
 */
export async function impeccableBrowserEnv(
  dir: string, env: NodeJS.ProcessEnv = process.env, opts: { timeoutMs?: number; root?: string } = {},
): Promise<{ env: Record<string, string> } | { error: string }> {
  const own = env.IMPECCABLE_BROWSER;
  if (own !== undefined && own !== '') return { env: { IMPECCABLE_BROWSER: own } };
  let entry: string;
  try {
    entry = resolveFromProject(dir, '@playwright/test', opts.root);
  } catch (err) {
    return { error: `impeccable's URL scan uses Playwright's headless chromium, and ${errorText(err)}` };
  }
  const got = await ask(entry, dir, env, opts.timeoutMs ?? ASK_TIMEOUT_MS);
  if ('path' in got) return { env: { IMPECCABLE_BROWSER: got.path, PUPPETEER_DANGEROUS_NO_SANDBOX: 'true' } };
  if (/Executable doesn't exist/i.test(got.error)) {
    // the project's own, pinned Playwright, never a bare npx, run from the folder its browsers path is resolved from (browser.ts)
    const install = await playwrightInstallCommand(dir, env, undefined, opts.root);
    return {
      error: `impeccable's URL scan uses Playwright's headless chromium, and Playwright's headless chromium isn't installed ` +
        `(${firstLine(got.error)}); run ${install === null ? "playwright install chromium with the project's own Playwright" : `${install.command} from ${install.from}`}, ` +
        `or set IMPECCABLE_BROWSER to a Chromium-based browser`,
    };
  }
  return { error: `impeccable's URL scan uses Playwright's headless chromium, and Playwright couldn't start it: ${firstLine(got.error)}` };
}
