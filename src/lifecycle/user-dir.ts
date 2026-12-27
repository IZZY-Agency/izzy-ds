// The per-user izzy-ds directory, outside every repo (spec §9.6). Task 17's trust file, Task 3's per-user record of
// pending apply transactions and Task 2's plan record sit side by side in it, so repo content alone can never vouch for
// any of them. This file is on test/repo/hygiene.test.ts's WRITE_ALLOWLIST: mkdir of the state folder's parent, one level
// at a time on the path mayUse checked (round 15, row 2), and rmdir of a level this run made, while it is empty and still
// the one it made, when the check after making it fails, mkdir and chmod 0700 of the state folder, mkdir / rmdir of its
// lock folders, rename of a lock folder (into place with its owner inside, and away to release it) and of a record file
// from its lock folder into place, unlink of a symlink planted at a lock's temp name (never followed), and chmod 0600 of
// a record file it has just written there; and in a checkout's `.izzy-ds` (Codex review A1-2): mkdir of `.izzy-ds` itself
// through safe-fs when it is missing, and, for the checkout claim `.izzy-ds/apply.lock` alone, the same lock primitive
// (mkdir, chmod 0755 and rmdir of its folders, their owner record written 0644, rename into place and away), plus, as
// root, lchown of what it just made there to the owner of the folder that holds it, never through a link.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import { chmod, lchown, lstat, mkdir, readFile, readdir, realpath, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSafe, readTextCapped, readTextCappedAt, readTextSafe, removeFileSafe, UnsafePathError, writeFileSafe } from '../core/safe-fs.js';
import { APPLY_CLAIM_PATH } from './plan/paths.js';
import { PlanError } from './plan/types.js';
import { shellWord } from './shell.js';
import { codeOf, isMissing } from './errno.js';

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
 * Task 3, round 15, row 6: the name this machine has for `uid`, for a way out's `sudo -u <name>`, never one taken from repo
 * content (a journal or owner.json can be edited so the name and the uid disagree). `getent passwd <uid>` on Linux, which
 * asks every user database the system has (its /etc/passwd when there is no getent), and `id -P <uid>` elsewhere (macOS
 * and the BSDs), each run with no shell, a fixed PATH and a 5 s limit. The entry's own uid must be `uid`, so a user whose
 * name is those digits is never taken for it. Null when the uid has no name here, or the lookup fails.
 */
export async function userNameOf(uid: number, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === 'win32' || !Number.isInteger(uid) || uid < 0) return null;
  const nameIn = (text: string) => passwdName(text, uid);
  // the entry's text; undefined when the program isn't there
  const lookup = (bin: string, args: string[]) =>
    new Promise<string | null | undefined>((resolve) => {
      execFile(bin, args, { encoding: 'utf8', timeout: 5_000, env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' } }, (err, stdout) =>
        resolve(err === null ? stdout : (err as NodeJS.ErrnoException).code === 'ENOENT' ? undefined : null),
      );
    });
  if (platform === 'linux') {
    const entry = await lookup('getent', ['passwd', String(uid)]);
    if (entry !== undefined) return entry === null ? null : nameIn(entry);
    return nameIn(await readFile('/etc/passwd', 'utf8').catch(() => ''));
  }
  const entry = await lookup('id', ['-P', String(uid)]);
  return entry === null || entry === undefined ? null : nameIn(entry);
}

/**
 * The name of the passwd entry (`name:pw:uid:…`, one per line, as getent, `id -P` and /etc/passwd give them) whose own uid
 * field is `uid`, or null: an entry for another uid, or a line that isn't one, is never taken (round 16, row 8: W16).
 */
export function passwdName(text: string, uid: number): string | null {
  for (const line of text.split('\n')) {
    const [name, , id] = line.split(':');
    if (name && id === String(uid)) return name;
  }
  return null;
}

// A path (or word) as one POSIX shell word, for a command a message names: the lifecycle's one shellWord (shell.ts)
export { shellWord };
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

/**
 * A path and the uid that owns it; `entry`: the one another user owns, when `path` is a folder that holds it; `alone`: the
 * chown takes the folder itself, never what it holds (it holds a staging folder no record of the user's claims, PR #21).
 */
export interface Owned {
  path: string;
  uid: number;
  entry?: string;
  alone?: true;
}

/**
 * The refusal for paths izzy-ds would write to or remove that another user owns (Task 3, round 11, rows 2 and 4): each
 * entry another user owns, then one command that gives them all back to the user running izzy-ds (`uid`),
 * `sudo chown -R <uid> <path> …` with each folder that holds them as a shell word (an `alone` one first, in its own
 * `sudo chown <uid> <path> … &&`), then the same command again. As root
 * (uid 0 only, round 12, row 4) it names the first path another user owns and that owner instead: under sudo (SUDO_UID
 * set), `run izzy-ds as that user, without sudo`; without it, `run izzy-ds as uid <n> with HOME set` (in a container, its
 * user setting).
 */
export function ownershipRefusal(found: readonly Owned[], uid: number, env: NodeJS.ProcessEnv = process.env): PlanError {
  const first = found[0]!;
  if (runsAsRoot(uid)) return new PlanError('user-dir', runAsOwner(first.entry ?? first.path, first.uid, env));
  const one = found.length === 1;
  const uids = [...new Set(found.map((o) => o.uid))].sort((a, b) => a - b);
  const words = (list: readonly Owned[]) => list.map((o) => shellWord(o.path)).join(' ');
  const alone = found.filter((o) => o.alone === true);
  const whole = found.filter((o) => o.alone !== true);
  const chown = [...(alone.length > 0 ? [`sudo chown ${uid} ${words(alone)}`] : []), ...(whole.length > 0 ? [`sudo chown -R ${uid} ${words(whole)}`] : [])].join(' && ');
  return new PlanError(
    'user-dir',
    `${found.map((o) => o.entry ?? o.path).join(', ')} ${one ? 'is' : 'are'} owned by another user (uid${uids.length === 1 ? '' : 's'} ${uids.join(', ')}), as a run under ` +
      `sudo leaves ${one ? 'it' : 'them'}; izzy-ds changes only what you own: make ${one ? 'it' : 'them'} yours (${chown}), then run the command again`,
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
    if (isClaimEntry(abs, name)) continue; // the checkout claim is judged by withApplyLock, never named in a chown (A1-2)
    const found = await foreignOwned(path.join(abs, name), uid, true);
    if (found !== null) return found;
  }
  return null;
}

/**
 * Where mayUse found the per-user folder: `dir` as written (userStateDir), `target` the real path it has, or will have once
 * made (the real folder its nearest existing ancestor resolves to, then the names still missing), and `make`, the folders
 * still to make on that resolved path, outermost first (the missing levels of the folder that holds `izzy-ds`, then
 * `izzy-ds` itself).
 */
export interface StateHome {
  dir: string;
  target: string;
  make: string[];
}

// The refusals of rule 1(c) (rounds 13 to 15): a folder on the way that another uid owns, and one that changed (vanished, or
// became another) while izzy-ds checked or made the way.
// `hint`: the variables that move the folder (the state folder's by default; the tools cache passes its own).
const STATE_HINT = 'HOME or XDG_CONFIG_HOME';
const homeRefusal = (p: string, owner: number, uid: number, hint = STATE_HINT) =>
  new PlanError('user-dir', `${p} belongs to uid ${owner}; run izzy-ds with ${hint} set to a folder uid ${uid} owns`);
const homeChanged = (p: string, dir: string) =>
  new PlanError('user-dir', `${p} changed while izzy-ds was checking the way to its per-user folder ${dir}; run the command again`);
// round 12, row 7: a folder izzy-ds can't make (a uid with no passwd entry gets HOME=/) names its way out
const cannotCreate = (dir: string, why: string, uid: number | undefined, hint = STATE_HINT) =>
  new PlanError('user-dir', `izzy-ds can't create its per-user folder ${dir} (${why}); set ${hint} to a folder ${uid === undefined ? 'you' : `uid ${uid}`} can write`);
const isStickyPublic = (st: Stats) => st.isDirectory() && (st.mode & 0o1002) === 0o1002;
// Round 16, row 7 (N-4): a folder every uid can write that isn't sticky lets any uid rename what it holds, so it is never on
// the way to a per-user folder, whoever owns it, root included.
const openToAll = (st: Stats) => st.isDirectory() && (st.mode & 0o002) !== 0 && (st.mode & 0o1000) === 0;
const openRefusal = (p: string, uid: number, hint = STATE_HINT) =>
  new PlanError('user-dir', `${p} can be written by any uid and isn't sticky, so another uid could swap what it holds; run izzy-ds with ${hint} set to a folder uid ${uid} owns`);

