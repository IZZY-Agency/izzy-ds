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

  // W1 Next.js run (M1): neither command existed, so their guidance was unreachable.
  it('exits 2 from izzy-ds init and izzy-ds scan with the web adapter\'s not-built message', () => {
    const guide = 'set the project up by hand (https://github.com/IZZY-Agency/izzy-ds/blob/main/docs/guides/web-w1-setup.md)';
    const init = run('init');
    expect(init.status).toBe(2);
    expect(init.stderr).toBe(`izzy-ds init: the web install steps aren't built yet (Plan 4 Task 15); ${guide}\n`);
    const scan = run('scan');
    expect(scan.status).toBe(2);
    expect(scan.stderr).toBe(`izzy-ds scan: the web adoption scan isn't built yet (Plan 4 Task 14); ${guide}\n`);
    expect(run('--help').stdout).toMatch(/^\s+init\b.*$/m);
  });

  it('exits 0 for --version and --help', () => {
    const v = run('--version');
    expect(v.status).toBe(0);
    expect(v.stdout).toBe('0.0.0\n');
    expect(run('--help').status).toBe(0);
  });
});
