// A test helper: makes git refuse every repo as of dubious ownership, as it does a checkout another user owns (a CI
// container's), whatever the machine's git config says. git's own test switch GIT_TEST_ASSUME_DIFFERENT_OWNER does the
// refusing; a `safe.directory` entry in the global or system config (GitHub's runners and actions/checkout add them,
// even `*`) would lift it, so git reads an empty global config (GIT_CONFIG_GLOBAL) and no system config
// (GIT_CONFIG_NOSYSTEM) meanwhile. The kit's git helper passes the process environment through, so production code
// reads the user's real config; only these variables, set here, change what git sees. Returns the restore.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const VARS = ['GIT_TEST_ASSUME_DIFFERENT_OWNER', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM'] as const;

export function simulateDubiousOwnership(): () => void {
  const saved = VARS.map((name) => [name, process.env[name]] as const);
  const dir = mkdtempSync(path.join(tmpdir(), 'izzy-git-config-'));
  const empty = path.join(dir, 'gitconfig'); // test input: an empty global git config
  writeFileSync(empty, '');
  process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
  process.env.GIT_CONFIG_GLOBAL = empty;
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  };
}