/**
 * Task 3, round 15, rows 1 and 2: the one decision of whether this run may use its per-user folder, which every writer
 * (ensureUserStateDir, before and after it makes anything), every reader that vouches for a record (userStateDirIfAny) and
 * every run gate (apply.ts) asks. P is the folder that holds `izzy-ds`: `$XDG_CONFIG_HOME`, else `$HOME/.config`. It is
 * checked as written (lstat of each part, so a link counts as itself and its owner counts) and as it resolves (realpath, then
 * stat of each folder up to `/`):
 * - P, when it exists, must be `uid`'s own, as written and as resolved: no sticky exception for P itself;
 * - when P is missing, its nearest existing ancestor must be `uid`'s own, or, resolved, a sticky, world-writable folder root
 *   owns (`/tmp`), where the run makes P itself; as written, a link there must be `uid`'s or root's;
 * - every folder above that must be `uid`'s own or root's, as written and as resolved. A sticky folder another uid owns lets
 *   that uid rename what is in it (E8), so the exception never covers one; for root (`uid` 0) every part must be root's;
 * - round 16, row 7: no folder on the way, as written or resolved, may be one every uid can write that isn't sticky, whoever
 *   owns it (any uid could rename what it holds): `<folder> can be written by any uid and isn't sticky, …`.
 * Otherwise PlanError('user-dir'), naming the folder: `<folder> belongs to uid <n>; run izzy-ds with HOME or XDG_CONFIG_HOME
 * set to a folder uid <uid> owns` (the resolved folder first, then the one as written); a link there that leads nowhere is
 * one izzy-ds can't create through; a folder that vanishes between the lookups is a clean refusal, never a raw error. Reads
 * only (lstat, realpath, stat). Null on Windows, with no uid, or when no folder can be located (ensureUserStateDir names
 * what is missing). The folder `izzy-ds` itself, when it is there, is checkStateDir's (a link, not a folder, another
 * uid's), which every caller runs on it.
 */
