// The per-user izzy-ds directory, outside every repo (spec §9.6). Task 17's trust file, Task 3's per-user record of
// pending apply transactions and Task 2's plan record sit side by side in it, so repo content alone can never vouch for
// any of them. This file is on test/repo/hygiene.test.ts's WRITE_ALLOWLIST for ensureUserStateDir's mkdir and chmod.
import { chmod, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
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
 * The per-user record of pending apply transactions, beside Task 17's `trust.json`. Task 3 keys it by the repo's
 * real path; a journal `pending` without a matching record here is reported, never rolled back.
 */
export function pendingRecordPath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const dir = userStateDir(env, platform);
  return (platform ?? process.platform) === 'win32' ? path.win32.join(dir, 'pending.json') : path.posix.join(dir, 'pending.json');
}

/**
 * The per-user record of the plans izzy-ds made on this machine (Task 2, round 8), beside `pending.json`: keyed by the
 * repo's real path, it holds the digests of the plans this user's planning runs wrote. `applyPlan` applies only those.
 */
export function planRecordPath(env?: NodeJS.ProcessEnv, platform?: NodeJS.Platform): string {
  const dir = userStateDir(env, platform);
  return (platform ?? process.platform) === 'win32' ? path.win32.join(dir, 'plans.json') : path.posix.join(dir, 'plans.json');
}
