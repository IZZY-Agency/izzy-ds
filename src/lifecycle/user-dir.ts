// The per-user izzy-ds directory, outside every repo (spec §9.6). Task 17's trust file, Task 3's per-user record of
// pending apply transactions and Task 2's plan record sit side by side in it, so repo content alone can never vouch for
// any of them. This file is on test/repo/hygiene.test.ts's WRITE_ALLOWLIST: mkdir -p of the state folder's parent,
// mkdir and chmod 0700 of the state folder, mkdir / rmdir of a lock folder inside it (withUserStateLock, withApplyLock),
// rename of the apply lock's own folder (into place with its owner inside, and away to release it), and chmod 0600 of a
// record file it has just written inside the state folder.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readdir, rename, rmdir, stat } from 'node:fs/promises';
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
  await mkdir(parent, { recursive: true });
  try {
    await mkdir(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  // a symlinked state folder is refused, never chmod-ed: its target may be anyone's (round 9, M-8)
  if ((await lstat(dir)).isSymbolicLink()) throw new PlanError('user-dir', `${dir} is a symbolic link; replace it with a folder of your own, then re-run the command`);
  if (platform === 'win32') return dir; // no POSIX modes or owners on Windows; the per-user %APPDATA% ACL applies
  const st = await stat(dir);
  if (!st.isDirectory()) throw new PlanError('user-dir', `${dir} is not a folder; move it away, then re-run the command`);
  if (uid !== undefined && st.uid !== uid) {
    throw new PlanError('user-dir', `${dir} is owned by another user (uid ${st.uid}); izzy-ds keeps its per-user records only in a folder you own`);
  }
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
export async function writeUserStateFile(name: string, text: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) throw new Error(`${JSON.stringify(name)} is not a record file name`);
  await writeRecordIn(await ensureUserStateDir(env, platform), name, text, platform);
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
 * <reason>; delete it and re-run'). On Windows the owner and mode checks are skipped (POSIX modes don't apply there).
 */
export async function checkUserStateFile(
  file: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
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
    if (uid !== undefined && st.uid !== uid) throw refuse(`owned by another user (uid ${st.uid})`);
    if ((st.mode & 0o022) !== 0) throw refuse('writable by group or others');
  }
  return 'ok';
}

// How long a planning run waits for another one's lock, and when a lock left by a crashed run counts as stale.
const LOCK_DEADLINE_MS = 10_000;
const LOCK_STALE_MS = 30_000;

/**
 * Runs `fn` holding the lock folder `<dir>/<name>.lock` (round 9, M-4): `mkdir` is atomic, so concurrent planning
 * runs take turns; the caller re-reads its record inside `fn` and writes it through writeFileSafe (a temp file and a
 * rename). A lock older than 30 s is a crashed run's and is removed; after 10 s of waiting it gives up with
 * PlanError('user-dir').
 */