export async function mayUse(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<StateHome | null> {
  if (platform === 'win32' || uid === undefined) return null;
  let dir: string;
  try {
    dir = userStateDir(env, platform);
  } catch {
    return null;
  }
  return mayUseFolder(dir, platform, uid);
}

/**
 * mayUse's decision for any per-user folder `dir` (absolute, POSIX), not only the state folder: the tools cache of
 * `izzy-ds tools fetch` (Plan 6 Task 7, review codex-1 A03) is held to the same rules. `hint` names the variables that
 * move it, in the refusals. Null on Windows or with no uid.
 */
export async function mayUseFolder(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  hint: string = STATE_HINT,
): Promise<StateHome | null> {
  if (platform === 'win32' || uid === undefined) return null;
  const holder = path.posix.dirname(dir);
  // as written: each part from `/` down to P, until the first one that isn't there (or can't be looked at)
  const written: { p: string; st: Stats }[] = [];
  for (let p = '/', rest = holder.split('/').filter(Boolean); ; p = path.posix.join(p, rest.shift()!)) {
    const st = await lstat(p).catch(() => null);
    if (st === null) break;
    written.push({ p, st });
    if (rest.length === 0) break;
  }
  const nearest = written[written.length - 1];
  if (nearest === undefined) throw homeChanged('/', dir);
  const exists = nearest.p === holder; // P itself is there, as written
  const mayOwnWritten = (st: Stats, isNearest: boolean) => st.uid === uid || (!(isNearest && exists) && st.uid === 0);
  // the nearest part, resolved first, then as written
  const real = await realpath(nearest.p).catch(() => null);
  if (real === null) {
    if (!mayOwnWritten(nearest.st, true)) throw homeRefusal(nearest.p, nearest.st.uid, uid, hint);
    throw cannotCreate(dir, `${nearest.p} is a link that leads nowhere izzy-ds can follow`, uid, hint);
  }
  const resolved = async (p: string) => {
    const st = await stat(p).catch(() => null);
    if (st === null) throw homeChanged(p, dir); // vanished between the lookups (race2.sh): a clean refusal
    return st;
  };
  const top = await resolved(real);
  if (top.uid !== uid && (exists || !(top.uid === 0 && isStickyPublic(top)))) throw homeRefusal(real, top.uid, uid, hint);
  if (openToAll(top)) throw openRefusal(real, uid, hint);
  if (!mayOwnWritten(nearest.st, true)) throw homeRefusal(nearest.p, nearest.st.uid, uid, hint);
  // (the nearest part as written is that folder, or a link, which is never open to all: the check above covers it)
  if (!top.isDirectory()) throw cannotCreate(dir, `${real} is not a folder`, uid, hint);
  // above it: this uid's or root's, resolved, then as written; never one every uid can write that isn't sticky
  for (let p = path.posix.dirname(real), last = real; p !== last; last = p, p = path.posix.dirname(p)) {
    const st = await resolved(p);
    if (st.uid !== uid && st.uid !== 0) throw homeRefusal(p, st.uid, uid, hint);
    if (openToAll(st)) throw openRefusal(p, uid, hint);
  }
  for (const { p, st } of written.slice(0, -1).reverse()) {
    if (!mayOwnWritten(st, false)) throw homeRefusal(p, st.uid, uid, hint);
    if (openToAll(st)) throw openRefusal(p, uid, hint);
  }
  // what is still to make, on the resolved path
  const missing = exists ? [] : holder.split('/').filter(Boolean).slice(written.length - 1);
  const make: string[] = [];
  let at = real;
  for (const name of missing) make.push((at = path.posix.join(at, name)));
  const target = path.posix.join(at, path.posix.basename(dir));
  if (!exists || (await lstat(target).catch(() => null)) === null) make.push(target);
  return { dir, target, make };
}

/** Rule 1(c) alone, for a caller that needs no StateHome: mayUse's refusal, or nothing. */
export async function assertStateHomeYours(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<void> {
  await mayUse(env, platform, uid);
}

// The checks of a per-user folder that is there (`st`, lstat): never a link, a folder, the user's own.
function checkStateDir(dir: string, st: Stats, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, uid: number | undefined): void {
  // a symlinked state folder is refused, never chmod-ed: its target may be anyone's (round 9, M-8)
  if (st.isSymbolicLink()) throw new PlanError('user-dir', `${dir} is a symbolic link; replace it with a folder of your own, then re-run the command`);
  // a file in its place is refused on every platform (Codex review A1-14: on Windows it passed, and planning failed later)
  if (!st.isDirectory()) throw new PlanError('user-dir', `${dir} is not a folder; move it away, then re-run the command`);
  if (platform === 'win32') return; // no POSIX modes or owners on Windows; the per-user %APPDATA% ACL applies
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
  return userFolderIfAny(userStateDir(env, platform), env, platform, uid);
}

/** userStateDirIfAny for any per-user folder `dir`: every check, nothing made; null when it isn't there. */
export async function userFolderIfAny(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  hint: string = STATE_HINT,
): Promise<string | null> {
  await mayUseFolder(dir, platform, uid, hint);
  const st = await lstat(dir).catch((e: unknown) => {
    if (isMissing(e)) return null;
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
 *
 * Round 15, row 2: each missing folder is made on the path mayUse checked, the resolved one, one level at a time, and
 * mayUse is asked again before each level and once all are made, so it holds before and after anything is created; the
 * path as written must then still resolve to the folder that was checked. A folder that appears meanwhile (another uid's
 * mkdir) is never made into: the next check decides. On a refusal after this run made a folder, each one it made is
 * removed, deepest first, only while it is empty and still the one it made (the WRITE_ALLOWLIST waiver's rmdir).
 */
export async function ensureUserStateDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): Promise<string> {
  return ensureUserFolder(userStateDir(env, platform), env, platform, uid);
}

/**
 * ensureUserStateDir for any per-user folder `dir` (absolute): every check, the same way of making it, 0700. The tools
 * cache of `izzy-ds tools fetch` uses it (Plan 6 Task 7, review codex-1 A03); `hint` names its variables in refusals.
 */
export async function ensureUserFolder(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  hint: string = STATE_HINT,
): Promise<string> {
  const fail = (e: unknown) => cannotCreate(dir, e instanceof Error ? e.message : String(e), uid, hint);
  if (platform === 'win32' || uid === undefined) {
    try {
      await mkdir((platform === 'win32' ? path.win32 : path.posix).dirname(dir), { recursive: true });
      await mkdir(dir, { mode: 0o700 }).catch((e: unknown) => {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      });
    } catch (e) {
      throw fail(e);
    }
    checkStateDir(dir, await lstat(dir), env, platform, uid);
    return dir;
  }
  const made: { p: string; id: string }[] = [];
  const idOf = (st: { dev: bigint; ino: bigint }) => `${st.dev}:${st.ino}`;
  try {
    let checked: string | null = null;
    for (let levels = 0; ; levels++) {
      const home = (await mayUseFolder(dir, platform, uid, hint))!; // rounds 13 to 15, row 1(c): before each folder is made, and after
      checked ??= home.target;
      if (home.target !== checked) throw homeChanged(path.posix.dirname(dir), dir);
      const next = home.make[0];
      if (next === undefined) break;
      if (levels > dir.split('/').length + 1) throw homeChanged(path.posix.dirname(next), dir); // it keeps changing
      try {
        await mkdir(next, next === home.target ? { mode: 0o700 } : {});
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; // something appeared there: the next check decides
        throw fail(e);
      }
      const st = await lstat(next, { bigint: true }).catch(() => null);
      if (st === null) throw homeChanged(next, dir);
      made.push({ p: next, id: idOf(st) });
    }
    const st = await lstat(dir).catch(() => null);
    if (st === null) throw homeChanged(dir, dir);
    checkStateDir(dir, st, env, platform, uid);
    // the path as written still leads to the folder that was checked: the same device and inode
    const [written, real] = await Promise.all([stat(dir, { bigint: true }).catch(() => null), stat(checked!, { bigint: true }).catch(() => null)]);
    if (written === null || real === null || idOf(written) !== idOf(real)) throw homeChanged(dir, dir);
  } catch (e) {
    for (const { p, id } of made.reverse()) {
      const now = await lstat(p, { bigint: true }).catch(() => null);
      if (now?.isDirectory() && idOf(now) === id) await rmdir(p).catch(() => undefined); // rmdir: only while it is empty
    }
    throw e;
  }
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
  await renameRetrying(path.join(stage, name), path.join(dir, name), platform);
}

// How long a rename Windows refuses for a moment is retried.
const RENAME_RETRY_MS = 10_000;
// How often, and after what pause, a lock whose release failed is released again.
const RELEASE_RETRIES = 3;
const RELEASE_PAUSE_MS = 50;
// How long one run goes on taking over dead holders' locks at one name (Codex review A1-12): past renameRetrying's own.
const TAKEOVER_MS = 30_000;

/**
 * rename, retried on Windows while it is refused for a moment (EPERM, EACCES, EBUSY): Windows won't rename an entry
 * another process has open, or a folder holding a file another process has open (another run reading a lock's owner
 * record, a virus scanner), where POSIX renames it at once. Retried with a growing pause, up to RENAME_RETRY_MS; any
 * other error, any error on another platform, or one past that, is thrown.
 */
export async function renameRetrying(from: string, to: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  const deadline = Date.now() + RENAME_RETRY_MS;
  for (let pause = 5; ; pause = Math.min(pause * 2, 100)) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      if (platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(e)) || Date.now() >= deadline) throw e;
      await sleep(pause);
    }
  }
}

// writeFileSafe into `dir` (the state folder, or a lock folder inside it), then 0600 once lstat finds a regular file.
async function writeRecordIn(dir: string, name: string, text: string, platform: NodeJS.Platform = process.platform, mode = 0o600): Promise<void> {
  await writeFileSafe(dir, name, text);
  if (platform === 'win32') return;
  const file = path.join(dir, name);
  if (!(await lstat(file)).isFile()) throw new PlanError('user-dir', `${file} is not a regular file; delete it and re-run`);
  await chmod(file, mode);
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
    if (isMissing(e)) return 'absent';
    throw e;
  }
  checkUserStateStats(file, st, platform, uid, env);
  return 'ok';
}

// checkUserStateFile's rules over a record's stat: a path's lstat, or the stat of the descriptor that is then read.
function checkUserStateStats(file: string, st: Stats, platform: NodeJS.Platform, uid: number | undefined, env: NodeJS.ProcessEnv): void {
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
}

/**
 * A record in the per-user folder, read with checkUserStateFile's rules judged on the very descriptor that is read
 * (review 1 of PR #67, T06): opened once without following a link and without waiting on a FIFO (readTextCappedAt), so a
 * record swapped between a check and the read is never the one read. 'absent' when there is none; at most `maxBytes`.
 * On Windows the owner and mode rules are skipped as in checkUserStateFile, and a link is refused by an lstat first.
 */
export async function readUserStateFile(
  file: string,
  maxBytes: number,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  env: NodeJS.ProcessEnv = process.env,
): Promise<'absent' | { text: string; tooLarge: boolean }> {
  if (platform === 'win32' && (await checkUserStateFile(file, platform, uid, env)) === 'absent') return 'absent';
  // a record in a folder others can write vouches for nothing (review 1 of PR #67, T06): ensureUserStateDir makes and keeps
  // it 0700. The check is here, not in userStateDirIfAny, whose apply readers turn a refusal into "absent" (review 2, X09).
  const dir = path.dirname(file);
  const dirSt = await lstat(dir).catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
  if (dirSt === null) return 'absent';
  if (platform !== 'win32' && (dirSt.mode & 0o022) !== 0) {
    throw new PlanError('user-dir', `${dir} is writable by group or others; run chmod 700 ${shellWord(dir)}, then re-run`);
  }
  try {
    const read = await readTextCappedAt(file, maxBytes, (st) => checkUserStateStats(file, st, platform, uid, env));
    return read ?? 'absent';
  } catch (e) {
    if (!(e instanceof UnsafePathError)) throw e;
    const what = e.message.endsWith('is a symbolic link') ? 'a symbolic link' : 'not a regular file';
    throw new PlanError('user-dir', `${file} is ${what}; delete it and re-run`);
  }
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

/**
 * Gate finding (kill sweep of a remove, 9cb6f17): clears what a dead holder of the record `name`'s lock left, without
 * taking the lock, for a run that writes no record (an apply with nothing to apply after a run stopped while it released
 * that lock): its leftovers (sweepLockLeftovers) and the lock itself when its owner is gone (takeOver), by the same rules
 * as holdLock, so nothing another rule wouldn't clear is cleared. A live holder's lock stays, never waited for. It never
 * throws: what it can't clear (an odd entry at the lock's name, a stuck takeover) is left to the next writer of the record,
 * which names it as before.
 */
export async function clearDeadUserStateLock(dir: string, name: string): Promise<void> {
  const lock = path.join(dir, `${name}.lock`);
  try {
    await sweepLockLeftovers(dir, lock);
    const opts: LockOptions = { waitMs: RECORD_LOCK_WAIT_MS, what: 'run', held: (owner, l) => new PlanError('locked', `${l} is held (${ownerText(owner)})`) };
    await clearDeadTakeover(dir, lock, opts); // the lock itself may be gone already: moved by the run that left this one
    const state = await readLockState(lock);
    if (state.kind === 'owned' && ownerGone(state.owner)) await takeOver(dir, lock, state, opts);
  } catch {
    // left as it was: the next run that writes the record takes the lock and decides
  }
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
  // Codex re-check 3, S1-3: on the checkout claim only, the digest of the transaction a begin under it is reserving, from
  // before its first per-user record write until its staging folder exists (setClaimReserving), with the real path of the
  // per-user folder that begin writes its record in (`reservingIn`)
  reserving?: string;
  reservingIn?: string;
}
/** The checkout claim's owner, as a dead one is handed to withApplyLock's `reserved` check. */
export type ClaimOwner = LockOwner;
const RESERVING = /^sha256:[0-9a-f]{64}$/;
const OWNER_FILE = 'owner.json';

// The owner record in the lock folder `dir`, or null when there is none or it doesn't read as one. `dir` and its
// owner.json are looked at with lstat first: neither is ever read through a symlink.
async function lockOwner(dir: string): Promise<LockOwner | null> {
  const read = await ownerRecord(dir);
  return read.kind === 'owner' ? read.owner : null;
}

// What a lock folder's owner.json says (Codex re-check 3 S1-4, S2-3): no file there ('absent'), the owner record holdLock
// writes ('owner': exactly its three fields), or anything else ('invalid': not a plain file, unreadable, past 4 KiB, not
// JSON, another shape), which is never taken for an absent one: a folder holding it isn't shown to be izzy-ds's.
async function ownerRecord(dir: string): Promise<{ kind: 'absent' } | { kind: 'invalid' } | { kind: 'owner'; owner: LockOwner }> {
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return { kind: 'absent' };
  const st = await lstat(path.join(dir, OWNER_FILE)).catch(() => null);
  if (st === null) return { kind: 'absent' };
  if (!st.isFile()) return { kind: 'invalid' };
  try {
    const read = await readTextCapped(dir, OWNER_FILE, 4096);
    const o: unknown = read.tooLarge ? null : JSON.parse(read.text);
    if (o !== null && typeof o === 'object' && !Array.isArray(o)) {
      const r = o as Record<string, unknown>;
      const keys = Object.keys(r).sort().join(',');
      const reserving =
        keys === 'host,pid,reserving,reservingIn,startedAt' && typeof r.reserving === 'string' && RESERVING.test(r.reserving) && typeof r.reservingIn === 'string' && path.isAbsolute(r.reservingIn)
          ? { reserving: r.reserving, reservingIn: r.reservingIn }
          : undefined;
      if ((keys === 'host,pid,startedAt' || reserving !== undefined) && typeof r.pid === 'number' && Number.isInteger(r.pid) && r.pid > 0 && typeof r.startedAt === 'string' && typeof r.host === 'string') {
        return { kind: 'owner', owner: { pid: r.pid, startedAt: r.startedAt, host: r.host, ...(reserving ?? {}) } };
      }
    }
  } catch {
    // unreadable, or not JSON
  }
  return { kind: 'invalid' };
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
  const read = await ownerRecord(entry);
  if (read.kind === 'owner') return read.owner;
  if (read.kind === 'invalid') return null; // never the name's pid over an owner.json izzy-ds didn't write (S1-4, S2-3)
  const released = RELEASED_NAME.exec(entry);
  if (released !== null) return { pid: Number(released[1]), startedAt: '', host: hostname() };
  const m = TEMP_NAME.exec(entry);
  if (m === null) return null;
  return { pid: Number(m[1]), startedAt: '', host: m[2] === hostTag() ? hostname() : `a host tagged ${m[2]}` };
}

// The files holdLock itself puts in a checkout claim's folder: its owner record and writeFileSafe's temp file for it.
const CLAIM_FILE = (name: string) => name === OWNER_FILE || /^\.izzy-tmp-[0-9a-f]{16}$/.test(name);

// Whether `name` in `dir` holds what holdLock writes, cut short, for `pid`: a beginning of its owner record (every
// owner record starts `{"pid":<pid>,"startedAt":"`), empty included, read capped.
async function partialOwnerRecord(dir: string, name: string, pid: number): Promise<boolean> {
  if (name === OWNER_FILE) return false;
  const head = `{"pid":${pid},"startedAt":"`;
  try {
    const read = await readTextCapped(dir, name, 4096);
    return !read.tooLarge && (head.startsWith(read.text) || (read.text.startsWith(head) && ownerRecordTail(read.text.slice(head.length))));
  } catch {
    return false;
  }
}
// Issue #24 (U2-4): whether `s`, what follows an owner record's `{"pid":<pid>,"startedAt":"`, is a beginning of the rest of
// one as holdLock (JSON.stringify of pid, startedAt, host) or a takeover (with reserving and reservingIn) writes it, the
// whole record and its newline included, and nothing after: text that goes on with anything else is not izzy-ds's.
function ownerRecordTail(s: string): boolean {
  let i = 0;
  // each part consumes from `i`: 'ok' when it matched in full, 'end' when `s` ended inside it, 'no' on a mismatch
  type Part = () => 'ok' | 'end' | 'no';
  const lit = (l: string): Part => () => {
    const n = Math.min(l.length, s.length - i);
    if (s.slice(i, i + n) !== l.slice(0, n)) return 'no';
    i += n;
    return n < l.length ? 'end' : 'ok';
  };
  const jsonString: Part = () => {
    while (i < s.length) {
      const c = s[i]!;
      if (c === '"') return (i++, 'ok');
      if (c < ' ') return 'no';
      if (c === '\\') {
        if (++i === s.length) return 'end';
        if (s[i] === 'u') {
          const hex = s.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]*$/.test(hex)) return 'no';
          if (hex.length < 4) return 'end';
          i += 5;
        } else if ('"\\/bfnrt'.includes(s[i]!)) i++;
        else return 'no';
      } else i++;
    }
    return 'end';
  };
  const run = (parts: readonly Part[]): 'ok' | 'end' | 'no' => {
    for (const part of parts) {
      const r = part();
      if (r !== 'ok') return r;
    }
    return 'ok';
  };
  // Review 1 L05. Invariant: only the writer's canonical form counts: startedAt as Date.toISOString writes it
  // (YYYY-MM-DDTHH:MM:SS.sssZ), this host's name as JSON.stringify writes it, all 64 digits of a reservation digest, and
  // an absolute reservingIn (as the takeover's reader requires); a beginning of that form is still a cut-short write.
  const shaped = (template: string): Part => () => {
    for (const t of template) {
      if (i === s.length) return 'end';
      if (!(t === 'd' ? /[0-9]/.test(s[i]!) : t === 'x' ? /[0-9a-f]/.test(s[i]!) : s[i] === t)) return 'no';
      i++;
    }
    return 'ok';
  };
  const absolute: Part = () => {
    const from = i;
    const r = jsonString();
    if (r !== 'ok') return r;
    let value: unknown;
    try {
      value = JSON.parse(`"${s.slice(from, i)}`);
    } catch {
      return 'no';
    }
    return typeof value === 'string' && path.isAbsolute(value) ? 'ok' : 'no';
  };
  const start = run([shaped('dddd-dd-ddTdd:dd:dd.dddZ"'), lit(`,"host":${JSON.stringify(hostname())}`)]);
  if (start !== 'ok') return start === 'end';
  const after = i;
  for (const rest of [[lit('}\n')], [lit(',"reserving":"sha256:'), shaped(`${'x'.repeat(64)}"`), lit(',"reservingIn":"'), absolute, lit('}\n')]]) {
    i = after;
    const r = run(rest);
    if ((r === 'ok' && i === s.length) || r === 'end') return true;
  }
  return false;
}

