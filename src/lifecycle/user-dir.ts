// The per-user izzy-ds directory, outside every repo (spec §9.6). Task 17's trust file, Task 3's per-user record of
// pending apply transactions and Task 2's plan record sit side by side in it, so repo content alone can never vouch for
// any of them. This file is on test/repo/hygiene.test.ts's WRITE_ALLOWLIST: mkdir -p of the state folder's parent,
// mkdir and chmod 0700 of the state folder, mkdir / rmdir of its lock folders, rename of a lock folder (into place with
// its owner inside, and away to release it) and of a record file from its lock folder into place, unlink of a symlink
// planted at a lock's temp name (never followed), and chmod 0600 of a record file it has just written there.
import { createHash, randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lstat, mkdir, readdir, realpath, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readTextSafe, removeFileSafe, writeFileSafe } from '../core/safe-fs.js';
import { PlanError } from './plan/types.js';

/**
 * `$XDG_CONFIG_HOME/izzy-ds` when that is set to an absolute path (on every OS); otherwise `%APPDATA%\izzy-ds` on
 * Windows and `$HOME/.config/izzy-ds` elsewhere. Throws when none of them is usable.
 */
export function userStateDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const xdg = env.XDG_CONFIG_HOME;
  if (xdg && p.isAbsolute(xdg)) return p.join(xdg, 'izzy-ds');
  if (platform === 'win32') {
    const appData = env.APPDATA;
    if (appData && p.isAbsolute(appData)) return p.join(appData, 'izzy-ds');
    throw new Error('cannot locate the per-user izzy-ds directory: set APPDATA or XDG_CONFIG_HOME');
  }
  const home = env.HOME;
  if (home && p.isAbsolute(home)) return p.join(home, '.config', 'izzy-ds');
  throw new Error('cannot locate the per-user izzy-ds directory: set XDG_CONFIG_HOME or HOME');
}

