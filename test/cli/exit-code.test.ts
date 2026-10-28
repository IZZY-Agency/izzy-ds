import { spawnSync } from 'node:child_process';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'tsdown';

const run = (...args: string[]) =>
  spawnSync(process.execPath, ['dist/cli/index.js', ...args], { encoding: 'utf8' });

describe('cli exit codes', () => {
  beforeAll(async () => {
    await build({ config: 'tsdown.config.ts' });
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