// Removes a lock folder izzy-ds made: the regular files in it (its owner record, a record staged there, writeFileSafe's
// temp files), then the folder (rmdir leaves it when anything else is in it). Never through a symlink. `shared`: a
// checkout claim's folder, in the repository (Codex re-check R1-2, R2-4): only the files holdLock puts there (CLAIM_FILE)
// are removed, and anything else in it keeps the folder.
//
// Codex re-check 3 S1-4, S2-3. Invariant: nothing in a lock folder is removed unless every entry in it is a plain file
// izzy-ds itself puts there (CLAIM_FILE; in a per-user lock also the record the lock guards, staged there) and its
// owner.json, when there, is izzy-ds's owner record; and the folder is still the one first looked at (dev/ino) before each
// removal. Anything else keeps the whole folder untouched, so a team's file under a lock-shaped name is never lost.
//
// Codex re-check 4 T2-3. Invariant: in a checkout claim's folder (`shared`, in the repository), a file is removed only
// when the folder's owner.json is izzy-ds's own owner record, naming the very owner the caller judged (this run's own
// on release, a dead one on a sweep), or, with none, the folder holds only a piece of the owner record for the pid its
// name carries (a run stopped while writing it): a name's pid alone is never evidence enough to delete a file there. `seen`: the folder's identity as the caller judged it (the sweep's
// lstat), carried through so the removal acts only on that folder.
async function removeLockFolder(dir: string, shared = false, seen?: { dev: number; ino: number }, judged?: LockOwner): Promise<void> {
  const first = await lstat(dir).catch(() => null);
  if (!first?.isDirectory()) return;
  if (seen !== undefined && (first.dev !== seen.dev || first.ino !== seen.ino)) return;
  const still = async () => {
    const now = await lstat(dir).catch(() => null);
    return now !== null && now.isDirectory() && now.dev === first.dev && now.ino === first.ino;
  };
  const names = await readdir(dir);
  const base = path.basename(dir);
  const guarded = base.indexOf('.lock') > 0 ? base.slice(0, base.indexOf('.lock')) : null; // `<record>.lock…`
  for (const name of names) {
    if (!(CLAIM_FILE(name) || (!shared && name === guarded))) return;
    if (!(await lstat(path.join(dir, name)).catch(() => null))?.isFile()) return;
  }
  const record = await ownerRecord(dir);
  if (record.kind === 'invalid') return;
  if (shared && names.length > 0) {
    if (record.kind === 'owner') {
      if (judged !== undefined && (record.owner.pid !== judged.pid || record.owner.host !== judged.host || (judged.startedAt !== '' && record.owner.startedAt !== judged.startedAt))) return;
    } else {
      // no owner record: a run stopped while writing it leaves only writeFileSafe's temp file for it, holding a piece of
      // that record for the pid the folder's name carries; any other content is not izzy-ds's
      if (judged === undefined) return;
      for (const name of names) if (!(await partialOwnerRecord(dir, name, judged.pid))) return;
    }
  }
  for (const name of names) {
    if (!(await still())) return;
    await removeFileSafe(dir, name);
  }
  if (await still()) await rmdir(dir);
}