export async function withUserStateLock<T>(dir: string, name: string, fn: () => Promise<T>): Promise<T> {
  const lock = path.join(dir, `${name}.lock`);
  const deadline = Date.now() + LOCK_DEADLINE_MS;
  for (;;) {
    try {
      await mkdir(lock, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    try {
      if (Date.now() - (await stat(lock)).mtimeMs > LOCK_STALE_MS) {
        await rmdir(lock);
        continue;
      }
    } catch (e) {
      if (!['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      continue; // released meanwhile
    }
    if (Date.now() > deadline) throw new PlanError('user-dir', `another izzy-ds run holds ${lock}; wait for it, or delete the folder if no run is going, then re-run`);
    await sleep(5 + Math.floor(Math.random() * 20));
  }
  try {
    return await fn();
  } finally {
    await rmdir(lock).catch(() => undefined);
  }
}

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

// The lock's owner, or null when it has none yet (just made) or it doesn't read as one.
async function lockOwner(lock: string): Promise<LockOwner | null> {
  try {
    const o = JSON.parse(await readTextSafe(lock, OWNER_FILE)) as Partial<LockOwner> | null;
    if (typeof o?.pid === 'number' && Number.isInteger(o.pid) && o.pid > 0 && typeof o.startedAt === 'string' && typeof o.host === 'string') {
      return { pid: o.pid, startedAt: o.startedAt, host: o.host };
    }
  } catch {
    // absent, or not JSON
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

function lockedError(owner: LockOwner | null, lock: string): PlanError {
  if (owner === null) {
    return new PlanError('locked', `another izzy-ds apply is starting in this repo, or one stopped before it recorded itself; if none is running, delete ${lock} and re-run`);
  }
  const where = owner.host === hostname() ? '' : ` on ${owner.host}`;
  return new PlanError('locked', `another izzy-ds apply is running in this repo (pid ${owner.pid}${where}, started ${owner.startedAt}); wait for it to finish, then re-run`);
}

// What writeFileSafe leaves when a run is killed between its temp file and the rename.
const SAFE_FS_TEMP = /^\.izzy-tmp-[0-9a-f]{16}$/;
// A crashed run's lock folder with no owner record is stale after this long (it never became the lock).
const OWNERLESS_STALE_MS = 10 * 60_000;
const lockTemp = (lock: string) => `${lock}.tmp-${randomBytes(8).toString('hex')}`;

// Removes a lock folder izzy-ds made: its owner record and writeFileSafe's temp files, then the folder itself (rmdir
// leaves it when anything else is in it).
async function removeLockFolder(dir: string): Promise<void> {
  for (const name of await readdir(dir)) if (name === OWNER_FILE || SAFE_FS_TEMP.test(name)) await removeFileSafe(dir, name);
  await rmdir(dir);
}

// The leftovers of runs killed before their lock folder was renamed into place (or after it was renamed away): a
// `<lock>.tmp-*` folder whose owner's process is gone, or with no owner record and older than 10 minutes. A live owner's
// folder stays, whatever its age.
async function sweepLockLeftovers(stateDir: string, lock: string): Promise<void> {
  const prefix = `${path.basename(lock)}.tmp-`;
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const dir = path.join(stateDir, name);
    const st = await lstat(dir).catch(() => null);
    if (!st?.isDirectory()) continue; // never through a link
    const owner = await lockOwner(dir);
    if (owner !== null ? ownerGone(owner) : Date.now() - st.mtimeMs > OWNERLESS_STALE_MS) await removeLockFolder(dir).catch(() => undefined);
  }
}

// Moves the lock away (one rename, so no run ever sees it half removed), then removes it. With `judged`, only while it is
// still that owner's: a lock another run took over meanwhile is put back and false is returned.
async function moveLockAway(lock: string, judged?: LockOwner | null): Promise<boolean> {
  const away = lockTemp(lock);
  try {
    await rename(lock, away);
  } catch {
    return true; // already gone
  }
  if (judged !== undefined) {
    const moved = await lockOwner(away);
    if (moved?.pid !== judged?.pid || moved?.startedAt !== judged?.startedAt) {
      await rename(away, lock).catch(() => undefined);
      return false;
    }
  }
  await removeLockFolder(away).catch(() => undefined); // a leftover is swept once its owner (this run) is gone
  return true;
}

/**
 * Throws PlanError('locked') while an izzy-ds apply or rollback holds the repo's lock (withApplyLock); finalizePlan calls
 * it, so a plan is never made from a part-applied tree. A lock whose process is gone, or with no owner record (which
 * withApplyLock never makes), doesn't count. Reads only.
 */
export async function assertNotApplying(realRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  let lock: string;
  try {
    lock = applyLockPath(realRoot, env);
  } catch {
    return; // no per-user folder can be located, so no apply could hold a lock there
  }
  if ((await lstat(lock).catch(() => null)) === null) return;
  const owner = await lockOwner(lock);
  if (owner === null || ownerGone(owner)) return;
  throw lockedError(owner, lock);
}

/**
 * Runs `fn` holding the apply lock of the repo at `realRoot` (Task 3 review I-4). The lock is made in one step with its
 * owner inside: a uniquely named `<lock>.tmp-<hex>` folder beside it gets owner.json (`pid`, `startedAt`, `host`, 0600),
 * then is renamed to the lock's name. The rename fails while a lock exists, or succeeds with the owner already in it, so
 * a run killed at any point never leaves an ownerless lock. While a live process holds the lock this refuses at once
 * with PlanError('locked'). A lock whose process is gone (or with no owner record, which only an older izzy-ds left) is
 * moved away and taken over; age never makes a lock stale. Leftover temp folders of crashed runs are swept first.
 */
export async function withApplyLock<T>(realRoot: string, env: NodeJS.ProcessEnv, fn: () => Promise<T>): Promise<T> {
  const stateDir = await ensureUserStateDir(env);
  const lock = applyLockPath(realRoot, env);
  await sweepLockLeftovers(stateDir, lock);
  const temp = lockTemp(lock);
  await mkdir(temp, { mode: 0o700 });
  try {
    await writeRecordIn(temp, OWNER_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), host: hostname() }) + '\n');
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, lock); // fails while a lock exists (it always holds its owner record)
        break;
      } catch (e) {
        if (attempt >= 3 || (await lstat(lock).catch(() => null)) === null) throw e;
      }
      const owner = await lockOwner(lock);
      if (owner !== null && !ownerGone(owner)) throw lockedError(owner, lock);
      if (!(await moveLockAway(lock, owner))) throw lockedError(await lockOwner(lock), lock);
    }
  } catch (e) {
    await removeLockFolder(temp).catch(() => undefined);
    throw e;
  }
  try {
    return await fn();
  } finally {
    await moveLockAway(lock);
  }
}
