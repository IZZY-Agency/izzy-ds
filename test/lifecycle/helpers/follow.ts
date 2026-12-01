// Task 3, round 17 (task-3-round17.md, "the invariant behind rows 1 and 2"): every way out izzy-ds prints is one that can
// finish, for the user who reads it. The follow helper, built from the round-16 re-review's follow.mjs: it runs a command,
// takes the way out the output prints, runs that, exactly as printed, through `sh -c`, and so on, until a run prints no
// way out to follow. It fails on a repeated message (a run sent back to the run that sent it there) or after `max` hops (6).
// What it follows, the first in the text:
// - `run <command>`, where the command is `izzy-ds apply --rollback`, with `--adopt` or not, after `sudo …` and/or
//   `env XDG_CONFIG_HOME=…` when printed;
// - `(sudo chown -R …)` and `(chmod u+rwx …)`: run as printed, then the command the message names next (`then run …`), or
//   the same command again (`then run the command again`);
// - `run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <n> owns`: the same command again, with XDG_CONFIG_HOME set
//   to a fresh folder that uid owns (`fresh`);
// - `<path> is …; delete it and re-run` (and `remove the link, then re-run`, `remove it, then re-run`, `move it away, then
//   re-run the command`, `replace it with a folder of your own, then re-run the command`): done as a person would, on that
//   path only (rm, mv aside, or a new folder of the follower's), then the same command again. A live lock's "delete <lock>"
//   is conditional on no run going, and is never followed. Round 18: matched after '. ' too (a listing joins its folders'
//   messages on one line), and never across one, so a fix is done on the folder its own message names;
// - `<path> is a link to <target>; restore it, then run …` (round 18): the link replaced by a copy of the file it points to;
// - `<path> holds git merge-conflict markers …: resolve the conflict in it, then run …` (round 18): the first side (HEAD's)
//   kept, the markers and the other side dropped.
// `finished` only means the last run printed nothing to follow: a caller checks that nothing is pending and that a fresh
// `--rollback` exits 0. A way out it recognises but can't take (the XDG refusal with no `fresh`) ends `unfollowed`.
// `izzy-ds` is the CLI's apply from the sources (cli-child.mjs, on PATH in a bin folder of the test's), or, where `sudo`
// resets PATH, whatever `izzy-ds` the system has (the container's). A printed `sudo` is run only with `sudo: true` (the
// container, as a real sudo); elsewhere the walk ends there (`sudo`). Every value it gets is a test input.
// Round 5 (Windows CI on cfa46b6): a printed command is run in the shell it is printed for (`shell`, by default the one
// izzy-ds prints for here: PowerShell on Windows, shell.ts printShell). The walk's own runner is `sh`, so a PowerShell line
// is read as PowerShell reads it (psWords) and handed to `sh` word for word: the same argv. Run as a sh line, a bare
// `C:\Users\…` lost every `\`.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';
import { tempDir } from '../../helpers/temp.js';
import { printShell, type PrintShell } from '../../../src/lifecycle/shell.js';

export interface Hop {
  cmd: string;
  code: number | null;
  out: string; // stdout then stderr, trimmed
}
export interface Followed {
  hops: Hop[];
  // finished: the last run printed nothing to follow (a listing that ends pending exits 2, so the exit code can't tell: a
  // caller checks that nothing is pending and that a fresh `--rollback` exits 0); loop: a message came back; max: more hops
  // than allowed; sudo: a printed sudo this walk may not run; uid: a way out to run as another uid with no command for it
  // (`as uid <n>`); unfollowed (round 18): a way out it recognises but was given no means to follow (the XDG refusal with no
  // `fresh`). Never counted as finished.
  end: 'finished' | 'loop' | 'max' | 'sudo' | 'uid' | 'unfollowed';
  messages: string[];
}
export interface FollowOptions {
  env: NodeJS.ProcessEnv; // the follower's environment (its XDG_CONFIG_HOME, HOME)
  max?: number;
  sudo?: boolean; // a printed `sudo …` may be run
  sudoHome?: 'reset' | 'kept'; // with sudo: HOME as sudo resets it (the default) or kept (--preserve-env=HOME)
  as?: { uid: number; gid: number }; // the follower's uid (the container's developer), spawned as that uid
  fresh?: (uid: number) => string; // a fresh folder that uid owns, for the XDG_CONFIG_HOME a refusal asks for
  shell?: PrintShell; // the shell the printed ways out are written for (default: printShell())
}