// The leftovers of runs killed before their lock folder was renamed into place (or after it was renamed away): a
// `<lock>.tmp-*` folder whose recorded owner's process is gone (its owner.json, else the pid its name carries), or with
// no owner at all and older than 10 minutes. A live owner's
// folder stays, whatever its age. A symlink at such a name is unlinked itself, never followed (round 2, M-2).
// `shared` (the checkout claim, in the repository; Codex re-check R1-2, R2-4): only an entry holdLock could have made is
// a leftover: a folder of this uid's (any, as root) whose whole name is one lockTemp or releasedName gives, so it carries
// the pid of the run that made it and is removed only once that process is gone; never by age, never a symlink, a file
// or another name (a team's `.izzy-ds/apply.lock.tmp-notes` stays), and only the files holdLock puts in it.
async function sweepLockLeftovers(stateDir: string, lock: string, shared?: { uid: number | undefined }): Promise<void> {
  const base = path.basename(lock);
  const prefix = `${base}.tmp-`;
  for (const name of await readdir(stateDir).catch(() => [] as string[])) {
    if (!name.startsWith(prefix)) continue;
    const entry = path.join(stateDir, name);
    const st = await lstat(entry).catch(() => null);
    if (shared !== undefined) {
      const rest = name.slice(base.length);
      const made = /^\.tmp-[1-9][0-9]*-[0-9a-f]{8}-[0-9a-f]{16}$/.test(rest) || /^\.tmp-[1-9][0-9]*-[0-9a-f]{16}-released$/.test(rest);
      if (!made || !st?.isDirectory()) continue;
      if (shared.uid !== undefined && !runsAsRoot(shared.uid) && st.uid !== shared.uid) continue;
      const owner = await tempOwner(entry);
      if (owner !== null && ownerGone(owner)) await removeLockFolder(entry, true, st, owner).catch(() => undefined);
      continue;
    }
    if (st?.isSymbolicLink()) {
      await unlink(entry).catch(() => undefined);
      continue;
    }
    if (!st?.isDirectory()) continue;
    const owner = await tempOwner(entry);
    if (owner !== null ? ownerGone(owner) : Date.now() - st.mtimeMs > OWNERLESS_STALE_MS) await removeLockFolder(entry, false, st).catch(() => undefined);
  }
}

// `uid`: who owns the lock folder (the checkout claim tells another user's from this run's by it, A1-2).
type LockState = { kind: 'gone' } | { kind: 'owned'; owner: LockOwner; id: string; uid: number } | { kind: 'ownerless'; uid: number };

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
    const uid = Number(after.uid);
    return owner === null ? { kind: 'ownerless', uid } : { kind: 'owned', owner, id: `${after.dev}:${after.ino}:${after.ctimeNs}`, uid };
  }
}

const ownerlessError = (lock: string, what: string) =>
  new PlanError('user-dir', `${lock} has no owner record; if no izzy-ds ${what} is running, delete it and re-run`);

// Releases a lock this run holds (round 3): renamed away to `<lock>.tmp-<pid>-<hex>-released` first, owner record
// inside, so the lock's name never holds a folder without one; only then are the record and the folder deleted. The
// released name is random and checked with lstat first, so nothing planted is ever renamed onto (round 3, row 8).
// A rename that fails is tried again (review of #282): what the lock guarded is saved by then, and a lock this live run left
// behind would hold up its own next save until that one gives up. Only while the folder at the name is still the one released;
// one that can't be looked at isn't known to be gone, so the release fails with the rename's error. The last try is looked at too.
async function releaseLock(lock: string, shared = false): Promise<void> {
  const held = await lstat(lock, { bigint: true }).catch(() => null);
  if (!held?.isDirectory()) return; // not there any more
  for (let left = RELEASE_RETRIES; ; left--) {
    let away = releasedName(lock);
    while ((await lstat(away).catch(() => null)) !== null) away = releasedName(lock); // never onto an entry that exists
    try {
      await renameRetrying(lock, away);
      return await removeLockFolder(away, shared).catch(() => undefined); // a leftover is swept once this pid is gone
    } catch (e) {
      if (left > 0) await sleep(RELEASE_PAUSE_MS);
      const now = await lstat(lock, { bigint: true }).catch((x: unknown) => {
        if (codeOf(x) === 'ENOENT') return null;
        throw e;
      });
      if (now === null || now.dev !== held.dev || now.ino !== held.ino) return; // it went after all
      if (left === 0) throw e;
    }
  }
}

// Moves a dead holder's lock away (one rename, so no run ever sees it half removed), then removes it. Called only under
// the lock's takeover lock (takeOver), so no other run moves it at the same time (round 3, row 7).
// A rename that fails while the lock is still the folder judged dead (renameRetrying's retries spent: a Windows sharing
// violation that lasts) ends the run naming the lock (Codex review A1-12): only a lock that is gone, or another folder
// now, counts as moved by someone else.
async function moveLockAway(lock: string, judged: string, what: string, shared = false): Promise<void> {
  if (!(await lstat(lock).catch(() => null))?.isDirectory()) return; // gone (a symlink was refused before)
  const away = lockTemp(lock);
  try {
    await renameRetrying(lock, away);
  } catch (e) {
    const now = await readLockState(lock).catch(() => null);
    if (now !== null && now.kind === 'owned' && now.id === judged) {
      throw new PlanError('locked', `${lock} was left by a stopped run but can't be moved away (${codeOf(e) || (e as Error).message}); if no izzy-ds ${what} is running, delete it and re-run`);
    }
    return; // gone, or another folder there now: the next read decides
  }
  await removeLockFolder(away, shared).catch(() => undefined); // a leftover is swept once its recorded owner is gone
}

// Issue #300: a takeover lock whose own run was killed. The proof that it is dead is every lock's (ownerGone: made on this
// host, its process gone), but no lock is above it, so two runs can judge the same one dead at once, and the slower one must
// not move the lock the faster one has made at that name since. So it is moved, in one rename, to a name made from its owner
// record: the slower run's rename meets the folder the faster one moved there, and a rename never replaces a folder that
// holds an owner record (as holdLock's own). That folder therefore stays while any run may still act on what it read:
// every run makes its temp folder (lockTemp) before it reads the lock and keeps it until it has the lock or gives up, so with the
// moved folder there, and after that no temp folder of a live run, none is left (sweepMovedTakeovers). A run killed at any
// point of this leaves the dead lock where it was, or at the other name; both are cleared by the next run.
const takeoverOf = (lock: string) => `${lock}.takeover`;
const movedTakeover = (lock: string, o: LockOwner) => `${lock}.dead-${createHash('sha256').update(JSON.stringify([o.pid, o.startedAt, o.host])).digest('hex').slice(0, 16)}`;
async function moveDeadTakeover(lock: string, judged: Extract<LockState, { kind: 'owned' }>, what: string): Promise<void> {
  const away = movedTakeover(lock, judged.owner);
  const still = async () => {
    const now = await readLockState(lock);
    return now.kind === 'owned' && now.id === judged.id;
  };
  const left = (why: string) => new PlanError('locked', `${lock} was left by a stopped run${why}; if no izzy-ds ${what} is running, delete it and re-run`);
  if ((await lstatOrNull(away)) !== null) {
    if (await still()) throw left(` but can't be moved away (${away} is there already)`); // a copy of it put back by hand
    return; // another run moved it: the next read decides
  }
  try {
    await renameRetrying(lock, away);
  } catch (e) {
    if (await still()) throw left(` but can't be moved away (${codeOf(e) || (e as Error).message})`);
  }
}
// null: nothing there; an entry that can't be looked at is an error, never an absent one.
const lstatOrNull = (p: string) =>
  lstat(p).catch((e: unknown) => {
    if (isMissing(e)) return null;
    throw e;
  });
