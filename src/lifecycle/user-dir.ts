// The per-user izzy-ds directory, outside every repo (spec §9.6). Task 17's trust file and Task 3's per-user record of
// pending apply transactions sit side by side in it, so repo content alone can never vouch for either.
import path from 'node:path';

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
