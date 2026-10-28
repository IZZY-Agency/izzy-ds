import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'tsdown';

// Resolved from this file, not the cwd, so the test passes wherever vitest is started. An absolute config path
// also makes tsdown resolve the config's entry and outDir against the repo root.
const CONFIG = fileURLToPath(new URL('../../tsdown.config.ts', import.meta.url));
const CLI = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));

const run = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });

describe('cli exit codes', () => {
  beforeAll(async () => {
    // Only the CLI config: a full build cleans dist/web while other test files load the stylelint plugin from it.
    await build({ config: CONFIG, filter: 'cli' });
  }, 60_000);

  it('exits 2 with one readable line on an unknown option', () => {
    const r = run('--no-such-option');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("unknown option '--no-such-option'");
    expect(r.stderr).not.toMatch(/^\s+at /m);
  });

  it('exits 0 for --version and --help', () => {
    const v = run('--version');
    expect(v.status).toBe(0);
    expect(v.stdout).toBe('0.0.0\n');
    expect(run('--help').status).toBe(0);
  });
});
