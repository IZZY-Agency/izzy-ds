import type { CommanderError } from 'commander';
import { projectRoot } from './project-root.js';
import { escapeControls } from '../lifecycle/plan/diff.js';

export interface CommandIO {
  root: string;
  // finds the project root (project-root.ts) once the command's flags are valid; absent: `root` is the root
  findRoot?: () => Promise<string>;
  out(s: string): void;
  err(s: string): void;
  // Issue #309: as `out` and `err`, and resolves once the text is written, not queued; rejects when it can't be (the reader
  // closed the pipe). Absent (a test's IO that keeps its text in memory): `out` and `err`
  print?(to: 'out' | 'err', s: string): Promise<void>;
  env: NodeJS.ProcessEnv;
  today(): string; // UTC YYYY-MM-DD
  // the time now, a full UTC ISO 8601 string: a plan's createdAt, so two planning runs never share a digest (Plan 3, PR #21
  // review); absent (Plan 2's test IO): the clock
  now?(): string;
}

/** The planning time a command stamps on its plan: `io.now()`, or the clock's full UTC ISO 8601 time. */
export const planningTime = (io: CommandIO): string => io.now?.() ?? new Date().toISOString();

// The writes `written` started that have not ended: one to a pipe that is full and that nobody reads never does.
let unsettled = 0;
/**
 * Writes `s` and resolves once it is out. A caller's time limit holds only for a write that Node queues: a pipe or a socket on
 * POSIX. One that blocks stops the whole process, its timers included (Node's "A note on process I/O"), so these have no limit:
 * - a pipe on Windows (issue #348): its write stops the process until somebody reads;
 * - a terminal on POSIX, and a file.
 * A terminal on Windows is queued by Node's documentation; no test here shows the limit for it.
 * A closed pipe rejects, with the error of the write; the stream's own `error` event, which ends a process that
 * has no listener for it, is then left to this one, so what the command still says elsewhere is printed and its exit code is its own.
 */
export function written(stream: NodeJS.WritableStream, s: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (e: Error) => reject(e);
    stream.on('error', failed);
    unsettled++;
    stream.write(s, (e) => {
      unsettled--;
      if (e != null) return reject(e); // `failed` stays: the event comes after this, and again at each further write
      stream.removeListener('error', failed);
      resolve();
    });
  });
}
/** Ends the command with `code`: by itself once its output is out, and at once when a write is stuck, which would keep it alive. */
export function leave(code: number): void {
  process.exitCode = code;
  if (unsettled > 0) process.exit(code);
}

/** The process's IO; the root is found from the current folder, or is the global `--root` when given. */
export function processIO(rootOption?: string): CommandIO {
  return {
    root: process.cwd(),
    findRoot: () => projectRoot(process.cwd(), rootOption),
    out: (s) => void process.stdout.write(s),
    err: (s) => void process.stderr.write(s),
    print: (to, s) => written(to === 'out' ? process.stdout : process.stderr, s),
    env: process.env,
    today: () => new Date().toISOString().slice(0, 10),
    now: () => new Date().toISOString(),
  };
}

/** One line of command output: control characters escaped (escapeControls), then a line break. */
export const line = (s: string): string => `${escapeControls(s)}\n`;
/** `<n> <word>`, with an `s` unless n is 1. */
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The .exitOverride callback: usage errors exit 2, --help exits 0. */
export function exitCodeTwo(err: CommanderError): never {
  process.exit(err.exitCode === 0 ? 0 : 2);
}