// Before a lock is taken: a dead takeover lock beside it (a run killed once it had moved the lock) is cleared by taking it, its
// temp and released folders go by the rule of every lock's, and what earlier ones were moved to is deleted. Best effort: what
// stays is met, and named, by the run that needs it.
async function clearDeadTakeover(stateDir: string, lock: string, opts: LockOptions): Promise<void> {
  const takeover = takeoverOf(lock);
  try {
    await sweepLockLeftovers(stateDir, takeover, opts.shared === undefined ? undefined : { uid: opts.shared.uid });
    const state = await readLockState(takeover);
    if (state.kind === 'owned' && ownerGone(state.owner)) await holdLock(stateDir, takeover, { ...opts, waitMs: 0, takeover: true }, async () => undefined);
  } catch {
    // left as it was
  }
  await sweepMovedTakeovers(stateDir, takeover, opts.shared);
}
// Whether everything in `dir` is izzy-ds's own there: a regular file, by the names holdLock gives. A folder or a link at such a
// name is somebody's (review 2 of #335).
async function allClaimFiles(dir: string): Promise<boolean> {
  for (const name of await readdir(dir)) if (!CLAIM_FILE(name) || !(await lstat(path.join(dir, name))).isFile()) return false;
  return true;
}
// Only what is known counts (review 1 of #335). Invariant: a moved folder is deleted only when both listings were read, when no
// temp folder holdLock can have made (lockTemp's names, a released one no longer judges anything) is a live run's or unknown,
// and when its name is the one its own owner record gives, that owner dead, with nothing else in it: any other folder at such a
// name is somebody's, and stays where it is. It is renamed to a released name first, so a kill while it is deleted leaves what
// sweepLockLeftovers clears by the rule of every lock's, never a folder at a moved name that must be taken for izzy-ds's.
async function sweepMovedTakeovers(stateDir: string, takeover: string, shared?: { uid: number | undefined }): Promise<void> {
  const base = path.basename(takeover);
  const list = () => readdir(stateDir).catch(() => null);
  const moved = (await list())?.filter((n) => n.startsWith(`${base}.dead-`)) ?? [];
  if (moved.length === 0) return;
  // read after the folders were seen: a run that read the takeover lock before it was moved had its temp folder by then
  const now = await list();
  if (now === null) return;
  for (const name of now) {
    if (!name.startsWith(base) || TEMP_NAME.exec(name)?.index !== base.length) continue;
    const owner = await tempOwner(path.join(stateDir, name));
    if (owner === null || !ownerGone(owner)) return;
  }
  for (const name of moved) {
    const entry = path.join(stateDir, name);
    const st = await lstat(entry).catch(() => null);
    if (!st?.isDirectory()) continue;
    if (shared?.uid !== undefined && !runsAsRoot(shared.uid) && st.uid !== shared.uid) continue;
    const read = await ownerRecord(entry);
    if (read.kind !== 'owner' || entry !== movedTakeover(takeover, read.owner) || !ownerGone(read.owner)) continue;
    const away = releasedName(takeover);
    try {
      if (!(await allClaimFiles(entry))) continue; // somebody put something in it
      const now = await lstat(entry); // still the folder that was judged
      if (now.dev !== st.dev || now.ino !== st.ino) continue;
      await rename(entry, away);
      await removeLockFolder(away, true, st, read.owner);
    } catch {
      // left there, or at the released name: a later run's
    }
  }
}
// A takeover lock that isn't known to be dead: which of the two cases it is, and what to look at before it is deleted by hand.
const takeoverHeld = (owner: LockOwner, lock: string, what: string) =>
  new PlanError(
    'locked',
    owner.host === hostname()
      ? `${lock} belongs to process ${owner.pid} of this machine (started ${owner.startedAt}), which is running: an izzy-ds run that is clearing a stopped run's lock, or, when that ` +
        `izzy-ds run has ended, another program with its number; wait for it to finish, or, if process ${owner.pid} is not an izzy-ds ${what}, delete ${lock} and re-run`
      : `${lock} belongs to an izzy-ds run on another host (${ownerText(owner)}), and izzy-ds can't see from here whether it is still running; wait for it to finish, or, ` +
        `if no izzy-ds ${what} is running on ${owner.host}, delete ${lock} and re-run`,
  );

// Moves a lock whose owner is dead out of the way, one taker at a time (round 3, row 7): under `<lock>.takeover`, made the
// same way as any lock, the lock is read again and moved only while it is still the one judged dead (same owner, same
// folder). Two runs can then never both move it, so no run displaces a live holder that took it meanwhile.
async function takeOver(
  stateDir: string,
  lock: string,
  judged: Extract<LockState, { kind: 'owned' }>,
  opts: LockOptions,
  adopt?: LockOwner,
): Promise<boolean> {
  let adopted = false;
  await holdLock(stateDir, takeoverOf(lock), { ...opts, held: (owner, l) => takeoverHeld(owner, l, opts.what), takeover: true }, async () => {
    const now = await readLockState(lock);
    if (now.kind === 'owned' && now.id === judged.id && now.owner.pid === judged.owner.pid && now.owner.startedAt === judged.owner.startedAt && ownerGone(now.owner)) {
      if (adopt === undefined) {
        await moveLockAway(lock, judged.id, opts.what, opts.shared !== undefined);
        return;
      }
      // T1-4. Invariant: a claim carrying a reservation is never without it: it is taken over by rewriting its owner record
      // in place (one atomic rename of a complete record, the same reservation in it), never moved away and made again, so
      // no stop leaves the claim's name empty or unnamed while the record still holds the digest. The takeover lock is held.
      await writeRecordIn(lock, OWNER_FILE, JSON.stringify(adopt) + '\n', process.platform, 0o644);
      const holder = opts.shared?.holder;
      if (holder != null) {
        const file = path.join(lock, OWNER_FILE);
        if ((await lstat(file)).isSymbolicLink()) throw new PlanError('user-dir', `${file} is a symbolic link; delete it and re-run`);
        await lchown(file, holder.uid, holder.gid);
      }
      adopted = true;
    }
  });
  await sweepMovedTakeovers(stateDir, takeoverOf(lock), opts.shared);
  return adopted;
}

