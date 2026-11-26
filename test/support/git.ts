// Test-only git helpers. Every repo, file, branch, commit message and identity they create is a test input.
import { execFileSync } from 'node:child_process';
import { vi } from 'vitest';

/**
 * Makes every git this process starts ignore the user's global and system config and any GIT_* variable a hook may
 * have set, so a temp repo behaves the same on every machine. Undo with vi.unstubAllEnvs().
 */
export function isolateGit(): void {
  for (const key of Object.keys(process.env)) if (key.startsWith('GIT_')) vi.stubEnv(key, undefined);
  vi.stubEnv('GIT_CONFIG_GLOBAL', '/dev/null');
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1');
  // no detached auto-maintenance after a commit: git 2.56 starts one that creates and removes .git/objects/maintenance.lock
  // while a test walks the repository, and outlives the test
  vi.stubEnv('GIT_CONFIG_COUNT', '2');
  vi.stubEnv('GIT_CONFIG_KEY_0', 'maintenance.auto');
  vi.stubEnv('GIT_CONFIG_VALUE_0', 'false');
  vi.stubEnv('GIT_CONFIG_KEY_1', 'gc.auto');
  vi.stubEnv('GIT_CONFIG_VALUE_1', '0');
}

/** Runs git in `cwd` with a test identity (never the global one) and returns its stdout. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=test@example.invalid', '-c', 'user.name=Test', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** `git init` on branch main, then one commit of every file already in `root`. */
export function initRepo(root: string): void {
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'init');
}