const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli-child.mjs');
const shq = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;
// made on first use in a test (not when the file loads: a file whose tests are all skipped never runs its afterAll, and
// would leave the folder behind), and removed with that test (helpers/temp.ts)
let bin: string | null = null;
/** A folder holding `izzy-ds`: the CLI's apply from the sources (cli-child.mjs). */
export const izzyBin = (): string => {
  if (bin !== null) return bin;
  const dir = tempDir('izzy-ds-bin-');
  const file = path.join(dir, 'izzy-ds');
  writeFileSync(file, `#!/bin/sh\nexec ${shq(process.execPath)} --experimental-transform-types --no-warnings ${shq(child)} "$@"\n`);
  chmodSync(file, 0o755);
  chmodSync(dir, 0o755); // the follower may be another uid than this process (the container's developer, followed by root)
  bin = dir;
  try {
    onTestFinished(() => {
      bin = null;
    });
  } catch {
    // outside a test: kept until the file's last test, like the folder
  }
  return dir;
};

// PR #21 fix round 2d: izzy-ds prints a pinned izzy-ds (cliCommand): `npx izzy-ds@<version>`, or the local install's
// absolute `<root>/<packageDir>/node_modules/.bin/izzy-ds`, shell-quoted when it must be. The walk runs each command as
// printed, with that one word mapped to `izzy-ds` (the sources' CLI on PATH, or the container's): this is the only place
// it maps anything, so a hop's `cmd` is the printed text.
// Codex review A2-1: a way out run as another uid prints `npx --prefix=/ izzy-ds@<version>`; A2-11: a way out printed to a
// shell in another folder than the root adds `--root <abs>`, which the walk keeps (cli-child.mjs serves it).
const EXE = String.raw`(?:npx (?:--prefix=/ )?izzy-ds@[0-9A-Za-z.+-]+|'[^']*/node_modules/\.bin/izzy-ds'|/\S*/node_modules/\.bin/izzy-ds)`;
const CLI = String.raw`${EXE}(?: --root (?:'[^']*'|[^\s;,']+))?`;
const toTestCli = (cmd: string) => cmd.replace(new RegExp(`${EXE}(?= (?:--root |apply))`, 'g'), 'izzy-ds');
// The words of a line printed for PowerShell (shell.ts psWord, printedExe), as PowerShell reads them: a bare word as it
// stands (`\` is an ordinary character there), a single-quoted word with each doubled quote (', and ‘ ’ ‚ ‛, which
// PowerShell takes as quotes too) read as one, and the call operator `&` before a quoted executable dropped. Each word is
// then written for sh: bare when sh reads it the same, else single-quoted.
const PS_QUOTES = "'\u2018\u2019\u201a\u201b";
export function psWords(line: string): string[] {
  const words: string[] = [];
  for (let i = 0; i < line.length; ) {
    if (/\s/.test(line[i]!)) {
      i++;
      continue;
    }
    let w = '';
    while (i < line.length && !/\s/.test(line[i]!)) {
      if (!PS_QUOTES.includes(line[i]!)) {
        w += line[i++];
        continue;
      }
      for (i++; ; i++) {
        if (i >= line.length) throw new Error(`an unterminated quote in the printed line ${line}`);
        if (!PS_QUOTES.includes(line[i]!)) w += line[i];
        else if (PS_QUOTES.includes(line[i + 1] ?? '')) w += line[i++];
        else break;
      }
      i++;
    }
    words.push(w);
  }
  return words[0] === '&' ? words.slice(1) : words;
}
const asSh = (printed: string, shell: PrintShell) => (shell === 'posix' ? printed : psWords(printed).map((w) => (/^[A-Za-z0-9@+._/=:-]+$/.test(w) ? w : shq(w))).join(' '));

function sh(repo: string, printed: string, o: FollowOptions, form: 'sh' | PrintShell = 'sh'): Promise<Hop> {
  const cmd = toTestCli(form === 'sh' ? printed : asSh(printed, form));
  const env = { ...o.env, PATH: `${izzyBin()}:${process.env.PATH ?? '/usr/bin:/bin'}` };
  return new Promise((resolve) => {
    const p = spawn('sh', ['-c', cmd], { cwd: repo, env, ...(o.as ? { uid: o.as.uid, gid: o.as.gid } : {}) });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    p.on('close', (code) => resolve({ cmd, code, out: `${out}${err}`.trim() }));
  });
}