interface LockOptions {
  waitMs: number;
  what: string;
  held: (owner: LockOwner, lock: string) => PlanError;
  takeover?: boolean; // the lock is another lock's takeover lock: a dead one is moved aside (moveDeadTakeover), with no lock above it
  // The checkout claim (A1-2): its folder 0755 and owner record 0644, so every user of the checkout can read who holds
  // it; `uid`, the run's, tells another user's claim, refused with `foreign`; `holder`: as root, who what it makes gets.
  // `reserved` (S1-3): asked before a dead claim carrying a reserving digest is taken over; it throws to refuse, and with
  // none such a claim is never taken over
  shared?: {
    uid: number | undefined;
    holder: { uid: number; gid: number } | null;
    foreign: (lock: string, uid: number, owner: LockOwner | null) => PlanError;
    reserved?: (lock: string, owner: LockOwner & { reserving: string; reservingIn: string }) => Promise<void>;
  };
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
async function holdLock<T>(stateDir: string, lock: string, opts: LockOptions, fn: (lockDir: string) => Promise<T>): Promise<T> {
  await refuseOddLock(lock);
  const shared = opts.shared;
  await sweepLockLeftovers(stateDir, lock, shared === undefined ? undefined : { uid: shared.uid });
  if (opts.takeover !== true) await clearDeadTakeover(stateDir, lock, opts);
  const temp = lockTemp(lock);
  await mkdir(temp, { mode: shared === undefined ? 0o700 : 0o755 });
  const deadline = Date.now() + opts.waitMs;
  let takeoverDeadline: number | undefined;
  let adoptedInPlace = false;
  try {
    if (shared !== undefined && process.platform !== 'win32') await chmod(temp, 0o755); // whatever the umask: every user of the checkout reads its holder
    const ownStartedAt = new Date().toISOString();
    await writeRecordIn(temp, OWNER_FILE, JSON.stringify({ pid: process.pid, startedAt: ownStartedAt, host: hostname() }) + '\n', process.platform, shared === undefined ? 0o600 : 0o644);
    if (shared?.holder != null) {
      // root's claim gets the owner of the folder that holds it (as apply.ts's ownLikeFolder does), never through a link
      for (const p of [path.join(temp, OWNER_FILE), temp]) {
        if ((await lstat(p)).isSymbolicLink()) throw new PlanError('user-dir', `${p} is a symbolic link; delete it and re-run`);
        await lchown(p, shared.holder.uid, shared.holder.gid);
      }
    }
    for (let attempt = 0; ; attempt++) {
      // read before every rename: on POSIX a rename replaces an empty folder, so a planted one must never be reached
      const state = await readLockState(lock);
      // another user's claim (A1-2): live or not, this run neither takes it over nor names a chown or a delete of it; only
      // root may take over one whose process is gone
      if (state.kind !== 'gone' && shared?.uid !== undefined && state.uid !== shared.uid) {
        const owner = state.kind === 'owned' ? state.owner : null;
        if (!(owner !== null && runsAsRoot(shared.uid) && ownerGone(owner))) throw shared.foreign(lock, state.uid, owner);
      }
      if (state.kind === 'ownerless') throw ownerlessError(lock, opts.what); // planted or corrupt: never taken over
      if (state.kind === 'owned') {
        if (ownerGone(state.owner)) {
          // every takeover of this run within one deadline (A1-12): a lock that stays put is named, never retried for ever
          // S1-3: a dead claim carrying the digest its begin was reserving is the only sign of that transaction in the
          // checkout; it is taken over only by a run the caller lets finish it (`reserved`), never released unread
          let reservation: { reserving: string; reservingIn: string } | undefined;
          if (shared !== undefined && state.owner.reserving !== undefined && state.owner.reservingIn !== undefined) {
            const { reserving, reservingIn } = state.owner;
            reservation = { reserving, reservingIn };
            if (shared.reserved === undefined) throw new PlanError('pending', `${lock} was left by an apply stopped while it began transaction ${reserving}`);
            await shared.reserved(lock, { ...state.owner, reserving, reservingIn });
          }
          takeoverDeadline ??= Date.now() + TAKEOVER_MS;
          if (Date.now() >= takeoverDeadline) {
            throw new PlanError('locked', `${lock} was left by a stopped run and is still there after ${TAKEOVER_MS / 1000} s of takeovers; if no izzy-ds ${opts.what} is running, delete it and re-run`);
          }
          // issue #300: a crash inside a takeover is the only way to leave one of these; no lock is above it to take it under
          if (opts.takeover === true) {
            await moveDeadTakeover(lock, state, opts.what);
            continue;
          }
          const mine: LockOwner | undefined = reservation === undefined ? undefined : { pid: process.pid, startedAt: ownStartedAt, host: hostname(), ...reservation };
          if (await takeOver(stateDir, lock, state, opts, mine)) {
            await removeLockFolder(temp, true).catch(() => undefined); // this run's own folder, no longer needed: the claim is taken in place
            adoptedInPlace = true;
            break;
          }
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
    await removeLockFolder(temp, shared !== undefined).catch(() => undefined);
    throw e;
  }
  try {
    return await fn(lock);
  } finally {
    await releaseLock(lock, shared !== undefined);
  }
}

// ---- the checkout claim (Codex review A1-2) ---------------------------------------------------------------------------

// The per-user apply lock is keyed by the repo, but per user folder: two shells with different XDG_CONFIG_HOME folders took
// two locks for one checkout, and both could read an empty journal before either published `pending`. So withApplyLock also
// holds `.izzy-ds/apply.lock` in the checkout itself, made and released with holdLock like every lock. It is run state:
// git-ignored, and a state path (paths.ts), so no plan, artifact or check ever lists it.
const CLAIM_NAME = path.posix.basename(APPLY_CLAIM_PATH);
const STATE_NAME = path.posix.dirname(APPLY_CLAIM_PATH);
// `name` in the folder `dir` is the claim, or one of its temp, released or takeover siblings.
/** True for the checkout claim `.izzy-ds/apply.lock` or one of its siblings (`apply.lock.*`), as `name` in folder `dir`. */
export const isClaimEntry = (dir: string, name: string): boolean => path.basename(dir) === STATE_NAME && (name === CLAIM_NAME || name.startsWith(`${CLAIM_NAME}.`));

// Another user's claim: never taken over by this run, and its way out never names a chown or a delete of that user's state.
const claimForeign = (lock: string, uid: number, owner: LockOwner | null) =>
  new PlanError(
    'locked',
    `${lock} is held by another user's izzy-ds run (uid ${uid}${owner === null ? '' : `, ${ownerText(owner)}`}); one apply runs in a checkout at a time, ` +
      `so wait for it to finish. If that run has stopped, the next izzy-ds run of uid ${uid} in this checkout, or one as root, takes its claim over`,
  );

// The checkout's `.izzy-ds`, made through safe-fs when it is missing (a first plan publication); null when a link or a
// non-folder is there, which is never followed. As root, one it makes gets the checkout's owner, and `holder` is who the
// claim gets.
async function checkoutState(realRoot: string, uid: number | undefined): Promise<{ dir: string; holder: { uid: number; gid: number } | null } | null> {
  const dir = path.join(realRoot, STATE_NAME);
  let st = await lstat(dir).catch(() => null);
  if (st === null) {
    try {
      await mkdirSafe(realRoot, STATE_NAME);
      const top = await lstat(realRoot);
      if (uid !== undefined && runsAsRoot(uid) && top.uid !== 0 && process.platform !== 'win32') await lchown(dir, top.uid, top.gid);
    } catch (e) {
      if (codeOf(e) !== 'EEXIST') throw e;
    }
    st = await lstat(dir);
  }
  if (!st.isDirectory()) return null;
  const holder = uid !== undefined && runsAsRoot(uid) && st.uid !== 0 && process.platform !== 'win32' ? { uid: st.uid, gid: st.gid } : null;
  return { dir, holder };
}

// Holds the checkout claim around `fn` (A1-2): refused at once while a live run holds it, a dead one of this user's taken
// over. A `.izzy-ds` that is a link or not a folder holds no claim and is never made into or read through: the run's own
// check refuses it first thing, with its way out (apply.ts's assertStateFilesReal: restore the folder, then --rollback),
// and nothing is read or written through `.izzy-ds` before it.
async function withCheckoutClaim<T>(realRoot: string, uid: number | undefined, fn: () => Promise<T>, reserved?: ClaimReserved): Promise<T> {
  const state = await checkoutState(realRoot, uid);
  if (state === null) return fn();
  const { dir, holder } = state;
  return holdLock(dir, path.join(dir, CLAIM_NAME), { waitMs: 0, what: 'apply', held: applyHeld, shared: { uid, holder, foreign: claimForeign, reserved } }, async (lock) => {
    const owner = await lockOwner(lock);
    if (owner !== null) heldClaims.set(realRoot, { lock, owner, holder });
    try {
      return await fn();
    } finally {
      heldClaims.delete(realRoot);
    }
  });
}

/** What withApplyLock asks before it takes over a dead checkout claim that carries a reserving digest (S1-3). */
export type ClaimReserved = (lock: string, owner: ClaimOwner & { reserving: string; reservingIn: string }) => Promise<void>;
// The checkout claims this process holds, by the repo's real path: the folder, the owner record holdLock wrote, and, as
// root, who what it writes there gets.
const heldClaims = new Map<string, { lock: string; owner: LockOwner; holder: { uid: number; gid: number } | null }>();

/**
 * Codex re-check 3, S1-3: records in the checkout claim this process holds for `realRoot` the digest of the transaction a
 * begin is reserving and the real path of the per-user folder it records it in (null: none any more), by rewriting its owner record with the same pid, start and host (0644, as
 * holdLock writes it; as root, given the claim's holder, never through a link). A begin sets it before its first per-user
 * record write and clears it once its staging folder exists, so between the two a dead claim still names the
 * transaction to a run with another per-user folder. No claim held (a `.izzy-ds` that holds none): nothing to record.
 */
export async function setClaimReserving(realRoot: string, reserving: { digest: string; stateDir: string } | null): Promise<void> {
  const held = heldClaims.get(realRoot);
  if (held === undefined) return;
  if (reserving !== null && (!RESERVING.test(reserving.digest) || !path.isAbsolute(reserving.stateDir))) throw new RangeError(`not a plan digest and a per-user folder: ${JSON.stringify(reserving)}`);
  const { reserving: _was, reservingIn: _in, ...base } = held.owner;
  const owner: LockOwner = reserving === null ? base : { ...base, reserving: reserving.digest, reservingIn: reserving.stateDir };
  await writeRecordIn(held.lock, OWNER_FILE, JSON.stringify(owner) + '\n', process.platform, 0o644);
  if (held.holder !== null) {
    const file = path.join(held.lock, OWNER_FILE);
    if ((await lstat(file)).isSymbolicLink()) throw new PlanError('user-dir', `${file} is a symbolic link; delete it and re-run`);
    await lchown(file, held.holder.uid, held.holder.gid);
  }
  held.owner = owner;
}

/**
 * Throws PlanError('locked') while an izzy-ds apply or rollback holds the repo's lock (withApplyLock): this user's lock in
 * the per-user folder, or the checkout's claim (`.izzy-ds/apply.lock`, A1-2), whoever's per-user folder took it.
 * finalizePlan calls it, so a plan is never made from a part-applied tree. A lock whose process is gone doesn't count; one
 * with no owner record, or a symlink or file at the lock path, is PlanError('user-dir'); another user's claim is
 * PlanError('locked'), naming that uid. Reads only.
 */
export async function assertNotApplying(realRoot: string, env: NodeJS.ProcessEnv = process.env, uid: number | undefined = process.getuid?.()): Promise<void> {
  const state = (await lstat(path.join(realRoot, STATE_NAME)).catch(() => null))?.isDirectory() === true ? path.join(realRoot, STATE_NAME, CLAIM_NAME) : null;
  let lock: string | null;
  try {
    lock = applyLockPath(realRoot, env);
  } catch {
    lock = null; // no per-user folder can be located, so no apply could hold a lock there
  }
  for (const at of [lock, state]) {
    if (at === null) continue;
    const found = await readLockState(at);
    if (found.kind === 'gone') continue;
    if (at === state && uid !== undefined && found.uid !== uid) {
      const owner = found.kind === 'owned' ? found.owner : null;
      if (owner !== null && runsAsRoot(uid) && ownerGone(owner)) continue; // root takes a dead one over
      throw claimForeign(at, found.uid, owner);
    }
    if (found.kind === 'ownerless') throw ownerlessError(at, 'apply');
    if (!ownerGone(found.owner)) throw applyHeld(found.owner, at);
  }
}

/**
 * Runs `fn` holding the apply lock of the repo at `realRoot` (Task 3 review I-4), with holdLock: while a live process
 * holds it, this refuses at once with PlanError('locked'), so two applies never interleave. Inside it, the run also holds
 * the checkout's claim, `.izzy-ds/apply.lock` (Codex review A1-2), so runs with different per-user folders never do
 * either; it is released before the per-user lock, on every path. `uid`: the run's (a test passes another, standing in
 * for a user who doesn't own the claim). `reserved` (Codex re-check 3, S1-3): asked before a dead claim that carries the
 * digest its begin was reserving (setClaimReserving) is taken over; it throws to refuse, naming the way out, and without
 * it such a claim is never taken over.
 */
export async function withApplyLock<T>(
  realRoot: string,
  env: NodeJS.ProcessEnv,
  fn: () => Promise<T>,
  uid: number | undefined = process.getuid?.(),
  reserved?: ClaimReserved,
): Promise<T> {
  await assertStateDirOutside(realRoot, env);
  const stateDir = await ensureUserStateDir(env);
  return holdLock(stateDir, applyLockPath(realRoot, env), { waitMs: 0, what: 'apply', held: applyHeld }, () => withCheckoutClaim(realRoot, uid, fn, reserved));
}

// `dir` as it resolves: the real path of its nearest existing folder, with the parts below it that don't exist yet.
async function resolvedAsFar(dir: string): Promise<string> {
  const missing: string[] = [];
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    try {
      return path.join(await realpath(at), ...missing.reverse());
    } catch (e) {
      if (!isMissing(e) || path.dirname(at) === at) throw e;
      missing.push(path.basename(at));
    }
  }
}
// The nearest folder at or above `realRoot` holding a `.git` entry (a folder, or a worktree's or submodule's file): the
// work tree's top, found without running git, so a run whose git can't start still gets this check first.
async function gitTopOf(realRoot: string): Promise<string | null> {
  for (let at = realRoot; ; at = path.dirname(at)) {
    if ((await lstat(path.join(at, '.git')).catch(() => null)) !== null) return at;
    if (path.dirname(at) === at) return null;
  }
}
const within = (top: string, p: string) => {
  const rel = path.relative(top, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
// The git dir a `.git` file names (`gitdir: <path>`, relative to the folder holding it), as it resolves; null when `.git`
// at `top` is a folder, or a file that doesn't read as one (a gitfile is one short line: 4 KiB is far past any).
async function gitFileTarget(top: string): Promise<string | null> {
  if (!(await lstat(path.join(top, '.git')).catch(() => null))?.isFile()) return null;
  const read = await readTextCapped(top, '.git', 4096).catch(() => null);
  const m = read === null || read.tooLarge ? null : /^gitdir: *(.+?)\s*$/m.exec(read.text);
  if (m === null) return null;
  const target = path.resolve(top, m[1]!);
  return realpath(target).catch(() => target);
}
// Every checkout that holds `realRoot` (Codex re-check R1-4): the nearest work tree (gitTopOf), then, while that one's
// `.git` is a file (a submodule, or a linked worktree) whose git dir lies inside the `.git` folder of a folder above it
// (the superproject's `.git/modules/…`, a main checkout's `.git/worktrees/…`), that folder too, and so on up. A folder
// above that merely holds an unrelated repository (a dotfiles repo at HOME) isn't one: nothing links the checkout to it.
//
// Codex re-check 3 S1-2. Invariant: a folder above encloses the checkout when the checkout's git dir lies inside that
// folder's own git administration dir, however that folder holds it: a `.git` folder, or a `.git` file naming it (a
// superproject made with `git init --separate-git-dir`, whose submodules live in `<its git dir>/modules/…`; a main
// checkout that is itself a linked worktree or submodule). Both are compared as real paths.
export async function enclosingCheckouts(realRoot: string): Promise<string[]> {
  const tops: string[] = [];
  let at = await gitTopOf(realRoot);
  while (at !== null && !tops.includes(at)) {
    tops.push(at);
    const target = await gitFileTarget(at);
    if (target === null) break;
    // a linked worktree names its main checkout's git dir in `<its git dir>/commondir`: a `.git` folder's checkout is the
    // main one, wherever it lies (beside the worktree as much as around it)
    // T1-8. Invariant: every folder above the checkout that is a work tree sharing its git common dir counts, the nearest
    // first (a linked worktree nested in another linked worktree of the repo is enclosed by that one, which in turn
    // reaches the main checkout); the main checkout is the fallback when none of them lies above.
    const common = await commonDirOf(target);
    let outer: string | null = null;
    for (let up = path.dirname(at); ; up = path.dirname(up)) {
      const admin = await gitAdminDir(up);
      if (admin !== null && (within(admin, target) || (common !== null && (await commonDirOf(admin)) === common))) {
        outer = up;
        break;
      }
      if (path.dirname(up) === up) break;
    }
    outer ??= await mainCheckoutOf(target);
    at = outer;
  }
  return tops;
}
// The git common dir of `gitDir`, as a real path: the folder its `commondir` file names (a linked worktree's), else
// `gitDir` itself (a main checkout's `.git` folder); null when it doesn't resolve.
async function commonDirOf(gitDir: string): Promise<string | null> {
  const read = await readTextCapped(gitDir, 'commondir', 4096).catch(() => null);
  const named = read === null || read.tooLarge ? '' : read.text.trim();
  return realpath(named === '' ? gitDir : path.resolve(gitDir, named)).catch(() => null);
}
// The main checkout of the linked worktree whose git dir is `gitDir`: the folder holding the `.git` folder its
// `commondir` file names, when that folder holds it; null for any other git dir (a submodule's, or a main checkout made
// with --separate-git-dir, whose folder the common dir doesn't record: the walk up still finds one around it).
async function mainCheckoutOf(gitDir: string): Promise<string | null> {
  const read = await readTextCapped(gitDir, 'commondir', 4096).catch(() => null);
  const named = read === null || read.tooLarge ? '' : read.text.trim();
  if (named === '') return null;
  const common = await realpath(path.resolve(gitDir, named)).catch(() => null);
  if (common === null || path.basename(common) !== '.git') return null;
  const main = path.dirname(common);
  return (await gitAdminDir(main)) === common ? main : null;
}
// The git administration dir of the checkout at `top`, as a real path: its `.git` folder, or the dir its `.git` file
// names; null when `top` holds neither.
async function gitAdminDir(top: string): Promise<string | null> {
  const st = await lstat(path.join(top, '.git')).catch(() => null);
  if (st === null) return null;
  if (st.isDirectory()) return realpath(path.join(top, '.git')).catch(() => path.join(top, '.git'));
  return gitFileTarget(top);
}

/**
 * Throws PlanError('user-dir') when the per-user folder (userStateDir(env)), as written or as it resolves, lies inside
 * the checkout at `realRoot`: the project folder, the git work tree it is in (Codex review A1-3), or any checkout that
 * work tree's `.git` file links it into (a submodule's superproject, a linked worktree's main checkout; R1-4). A CI job whose HOME or
 * XDG_CONFIG_HOME is a folder of the checkout would otherwise let the repository's own files stand in for the records
 * that vouch for a plan or a transaction. Asked before any such record is read or made: withApplyLock, and the plan
 * records' readers and writer (consent.ts).
 */
export async function assertStateDirOutside(realRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const dir = userStateDir(env);
  const tops = [realRoot, ...(await enclosingCheckouts(realRoot))];
  const seen = [path.resolve(dir), await resolvedAsFar(dir)];
  for (const t of tops) {
    if (seen.some((p) => within(t, p))) {
      throw new PlanError('user-dir', `izzy-ds's per-user folder ${dir} is inside the checkout ${t}, where the repository's own files could stand in for its records; run izzy-ds with XDG_CONFIG_HOME set to a folder outside it`);
    }
  }
}
