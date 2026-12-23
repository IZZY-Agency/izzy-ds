import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { build } from 'tsdown';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { cliAt } from '../lifecycle/helpers/printed.js';
import { limit } from '../helpers/limits.js';
const VERSION = kitVersion(); // the kit's own version, named by the missing-config message

// Resolved from this file, not the cwd, so the test passes wherever vitest is started. An absolute config path
// also makes tsdown resolve the config's entry and outDir against the repo root.
const CONFIG = fileURLToPath(new URL('../../tsdown.config.ts', import.meta.url));
const CLI = fileURLToPath(new URL('../../dist/cli/index.js', import.meta.url));

const run = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
const runIn = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

describe('cli exit codes', () => {
  beforeAll(async () => {
    // Only the CLI config: a full build cleans dist/web while other test files load the stylelint plugin from it.
    await build({ config: CONFIG, filter: 'cli' });
  }, limit(60_000));

  it('exits 2 with one readable line on an unknown option', () => {
    const r = run('--no-such-option');
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("unknown option '--no-such-option'");
    expect(r.stderr).not.toMatch(/^\s+at /m);
  });

  // W1 Next.js run (M1): neither command existed, so their guidance was unreachable. `init` is built now (Plan 3
  // Task 12): in an empty folder (no lockfile) it exits 2 naming the way out.
  // `scan` is gone (Plan 3 Task 13): the adoption scan is `adopt` with no flags, so `izzy-ds scan` is an unknown command.
  it('exits 2 from izzy-ds init without a lockfile, and from izzy-ds scan as an unknown command', () => {
    const empty = tempDir('izzy-init-exit-');
    try {
      const init = runIn(empty, 'init');
      expect(init.status).toBe(2);
      expect(init.stderr).toContain('izzy-ds init: no lockfile found');
      expect(existsSync(path.join(empty, '.izzy-ds'))).toBe(false);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
    const scan = run('scan');
    expect(scan.status).toBe(2);
    expect(scan.stderr).toBe("error: unknown command 'scan'\n");
    expect(run('--help').stdout).toMatch(/^\s+init\b.*$/m);
  });

  // PR #21 review (ruling 2): the commands a plan's hooks, next lines and messages name are registered before they are
  // built. `hook` runs on every agent edit, so it exits 0 and prints nothing; the others exit 2 saying so.
  it('exits 0 silently from the not-built hook, and 2 naming the version from every other not-built command', { timeout: limit(60_000) }, () => { // 15 CLI starts: a hang guard, a shared CI runner takes over 5 s
    for (const args of [['hook', '--agent', 'claude-code', '--source', 'project'], ['hook', '--agent', 'codex'], ['hook']]) {
      const hook = run(...args);
      expect({ args, status: hook.status, stdout: hook.stdout, stderr: hook.stderr }).toEqual({ args, status: 0, stdout: '', stderr: '' });
    }
    for (const name of Object.keys(NOT_BUILT)) { // an empty list is fine: every command is then built
      for (const args of [[name], [name, '--propose', 'x']]) {
        const r = run(...args);
        expect({ args, status: r.status, stderr: r.stderr }).toEqual({ args, status: 2, stderr: `izzy-ds ${name}: this command isn't built yet in izzy-ds ${VERSION}\n` });
      }
    }
  });

  it('exits 0 for --version and --help', () => {
    const v = run('--version');
    expect(v.status).toBe(0);
    expect(v.stdout).toBe(`${kitVersion()}\n`); // the running kit's own version, read from package.json
    expect(run('--help').status).toBe(0);
  });

  // W1 guide final check: every command found its config only in the current folder. The project is the
  // test/fixtures/tokens/basic test input, made a git work tree.
  describe('the project root', () => {
    it('is found from a folder below it (app/src), and --root overrides the walk', async () => {
      const root = realpathSync.native(await copyFixture('basic'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: root });
        const sub = path.join(root, 'app', 'src');
        mkdirSync(sub, { recursive: true });
        const fromSub = runIn(sub, 'build');
        expect([fromSub.status, fromSub.stderr]).toEqual([0, '']);
        expect(fromSub.stdout).toMatch(/^izzy-ds build: wrote \d+ files\n$/);
        expect(existsSync(path.join(root, 'tokens-dist/registry.json'))).toBe(true);
        expect(existsSync(path.join(sub, 'tokens-dist'))).toBe(false);
        const elsewhere = realpathSync.native(tmpdir());
        const overridden = runIn(elsewhere, '--root', root, 'build');
        expect([overridden.status, overridden.stderr]).toEqual([0, '']);
        const after = runIn(elsewhere, 'build', '--root', root);
        expect([after.status, after.stderr]).toEqual([0, '']);
        const check = runIn(sub, 'check', '--stage', 'freshness');
        expect([check.status, check.stderr]).toEqual([0, '']);
        expect(check.stdout).toMatch(/→ exit 0\n$/);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }, 120_000);

    // PR #15: with no config on the walk, build and check printed the file-level error's field, `(file): `, before it
    it('names the folders it searched, with no field before the message, when there is no config', () => {
      const repo = realpathSync.native(tempDir('izzy-ds-no-config-'));
      execFileSync('git', ['init', '-q'], { cwd: repo });
      const sub = path.join(repo, 'app', 'src');
      mkdirSync(sub, { recursive: true });
      const message = `.izzy-ds/config.json not found (searched ${sub}, ${path.join(repo, 'app')}, ${repo}); set the project up with ${cliAt(sub)} init`;
      const build = runIn(sub, 'build');
      expect([build.status, build.stdout, build.stderr]).toEqual([2, '', `izzy-ds build: ${message}\n`]);
      const check = runIn(sub, 'check', '--stage', 'freshness');
      expect([check.status, check.stdout, check.stderr]).toEqual([2, '', `${message}\n`]);
    });
  });
});