const RUN = new RegExp(String.raw`\brun ((?:sudo [^;]*?|env [^;]*?)?${CLI} apply --rollback(?: --adopt)?)(?=[;,.]|$|\n| as uid)`, 'g');
const AS_UID = new RegExp(String.raw`\brun (?:env -C / )?${CLI} apply --rollback(?: --adopt)? as uid \d+`);
const CHOWN = /\((sudo chown [^)]*)\)/; // PR #21 review: `sudo chown <uid> <folder> && sudo chown -R …` too
const CHMOD = /\((chmod u\+rwx [^)]*)\)/;
const XDG = /\brun izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid (\d+) owns/;
// round 18: not only at a line's start: a listing joins its per-folder messages with '. ' on one line
const HAND = /(?:^|\n|\. )(?:izzy-ds apply: )?(\S+) (?:is|has|was left) (?:(?!\. )[^\n])*?(delete it and re-run|remove the link, then re-run|remove it, then re-run|move it away, then re-run the command|replace it with a folder of your own, then re-run the command)/;
// round 18: a state file that is a link, `restore it`: a person puts the file it points to back in its place; a journal with
// git's conflict markers, `resolve the conflict in it`: a person keeps one side (here, the first, HEAD's)
const RESTORE = /(?:^|\n|\. )(?:izzy-ds apply: )?(\S+) is a link to (\/\S+?); restore it, then run/;
const CONFLICT = /(?:^|\n|\. )(?:izzy-ds apply: )?(\S+) holds git merge-conflict markers[^\n]*?: resolve the conflict in it, then run/;
const restoreFix = (p: string, target: string) => `rm -f -- ${shq(p)} && cp -- ${shq(target)} ${shq(p)}`;
const resolveFix = (p: string) =>
  `awk '/^<<<<<<< /{next} /^=======$/{skip=1;next} /^>>>>>>> /{skip=0;next} !skip' ${shq(p)} > ${shq(`${p}.resolved`)} && mv -- ${shq(`${p}.resolved`)} ${shq(p)}`;
const handFix = (p: string, what: string): string => {
  const q = shq(p);
  if (what.startsWith('move it away')) return `mv -- ${q} ${shq(`${p}.moved-away`)}`;
  if (what.startsWith('replace it')) return `rm -f -- ${q} && mkdir -m 700 -- ${q}`;
  return `if [ -d ${q} ] && [ ! -L ${q} ]; then rm -r -- ${q}; else rm -f -- ${q}; fi`;
};

// The way out the output prints first: its kind, where it is, and what it says.
type Way = { at: number; kind: 'run'; cmd: string } | { at: number; kind: 'fix'; fix: string } | { at: number; kind: 'xdg'; uid: number } | { at: number; kind: 'uid' };
function firstWay(out: string): Way | null {
  const ways: Way[] = [];
  RUN.lastIndex = 0;
  const run = RUN.exec(out);
  if (run !== null) ways.push({ at: run.index, kind: 'run', cmd: run[1]! });
  const asUid = AS_UID.exec(out);
  if (asUid !== null) ways.push({ at: asUid.index, kind: 'uid' });
  for (const re of [CHOWN, CHMOD]) {
    const m = re.exec(out);
    if (m !== null) ways.push({ at: m.index, kind: 'fix', fix: m[1]! });
  }
  const xdg = XDG.exec(out);
  if (xdg !== null) ways.push({ at: xdg.index, kind: 'xdg', uid: Number(xdg[1]) });
  const restore = RESTORE.exec(out);
  if (restore !== null) ways.push({ at: restore.index, kind: 'fix', fix: restoreFix(restore[1]!, restore[2]!) });
  const conflict = CONFLICT.exec(out);
  if (conflict !== null) ways.push({ at: conflict.index, kind: 'fix', fix: resolveFix(conflict[1]!) });
  const hand = HAND.exec(out);
  if (hand !== null) ways.push({ at: hand.index, kind: 'fix', fix: handFix(hand[1]!, hand[2]!) });
  // `as uid` starts where its `run` does: it wins
  ways.sort((a, b) => a.at - b.at || (a.kind === 'uid' ? -1 : b.kind === 'uid' ? 1 : 0));
  return ways[0] ?? null;
}
// The command the message names after a fix: `then run <command>`, or the same command again.
function afterFix(out: string, at: number, last: string): string {
  RUN.lastIndex = at;
  const next = RUN.exec(out);
  if (next !== null && !/then run the command again/.test(out.slice(at, next.index))) return next[1]!;
  return last;
}
const withXdg = (cmd: string, dir: string) =>
  /env XDG_CONFIG_HOME=\S+ /.test(cmd) ? cmd.replace(/env XDG_CONFIG_HOME=\S+ /, `env XDG_CONFIG_HOME=${shq(dir)} `) : cmd.replace(new RegExp(`(${CLI}|izzy-ds) apply`), (w) => `env XDG_CONFIG_HOME=${shq(dir)} ${w}`);
