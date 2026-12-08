import { spawn, type ChildProcess } from 'node:child_process';
import { withHint } from '../../../check/hints.js';
import { track } from '../../../core/process-guard.js';

export interface Running {
  url: string;
  pid: number | null;
  stop(): Promise<void>;
}

export class ServerError extends Error {
  readonly command: string[];
  constructor(command: string[], message: string) {
    super(message);
    this.name = 'ServerError';
    this.command = command;
  }
}

/**
 * The address every server the rendered stage starts or is told to reach listens on: an address, never `localhost`.
 * A server told `localhost` (astro preview's default) binds getaddrinfo's first answer, `::1` where IPv6 is on, while
 * Node's HTTP client resolves `localhost` with AI_ADDRCONFIG, which drops `::1` on a host with no global IPv6 address
 * (a Docker container, CI's included): there the two never meet.
 */
export const LOOPBACK = '127.0.0.1';

const POLL_MS = 250;
const KILL_AFTER_MS = 5000;
const STDERR_KEEP = 4000;

const tail = (s: string, n: number) => s.split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** True when anything answers an HTTP request at `url` (any status). */
async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000), redirect: 'manual' });
    return true;
  } catch {
    return false;
  }
}

// The loopback addresses other than the URL's own host that answer on its port: a server that listens on another
// loopback address than the client reaches (the localhost split, LOOPBACK) never answers, and the detail says where it did.
async function answersElsewhere(url: string): Promise<string[]> {
  const u = new URL(url);
  const found: string[] = [];
  for (const host of [LOOPBACK, '[::1]', 'localhost']) {
    if (host === u.hostname) continue; // URL keeps the brackets of an IPv6 hostname
    const other = `${u.protocol}//${host}:${u.port}`;
    if (await answers(`${other}${u.pathname}`)) found.push(other);
  }
  return found;
}

interface Child {
  child: ChildProcess;
  stderr: () => string;
  exited: Promise<number | null>; // the exit code (null: killed by a signal), resolved once the process is gone
}

// argv array, no shell, its own process group (so a kill reaches whatever the command started), stdout ignored.
function launch(cmd: string[], cwd: string, env: Record<string, string>): Child {
  const child = spawn(cmd[0]!, cmd.slice(1), { cwd, env: { ...process.env, ...env }, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr!.setEncoding('utf8').on('data', (d: string) => {
    err = (err + d).slice(-STDERR_KEEP);
  });
  // The moment the leader exits, what it left in its group is swept (while the group still has a member, its id is still
  // ours), and while it runs, izzy-ds being stopped ends it first (src/core/process-guard.ts).
  track(child, KILL_AFTER_MS);
  const exited = new Promise<number | null>((resolve) => {
    child.once('error', (e) => {
      err += `\n${e.message}`;
      resolve(1);
    });
    child.once('close', (code) => resolve(code));
  });
  return { child, stderr: () => err, exited };
}

const group = (child: ChildProcess, signal: NodeJS.Signals): void => {
  try {
    process.kill(-child.pid!, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // already gone
    }
  }
};

// SIGTERM to the process group, SIGKILL after 5 s; resolves once the child has exited.
async function terminate(c: Child): Promise<void> {
  if (c.child.exitCode !== null || c.child.signalCode !== null) return; // the leader is gone, and was swept on exit
  group(c.child, 'SIGTERM');
  const timer = setTimeout(() => group(c.child, 'SIGKILL'), KILL_AFTER_MS);
  try {
    await c.exited;
  } finally {
    clearTimeout(timer);
  }
}

const exitMessage = (cmd: string[], code: number | null, stderr: string): string => {
  const lines = tail(stderr, 20);
  return `${cmd.join(' ')} exited with code ${code ?? 'null (signal)'}${lines === '' ? '' : `:\n${lines}`}`;
};

/**
 * Runs a build command to its end. A non-zero exit, or no exit within `timeoutMs`, is a ServerError (a timed-out
 * build's process group is killed first).
 */
export async function runBuild(cmd: string[], cwd: string, env: Record<string, string>, timeoutMs: number): Promise<void> {
  const c = launch(cmd, cwd, env);
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  const result = await Promise.race([c.exited, timedOut]);
  clearTimeout(timer);
  if (result === 'timeout') {
    if (c.child.exitCode === null && c.child.signalCode === null) group(c.child, 'SIGKILL');
    await c.exited;
    throw new ServerError(cmd, `${cmd.join(' ')} did not finish within ${timeoutMs} ms`);
  }
  if (result !== 0) throw new ServerError(cmd, exitMessage(cmd, result, c.stderr()));
}

/**
 * Starts a server command and waits until `url` answers with any HTTP status. If something already answers there, it
 * throws before spawning: a poll must never succeed against a server this call didn't start. The child exiting before
 * the first answer, or no answer within `timeoutMs`, is a ServerError and the child's process group is gone.
 */
export async function startServer(cmd: string[], cwd: string, url: string, timeoutMs: number, env: Record<string, string>): Promise<Running> {
  // a URL that can't be polled is refused before anything is spawned (PR #47 review W03)
  if (!URL.canParse(url)) throw new ServerError(cmd, `${url} is not a URL a server can answer at`);
  if (await answers(url)) throw new ServerError(cmd, `${url} already in use`);
  const c = launch(cmd, cwd, env);
  let exitedFirst = false;
  void c.exited.then(() => {
    exitedFirst = true;
  });
  const deadline = Date.now() + timeoutMs;
  try {
    for (;;) {
      if (exitedFirst) {
        const code = await c.exited;
        throw new ServerError(cmd, exitMessage(cmd, code, c.stderr()));
      }
      if (await answers(url)) {
        if (exitedFirst) continue; // answered by something else while the child died: report the exit
        break;
      }
      if (Date.now() >= deadline) {
        const elsewhere = await answersElsewhere(url);
        // the hint joins the message through withHint, the one joiner (test/check/hints.test.ts)
        const hint = elsewhere.length === 0 ? '' : `it answers at ${elsewhere.join(' and ')}: ` +
          `make the server listen on ${LOOPBACK} (astro preview: --host ${LOOPBACK}) and set baseUrl to http://${LOOPBACK}:<port>, ` +
          `since localhost can resolve to ::1 for the server and to ${LOOPBACK} only for the client`;
        const unanswered = withHint(`${cmd.join(' ')} did not answer at ${url} within ${timeoutMs} ms`, hint);
        throw new ServerError(cmd, `${unanswered}${c.stderr().trim() === '' ? '' : `:\n${tail(c.stderr(), 20)}`}`);
      }
      await Promise.race([sleep(POLL_MS), c.exited]);
    }
  } catch (err) {
    // every failed startup ends the child, whatever threw (its exit, the timeout, or its diagnostics)
    await terminate(c);
    throw err;
  }
  return { url, pid: c.child.pid ?? null, stop: () => terminate(c) };
}