/** A path (or word) as one POSIX shell word, for a command a message names: as it is when it needs no quoting, else single-quoted. */
export const shellWord = (p: string) => (/^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
// The way out when a run under sudo left the per-user folder, or a record in it, owned by root (Task 3, round 10): the exact
// chown that gives it back to the user running izzy-ds (`uid`), then the same command again.
const makeYours = (uid: number, p: string, folder: boolean) =>
  `make it yours (sudo chown ${folder ? '-R ' : ''}${uid} ${shellWord(p)}), then run the command again`;

/**
 * True when izzy-ds runs as root (Task 3, round 11, row 4; round 12, row 4: uid 0 only, whatever SUDO_UID says): a path
 * another user owns is then that user's, and the way out is to run izzy-ds as them, never to chown their files to root.
 */
export const runsAsRoot = (uid: number): boolean => uid === 0;
// The way out for each (round 11, row 4 follow-up): under sudo (SUDO_UID set), drop sudo; root without it (a container or
// a CI job over a checkout the host's user owns), run as that uid with a HOME it can write (round 12, row 7), so what
// izzy-ds writes stays theirs.
const runAsOwner = (p: string, owner: number, env: NodeJS.ProcessEnv) =>
  env.SUDO_UID !== undefined
    ? `izzy-ds is running as root (under sudo?) but ${p} belongs to uid ${owner}; run izzy-ds as that user, without sudo`
    : `izzy-ds is running as root but ${p} belongs to uid ${owner}; run izzy-ds as uid ${owner} with HOME set (in a container: docker run --user ${owner}, ` +
      `or the job's user setting), so the files it writes stay that user's`;

/**
 * Round 12, row 1(a): root never starts work in a repo another uid owns. As root (`uid` 0), a repo whose top folder
 * (`realRoot`) or `.izzy-ds` belongs to another uid is refused with row 4's way out, before anything is written. Reads only.
 * The one exception is a transaction root began itself, which only root finishes (apply.ts, assertMayRun).
 */
export async function assertRootMayStart(realRoot: string, env: NodeJS.ProcessEnv = process.env, uid: number | undefined = process.getuid?.()): Promise<void> {
  if (uid === undefined || !runsAsRoot(uid) || process.platform === 'win32') return;
  for (const p of [realRoot, path.join(realRoot, '.izzy-ds')]) {
    const st = await lstat(p).catch(() => null);
    if (st !== null && st.uid !== 0) throw new PlanError('user-dir', runAsOwner(p, st.uid, env));
  }
}

/** A path and the uid that owns it; `entry`: the one another user owns, when `path` is a folder that holds it. */
export interface Owned {
  path: string;
  uid: number;
  entry?: string;
}

/**
 * The refusal for paths izzy-ds would write to or remove that another user owns (Task 3, round 11, rows 2 and 4): each
 * entry another user owns, then one command that gives them all back to the user running izzy-ds (`uid`),
 * `sudo chown -R <uid> <path> …` with each folder that holds them as a shell word, then the same command again. As root
 * (uid 0 only, round 12, row 4) it names the first path another user owns and that owner instead: under sudo (SUDO_UID
 * set), `run izzy-ds as that user, without sudo`; without it, `run izzy-ds as uid <n> with HOME set` (in a container, its
 * user setting).
 */
export function ownershipRefusal(found: readonly Owned[], uid: number, env: NodeJS.ProcessEnv = process.env): PlanError {
  const first = found[0]!;
  if (runsAsRoot(uid)) return new PlanError('user-dir', runAsOwner(first.entry ?? first.path, first.uid, env));
  const one = found.length === 1;
  const uids = [...new Set(found.map((o) => o.uid))].sort((a, b) => a - b);
  return new PlanError(
    'user-dir',
    `${found.map((o) => o.entry ?? o.path).join(', ')} ${one ? 'is' : 'are'} owned by another user (uid${uids.length === 1 ? '' : 's'} ${uids.join(', ')}), as a run under ` +
      `sudo leaves ${one ? 'it' : 'them'}; izzy-ds changes only what you own: make ${one ? 'it' : 'them'} yours ` +
      `(sudo chown -R ${uid} ${found.map((o) => shellWord(o.path)).join(' ')}), then run the command again`,
  );
}

/**
 * The first entry at or under `abs` that a uid other than `uid` owns, looked at with lstat and never through a symlink
 * (`deep`: every entry under a folder too, in name order), or null; null too when `abs` is absent or can't be listed.
 * Reads only.
 */
export async function foreignOwned(abs: string, uid: number, deep: boolean): Promise<Owned | null> {
  const st = await lstat(abs).catch(() => null);
  if (st === null) return null;
  if (st.uid !== uid) return { path: abs, uid: st.uid };
  if (!deep || !st.isDirectory()) return null;
  for (const name of (await readdir(abs).catch(() => [] as string[])).sort()) {
    const found = await foreignOwned(path.join(abs, name), uid, true);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Task 3, rounds 13 and 14, row 1(c): no run creates, or writes into, a per-user folder that another uid can reach: one
 * inside a HOME (or an XDG_CONFIG_HOME) another uid owns, however it is spelled. Root's run with sudo keeping HOME would
 * otherwise leave a root-owned `izzy-ds` in the developer's HOME, and a folder another uid owns is one that uid can swap.
 * Round 14: the folder that will hold `izzy-ds` (`$XDG_CONFIG_HOME`, else `$HOME/.config`) is checked as it resolves. Its
 * nearest ancestor that exists is resolved with realpath, and must be `uid`'s own, unless it is sticky and world-writable
 * (`/tmp`), where what the run makes is its own. Every folder above that must be `uid`'s own, root's, or sticky and
 * world-writable: no other uid can swap anything below it. A component below the nearest ancestor that is there without
 * resolving (a dangling link) must be `uid`'s own. Otherwise PlanError('user-dir') naming the resolved folder, before
 * anything is made: `<folder> belongs to uid <n>; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid <uid> owns`.
 * Every writer of the per-user folder goes through it (ensureUserStateDir), and so do the readers that vouch for a record
 * (userStateDirIfAny) and the run gates (apply.ts). Reads only (realpath, stat, lstat). Skipped on Windows.
 */
export async function assertStateHomeYours(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<void> {
  if (platform === 'win32' || uid === undefined) return;
  let dir: string;
  try {
    dir = userStateDir(env, platform);
  } catch {
    return; // ensureUserStateDir names what is missing
  }
  const refuse = (p: string, owner: number) =>
    new PlanError('user-dir', `${p} belongs to uid ${owner}; run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder uid ${uid} owns`);
  let at = path.posix.dirname(dir);
  let real: string | null;
  for (;;) {
    real = await realpath(at).catch(() => null);
    if (real !== null) break;
    const here = await lstat(at).catch(() => null);
    if (here !== null && here.uid !== uid) throw refuse(at, here.uid);
    const up = path.posix.dirname(at);
    if (up === at) return;
    at = up;
  }
  for (let p = real, nearest = true; ; nearest = false) {
    const st = await stat(p);
    const sticky = (st.mode & 0o1002) === 0o1002;
    if (st.uid !== uid && !sticky && (nearest || st.uid !== 0)) throw refuse(p, st.uid);
    const up = path.posix.dirname(p);
    if (up === p) return;
    p = up;
  }
}

// The checks of a per-user folder that is there (`st`, lstat): never a link, a folder, the user's own.
function checkStateDir(dir: string, st: Stats, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, uid: number | undefined): void {
  // a symlinked state folder is refused, never chmod-ed: its target may be anyone's (round 9, M-8)
  if (st.isSymbolicLink()) throw new PlanError('user-dir', `${dir} is a symbolic link; replace it with a folder of your own, then re-run the command`);
  if (platform === 'win32') return; // no POSIX modes or owners on Windows; the per-user %APPDATA% ACL applies
  if (!st.isDirectory()) throw new PlanError('user-dir', `${dir} is not a folder; move it away, then re-run the command`);
  if (uid !== undefined && st.uid !== uid) {
    // under sudo, the folder is its owner's: never chowned to root (round 11, row 4)
    if (runsAsRoot(uid)) throw new PlanError('user-dir', runAsOwner(dir, st.uid, env));
    throw new PlanError(
      'user-dir',
      `${dir} is owned by another user (uid ${st.uid}), as a run under sudo leaves it; izzy-ds keeps its per-user records only in a folder you own: ${makeYours(uid, dir, true)}`,
    );
  }
}

/**
 * Task 3, round 14, row 2: the per-user folder for a run that only reads a record (the consent check), with every check
 * ensureUserStateDir makes, but nothing made or changed: null when it isn't there, which means no record.
 */
export async function userStateDirIfAny(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<string | null> {
  const dir = userStateDir(env, platform);
  await assertStateHomeYours(env, platform, uid);
  const st = await lstat(dir).catch((e: unknown) => {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return null;
    throw e;
  });
  if (st === null) return null;
  checkStateDir(dir, st, env, platform, uid);
  return dir;
}

/**
 * The per-user folder, ready for a record: created with mode 0700 when it is missing (its parents with the default
 * mode), tightened to 0700 when the user owns it with a wider mode, and refused with PlanError('user-dir') when another
 * user owns it, since that user could plant records. Every writer of the folder's records uses it: Task 2's plan
 * record, Task 3's pending record and Task 17's trust file. `uid` is the current user's (process.getuid), for tests.
 * On Windows the modes and owners are skipped: POSIX modes don't apply there, and the per-user %APPDATA% ACL does.
 */
export async function ensureUserStateDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<string> {
  const dir = userStateDir(env, platform);
  const parent = (platform === 'win32' ? path.win32 : path.posix).dirname(dir);
  await assertStateHomeYours(env, platform, uid); // rounds 13 and 14, row 1(c): before anything is made
  // round 12, row 7: a folder izzy-ds can't make (a uid with no passwd entry gets HOME=/) names its way out
  const cannotCreate = (e: unknown) =>
    new PlanError(
      'user-dir',
      `izzy-ds can't create its per-user folder ${dir} (${e instanceof Error ? e.message : String(e)}); set HOME or XDG_CONFIG_HOME to a folder ${uid === undefined ? 'you' : `uid ${uid}`} can write`,
    );
  try {
    await mkdir(parent, { recursive: true });
  } catch (e) {
    throw cannotCreate(e);
  }
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw cannotCreate(e);
  }
  checkStateDir(dir, await lstat(dir), env, platform, uid);
  if (platform === 'win32') return dir;
  const st = await stat(dir);
  if ((st.mode & 0o777) !== 0o700) await chmod(dir, 0o700);
  return dir;
}

/**
 * Writes the record file `name` (a plain file name) into the per-user folder (ensureUserStateDir(env)) through
 * writeFileSafe, then makes it 0600. writeFileSafe creates a file with the umask's mode, 0664 under umask 002, which
 * checkUserStateFile refuses as writable by the group, and keeps an existing file's mode. The chmod (this file's
 * WRITE_ALLOWLIST waiver) touches only the file this call has just written, inside the state folder, and only once
 * lstat finds a regular file there. On Windows the mode is skipped: POSIX modes don't apply, and the %APPDATA% ACL does.
 * Every record writer uses it: Task 2's plan record, Task 3's pending record.
 */
export async function writeUserStateFile(
  name: string,
  text: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  stage?: string,
): Promise<void> {
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) throw new Error(`${JSON.stringify(name)} is not a record file name`);
  const dir = await ensureUserStateDir(env, platform);
  if (stage === undefined) return writeRecordIn(dir, name, text, platform);
  // round 3, row 9: only the record's own lock folder, a direct child of the state folder, is a stage
  const base = path.basename(stage);
  if (path.dirname(stage) !== dir || !(base === `${name}.lock` || base.startsWith(`${name}.lock.tmp-`))) {
    throw new PlanError('user-dir', `${stage} isn't the lock folder of ${name} in ${dir}; izzy-ds stages a record only there`);
  }
  // `stage`: the lock folder this run holds for the record (withUserStateLock). The record is written there and renamed
  // into place, so a run killed mid-write leaves its temp file in the lock folder, which the next taker removes
  // (Task 3, round 2, M-1/M-5), never in the state folder.
  await writeRecordIn(stage, name, text, platform);
  await rename(path.join(stage, name), path.join(dir, name));
}

// writeFileSafe into `dir` (the state folder, or a lock folder inside it), then 0600 once lstat finds a regular file.
async function writeRecordIn(dir: string, name: string, text: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  await writeFileSafe(dir, name, text);
  if (platform === 'win32') return;
  const file = path.join(dir, name);
  if (!(await lstat(file)).isFile()) throw new PlanError('user-dir', `${file} is not a regular file; delete it and re-run`);
  await chmod(file, 0o600);
}

/**
 * The per-user record of pending apply transactions, beside Task 17's `trust.json`. Task 3 keys it by the repo's
 * real path; a journal `pending` without a matching record here is reported, never rolled back.
 */
export function pendingRecordPath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const dir = userStateDir(env, platform);
  return (platform ?? process.platform) === 'win32' ? path.win32.join(dir, 'pending.json') : path.posix.join(dir, 'pending.json');
}

/**
 * The per-user record of the plans izzy-ds made for the repo at `realRoot` on this machine (Task 2, rounds 8 and 9):
 * `<userStateDir>/plans-<sha256 hex of realRoot>.json`, one file per repo so planning runs in different repos never
 * share a record. It holds the digests of the plans this user's planning runs wrote; `applyPlan` applies only those.
 */
export function planRecordPath(realRoot: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const dir = userStateDir(env, platform);
  const name = `plans-${createHash('sha256').update(realRoot).digest('hex')}.json`;
  return (platform ?? process.platform) === 'win32' ? path.win32.join(dir, name) : path.posix.join(dir, name);
}

/**
 * Checks a record file in the per-user folder before it is trusted (round 9, M-1): 'absent' when there is none;
 * otherwise it must be a regular file (not a symbolic link or a folder) and, off Windows, owned by the user (`uid`) and
 * writable by nobody else (`mode & 0o022 === 0`). Anything else vouches for nothing: PlanError('user-dir', '<path> is
 * <reason>; delete it and re-run'), or, for one another user owns (a run under sudo), the chown that makes it the user's
 * (Task 3, round 10), or, when izzy-ds itself runs as root or under sudo (`env`'s SUDO_UID), the way to run it as the
 * owner instead (round 11, row 4). On Windows the owner and mode checks are skipped (POSIX modes don't apply there).
 */
export async function checkUserStateFile(
  file: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<'absent' | 'ok'> {
  let st: Awaited<ReturnType<typeof lstat>>;
  try {
    st = await lstat(file);
  } catch (e) {
    if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return 'absent';
    throw e;
  }
  const refuse = (reason: string) => new PlanError('user-dir', `${file} is ${reason}; delete it and re-run`);
  if (st.isSymbolicLink()) throw refuse('a symbolic link');
  if (!st.isFile()) throw refuse('not a regular file');
  if (platform !== 'win32') {
    if (uid !== undefined && st.uid !== uid) {
      if (runsAsRoot(uid)) throw new PlanError('user-dir', runAsOwner(file, st.uid, env));
      throw new PlanError('user-dir', `${file} is owned by another user (uid ${st.uid}), as a run under sudo leaves it; ${makeYours(uid, file, false)}`);
    }
    if ((st.mode & 0o022) !== 0) throw refuse('writable by group or others');
  }
  return 'ok';
}

/**
 * Runs `fn` holding the lock `<dir>/<name>.lock` of the record `name` (round 9, M-4): concurrent planning runs take
 * turns, and `fn` re-reads the record and writes it with writeUserStateFile(…, lockDir). The lock is the same primitive
 * as the apply lock (holdLock, Task 3 round 2, M-5): made with its owner in one rename, stale only when its process is
 * gone, never by age. A live holder is waited for up to 10 s, then PlanError('locked') names the way out.
 */
export async function withUserStateLock<T>(dir: string, name: string, fn: (lockDir: string) => Promise<T>): Promise<T> {
  return holdLock(dir, path.join(dir, `${name}.lock`), {
    waitMs: RECORD_LOCK_WAIT_MS,
    what: 'run',
    held: (owner, lock) =>
      new PlanError('locked', `another izzy-ds run is writing ${name} (${ownerText(owner)}); wait for it to finish, or, if no izzy-ds run is going, delete ${lock} and re-run`),
  }, fn);
}

// How long a record writer waits for another run's lock on the same record (writes take milliseconds).
const RECORD_LOCK_WAIT_MS = 10_000;

// ---- the per-repo apply lock (Task 3 review I-4) --------------------------------------------------------------------

const hashOf = (realRoot: string) => createHash('sha256').update(realRoot).digest('hex');

/** The apply lock folder for the repo at `realRoot`: `<userStateDir>/apply-<sha256 hex of realRoot>.lock`. */
export function applyLockPath(realRoot: string, env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const dir = userStateDir(env, platform);
  const name = `apply-${hashOf(realRoot)}.lock`;
  return (platform ?? process.platform) === 'win32' ? path.win32.join(dir, name) : path.posix.join(dir, name);
}

interface LockOwner {
  pid: number;
  startedAt: string;
  host: string;
}
const OWNER_FILE = 'owner.json';

// The owner record in the lock folder `dir`, or null when there is none or it doesn't read as one. `dir` and its
// owner.json are looked at with lstat first: neither is ever read through a symlink.
async function lockOwner(dir: string): Promise<LockOwner | null> {
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return null;
  if (!(await lstat(path.join(dir, OWNER_FILE)).catch(() => null))?.isFile()) return null;
  try {
    const o = JSON.parse(await readTextSafe(dir, OWNER_FILE)) as Partial<LockOwner> | null;
    if (typeof o?.pid === 'number' && Number.isInteger(o.pid) && o.pid > 0 && typeof o.startedAt === 'string' && typeof o.host === 'string') {
      return { pid: o.pid, startedAt: o.startedAt, host: o.host };
    }
  } catch {
    // not JSON
  }
  return null;
}

// Stale only when its process is gone: a lock is never too old, so a long `npm install` keeps it. A process on another
// host (a shared home folder) can't be checked, so it counts as alive; EPERM means it exists.
function ownerGone(owner: LockOwner): boolean {
  if (owner.host !== hostname()) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

const ownerText = (owner: LockOwner) => `pid ${owner.pid}${owner.host === hostname() ? '' : ` on ${owner.host}`}, started ${owner.startedAt}`;

// A held apply lock (Task 3, round 2, M-3): a reused pid or a renamed host can make a dead lock look alive, so the
// message names the lock to delete.
const applyHeld = (owner: LockOwner, lock: string) =>
  new PlanError('locked', `another izzy-ds apply is running in this repo (${ownerText(owner)}); wait for it to finish, or, if no izzy-ds apply is running, delete ${lock} and re-run`);

// A lock entry must be a real folder (or absent): a symlink or a file there is refused, never followed (round 2, M-2).
async function refuseOddLock(lock: string): Promise<void> {
  const st = await lstat(lock).catch(() => null);
  if (st === null || st.isDirectory()) return;
  throw new PlanError('user-dir', `${lock} is ${st.isSymbolicLink() ? 'a symbolic link' : 'not a folder'}; delete it and re-run`);
}

// A crashed run's lock folder with no owner record is stale after this long (it never became the lock).
const OWNERLESS_STALE_MS = 10 * 60_000;
// A lock's temp folder carries its maker's pid and a tag of its host in its name, so even one killed before its owner
// record was written has a recorded pid (round 2, M-1): `<lock>.tmp-<pid>-<8 hex of the host's sha256>-<16 hex>`.
const hostTag = () => createHash('sha256').update(hostname()).digest('hex').slice(0, 8);
const lockTemp = (lock: string) => `${lock}.tmp-${process.pid}-${hostTag()}-${randomBytes(8).toString('hex')}`;
const TEMP_NAME = /\.tmp-([1-9][0-9]*)-([0-9a-f]{8})-[0-9a-f]{16}$/;
// Where a holder renames its lock to release it, before it deletes anything (round 3): `<lock>.tmp-<pid>-<16 hex>-released`.
// The random part keeps a name planted in advance from ever being the one used (round 3, row 8).
const releasedName = (lock: string) => `${lock}.tmp-${process.pid}-${randomBytes(8).toString('hex')}-released`;
const RELEASED_NAME = /\.tmp-([1-9][0-9]*)-[0-9a-f]{16}-released$/;

// The owner a lock temp folder records: its owner.json, else the pid (and host) its name carries; null when neither does.
// A released folder's name carries no host tag: the state folder is per user, so it is taken to be this host's.
async function tempOwner(entry: string): Promise<LockOwner | null> {
  const owner = await lockOwner(entry);
  if (owner !== null) return owner;
  const released = RELEASED_NAME.exec(entry);
  if (released !== null) return { pid: Number(released[1]), startedAt: '', host: hostname() };
  const m = TEMP_NAME.exec(entry);
  if (m === null) return null;
  return { pid: Number(m[1]), startedAt: '', host: m[2] === hostTag() ? hostname() : `a host tagged ${m[2]}` };
}

// Removes a lock folder izzy-ds made: the regular files in it (its owner record, a record staged there, writeFileSafe's
// temp files), then the folder (rmdir leaves it when anything else is in it). Never through a symlink.
async function removeLockFolder(dir: string): Promise<void> {
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return;
  for (const name of await readdir(dir)) {
    if ((await lstat(path.join(dir, name)).catch(() => null))?.isFile()) await removeFileSafe(dir, name);
  }
  await rmdir(dir);
}

// The leftovers of runs killed before their lock folder was renamed into place (or after it was renamed away): a
// `<lock>.tmp-*` folder whose recorded owner's process is gone (its owner.json, else the pid its name carries), or with
// no owner at all and older than 10 minutes. A live owner's
// folder stays, whatever its age. A symlink at such a name is unlinked itself, never followed (round 2, M-2).
async function sweepLockLeftovers(stateDir: string, lock: string): Promise<void> {
  const prefix = `${path.basename(lock)}.tmp-`;
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const entry = path.join(stateDir, name);
    const st = await lstat(entry).catch(() => null);
    if (st?.isSymbolicLink()) {
      await unlink(entry).catch(() => undefined);
      continue;
    }
    if (!st?.isDirectory()) continue;
    const owner = await tempOwner(entry);
    if (owner !== null ? ownerGone(owner) : Date.now() - st.mtimeMs > OWNERLESS_STALE_MS) await removeLockFolder(entry).catch(() => undefined);
  }
}

type LockState = { kind: 'gone' } | { kind: 'owned'; owner: LockOwner; id: string } | { kind: 'ownerless' };

// The lock at its name, read with an identity check rather than a timer (round 3): its folder is lstat-ed before and
// after its owner record is read, and a folder that changed in between (released or taken over meanwhile: another
// device, inode or change time) is read again. Since the lock is made and released only by rename with its owner record
// inside, a folder that stays put with no owner record was planted or is corrupt. A symlink or file there is refused.
async function readLockState(lock: string): Promise<LockState> {
  for (;;) {
    const before = await lstat(lock, { bigint: true }).catch(() => null);
    if (before === null) return { kind: 'gone' };
    if (!before.isDirectory()) await refuseOddLock(lock);
    const owner = await lockOwner(lock);
    const after = await lstat(lock, { bigint: true }).catch(() => null);
    if (after === null || after.dev !== before.dev || after.ino !== before.ino || after.ctimeNs !== before.ctimeNs) continue;
    return owner === null ? { kind: 'ownerless' } : { kind: 'owned', owner, id: `${after.dev}:${after.ino}:${after.ctimeNs}` };
  }
}

const ownerlessError = (lock: string, what: string) =>
  new PlanError('user-dir', `${lock} has no owner record; if no izzy-ds ${what} is running, delete it and re-run`);

// Releases a lock this run holds (round 3): renamed away to `<lock>.tmp-<pid>-<hex>-released` first, owner record
// inside, so the lock's name never holds a folder without one; only then are the record and the folder deleted. The
// released name is random and checked with lstat first, so nothing planted is ever renamed onto (round 3, row 8).
async function releaseLock(lock: string): Promise<void> {
  if (!(await lstat(lock).catch(() => null))?.isDirectory()) return; // not there any more
  let away = releasedName(lock);
  while ((await lstat(away).catch(() => null)) !== null) away = releasedName(lock); // never onto an entry that exists
  await rename(lock, away);
  await removeLockFolder(away).catch(() => undefined); // a leftover is swept once this pid is gone
}

// Moves a dead holder's lock away (one rename, so no run ever sees it half removed), then removes it. Called only under
// the lock's takeover lock (takeOver), so no other run moves it at the same time (round 3, row 7).
async function moveLockAway(lock: string): Promise<void> {
  if (!(await lstat(lock).catch(() => null))?.isDirectory()) return; // gone (a symlink was refused before)
  const away = lockTemp(lock);
  try {
    await rename(lock, away);
  } catch {
    return; // already gone
  }
  await removeLockFolder(away).catch(() => undefined); // a leftover is swept once its recorded owner is gone
}

// Moves a lock whose owner is dead out of the way, one taker at a time (round 3, row 7): under `<lock>.takeover`, made the
// same way as any lock, the lock is read again and moved only while it is still the one judged dead (same owner, same
// folder). Two runs can then never both move it, so no run displaces a live holder that took it meanwhile.
async function takeOver(
  stateDir: string,
  lock: string,
  judged: Extract<LockState, { kind: 'owned' }>,
  opts: { waitMs: number; what: string; held: (owner: LockOwner, lock: string) => PlanError },
): Promise<void> {
  await holdLock(stateDir, `${lock}.takeover`, { waitMs: opts.waitMs, what: opts.what, held: (owner) => opts.held(owner, lock), neverTakeOver: true }, async () => {
    const now = await readLockState(lock);
    if (now.kind === 'owned' && now.id === judged.id && now.owner.pid === judged.owner.pid && now.owner.startedAt === judged.owner.startedAt && ownerGone(now.owner)) {
      await moveLockAway(lock);
    }
  });
}

/**
 * The one lock primitive (Task 3, round 2, M-5) for the apply lock and the record locks. `lock` is made with its owner
 * inside: a uniquely named `<lock>.tmp-<hex>` folder beside it gets owner.json (`pid`, `startedAt`, `host`, 0600), then
 * is renamed to the lock's name. The rename fails while a lock exists, or succeeds with the owner already in it, so a run
 * killed at any point never leaves an ownerless lock, and releaseLock renames it away before deleting anything, so the
 * lock's name never holds a folder without an owner record (round 3). A lock whose process is gone is moved away and
 * taken over; one with no owner record was planted or is corrupt, and is refused (PlanError('user-dir')), never taken
 * over; age never makes a lock stale. A live holder is waited for up to
 * `waitMs`, then `held` names it. The lock entry and every leftover are looked at with lstat: a symlink is refused or
 * unlinked, never followed (M-2). `fn` gets the lock folder, which a record writer stages its record in.
 */
async function holdLock<T>(
  stateDir: string,
  lock: string,
  opts: { waitMs: number; what: string; held: (owner: LockOwner, lock: string) => PlanError; neverTakeOver?: boolean },
  fn: (lockDir: string) => Promise<T>,
): Promise<T> {
  await refuseOddLock(lock);
  await sweepLockLeftovers(stateDir, lock);
  const temp = lockTemp(lock);
  await mkdir(temp, { mode: 0o700 });
  const deadline = Date.now() + opts.waitMs;
  try {
    await writeRecordIn(temp, OWNER_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: hostname() }) + '\n');
    for (let attempt = 0; ; attempt++) {
      // read before every rename: on POSIX a rename replaces an empty folder, so a planted one must never be reached
      const state = await readLockState(lock);
      if (state.kind === 'ownerless') throw ownerlessError(lock, opts.what); // planted or corrupt: never taken over
      if (state.kind === 'owned') {
        if (ownerGone(state.owner)) {
          // a takeover lock is never taken over: a crash inside a takeover is the only way to leave one (round 3, row 7)
          if (opts.neverTakeOver === true) {
            throw new PlanError('locked', `${lock} was left by a stopped run; if no izzy-ds ${opts.what} is running, delete it and re-run`);
          }
          await takeOver(stateDir, lock, state, opts);
          continue;
        }
        if (Date.now() >= deadline) throw opts.held(state.owner, lock);
        await sleep(5 + Math.floor(Math.random() * 20)); // waiting for a live holder; staleness never depends on time
        continue;
      }
      try {
        await rename(temp, lock); // fails while a lock exists (it always holds its owner record)
        break;
      } catch (e) {
        if (attempt >= 10_000) throw e; // taken meanwhile: read it again
      }
    }
  } catch (e) {
    await removeLockFolder(temp).catch(() => undefined);
    throw e;
  }
  try {
    return await fn(lock);
  } finally {
    await releaseLock(lock);
  }
}

/**
 * Throws PlanError('locked') while an izzy-ds apply or rollback holds the repo's lock (withApplyLock); finalizePlan calls
 * it, so a plan is never made from a part-applied tree. A lock whose process is gone doesn't count; one with no owner
 * record, or a symlink or file at the lock path, is PlanError('user-dir'). Reads only.
 */
export async function assertNotApplying(realRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let lock: string;
  try {
    lock = applyLockPath(realRoot, env);
  } catch {
    return; // no per-user folder can be located, so no apply could hold a lock there
  }
  const state = await readLockState(lock);
  if (state.kind === 'gone') return;
  if (state.kind === 'ownerless') throw ownerlessError(lock, 'apply');
  if (!ownerGone(state.owner)) throw applyHeld(state.owner, lock);
}

/**
 * Runs `fn` holding the apply lock of the repo at `realRoot` (Task 3 review I-4), with holdLock: while a live process
 * holds it, this refuses at once with PlanError('locked'), so two applies never interleave.
 */
export async function withApplyLock<T>(realRoot: string, env: NodeJS.ProcessEnv, fn: () => Promise<T>): Promise<T> {
  const stateDir = await ensureUserStateDir(env);
  return holdLock(stateDir, applyLockPath(realRoot, env), { waitMs: 0, what: 'apply', held: applyHeld }, () => fn());
}