const sudoAs = (cmd: string, o: FollowOptions) => (o.sudoHome === 'kept' ? cmd.replace(/^sudo /, 'sudo --preserve-env=HOME ') : cmd);

/** Follows the ways out from `first`, run in `repo`. */
export async function followWays(repo: string, first: string, o: FollowOptions): Promise<Followed> {
  const max = o.max ?? 6;
  const hops: Hop[] = [];
  const seen = new Set<string>();
  const messages: string[] = [];
  let cmd = first;
  // the first command is the test's own sh line; every later one is a way out izzy-ds printed (withXdg and sudoAs keep it
  // in the shell it was printed for: both are POSIX-only shapes)
  let form: 'sh' | PrintShell = 'sh';
  const printed: PrintShell = o.shell ?? printShell();
  for (let n = 0; n < max; n++) {
    if (/^sudo\b/.test(cmd) && o.sudo !== true) return { hops, end: 'sudo', messages };
    const hop = await sh(repo, sudoAs(cmd, o), o, form);
    hops.push({ ...hop, cmd });
    messages.push(hop.out);
    if (seen.has(hop.out)) return { hops, end: 'loop', messages };
    seen.add(hop.out);
    const way = firstWay(hop.out);
    if (way === null) return { hops, end: 'finished', messages };
    if (way.kind === 'uid') return { hops, end: 'uid', messages };
    if (way.kind === 'run') {
      cmd = way.cmd;
      form = printed;
    } else if (way.kind === 'xdg') {
      if (o.fresh === undefined) return { hops, end: 'unfollowed', messages };
      cmd = withXdg(cmd, o.fresh(way.uid));
    } else {
      if (/^sudo\b/.test(way.fix) && o.sudo !== true) return { hops, end: 'sudo', messages };
      const fix = await sh(repo, way.fix, o);
      hops.push({ cmd: way.fix, code: fix.code, out: fix.out });
      const next = afterFix(hop.out, way.at, cmd);
      if (next !== cmd) form = printed;
      cmd = next;
    }
  }
  return { hops, end: 'max', messages };
}

/**
 * A run stopped in this test process holds its locks with this process's pid, which a child process sees alive. As after a
 * kill, every lock in the per-user folder `stateDir`, and the checkout claim in `<root>/.izzy-ds` (Codex review A1-2), gets
 * an owner whose process is gone (a pid no system hands out), so the next run takes it over, as it would a killed run's.
 */
export function locksOfStoppedRun(stateDir: string, root?: string): void {
  for (const dir of [stateDir, ...(root === undefined ? [] : [path.join(root, '.izzy-ds')])]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      const owner = path.join(dir, name, 'owner.json');
      if (!name.includes('.lock') || !existsSync(owner)) continue;
      const o = JSON.parse(readFileSync(owner, 'utf8')) as Record<string, unknown>;
      writeFileSync(owner, `${JSON.stringify({ ...o, pid: 2_147_483_646 })}\n`);
    }
  }
}

/** The hops as one text, for a failing expectation's message. */
export const transcript = (f: Followed) => f.hops.map((h, i) => `HOP ${i + 1} $ ${h.cmd}\n  exit ${h.code}\n  ${h.out.replace(/\n/g, '\n  ')}`).join('\n') + `\nEND ${f.end}`;
