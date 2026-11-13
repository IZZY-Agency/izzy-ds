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
// user's environment sets IMPECCABLE_BROWSER already, which wins. Playwright's public API for that executable is
// `chromium.launchServer()` (headless by default) and its `process().spawnfile`: `chromium.executablePath()` names the
// full chromium build, which a headless launch doesn't use (1.64.1 launches chrome-headless-shell 1248). It is asked
// in a child process with cwd = the package directory, through the project's own @playwright/test, the copy the
// runner uses; so no browser starts in izzy-ds's own process, and the child gets the environment it is given.
import { spawn } from 'node:child_process';
import { resolveFromProject } from '../tools.js';

const ASK_TIMEOUT_MS = 60_000;
// The child: argv[1] is @playwright/test's entry. It prints one JSON line, { path } or { error }.
const ASK = `
import { pathToFileURL } from 'node:url';
let server;
try {
  const m = await import(pathToFileURL(process.argv[1]).href);
  const { chromium } = m.default ?? m;
  server = await chromium.launchServer();
  process.stdout.write(JSON.stringify({ path: server.process().spawnfile }));
} catch (err) {
  process.stdout.write(JSON.stringify({ error: String((err && err.message) || err) }));
} finally {
  await server?.close();
}
`;

const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? s;
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

// argv array, no shell, its own process group, killed on timeout; resolves once the child is gone.
function ask(entry: string, cwd: string, env: NodeJS.ProcessEnv): Promise<{ path: string } | { error: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', ASK, entry], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      stdout += d;
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      stderr = (stderr + d).slice(-4000);
    });
    const kill = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // gone already
      }
    };
    // the moment the leader exits, its group id is still this group's while a member is left: sweep it then
    child.once('exit', () => {
      try {
        process.kill(-child.pid!, 0);
      } catch {
        return;
      }
      kill();
    });
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, ASK_TIMEOUT_MS);
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve({ error: err.message });
    });
    child.once('close', () => {
      clearTimeout(timer);
      if (timedOut) return resolve({ error: `Playwright didn't start its headless chromium within ${ASK_TIMEOUT_MS / 1000} s` });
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
 * The environment impeccable's URL scan runs with: `{ IMPECCABLE_BROWSER }`, the user's own when `env` sets it, else
 * the executable Playwright launches for headless chromium from the project's @playwright/test under `dir` (the
 * package directory). `{ error }` when there is none: Playwright's headless chromium isn't installed (the error names
 * `npx playwright install chromium`), @playwright/test can't be loaded, or the browser doesn't start.
 */
export async function impeccableBrowserEnv(dir: string, env: NodeJS.ProcessEnv = process.env): Promise<{ env: Record<string, string> } | { error: string }> {
  const own = env.IMPECCABLE_BROWSER;
  if (own !== undefined && own !== '') return { env: { IMPECCABLE_BROWSER: own } };
  let entry: string;
  try {
    entry = resolveFromProject(dir, '@playwright/test');
  } catch (err) {
    return { error: `impeccable's URL scan uses Playwright's headless chromium, and ${errorText(err)}` };
  }
  const got = await ask(entry, dir, env);
  if ('path' in got) return { env: { IMPECCABLE_BROWSER: got.path } };
  if (/Executable doesn't exist/i.test(got.error)) {
    return {
      error: `impeccable's URL scan uses Playwright's headless chromium, and Playwright's headless chromium isn't installed ` +
        `(${firstLine(got.error)}); run npx playwright install chromium, or set IMPECCABLE_BROWSER to a Chromium-based browser`,
    };
  }
  return { error: `impeccable's URL scan uses Playwright's headless chromium, and Playwright couldn't start it: ${firstLine(got.error)}` };
}
