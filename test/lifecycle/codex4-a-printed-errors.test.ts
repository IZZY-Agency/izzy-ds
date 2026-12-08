// Codex re-check 4 T1-9, T3-9. Invariant: every command a planner writes into an init error is rendered as printedCli
// renders it for the reader's folder and the root. Every repo here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { fakeIO } from '../support/repo.js';
import { initRepo, isolateGit } from '../support/git.js';
import { tempDir } from '../helpers/temp.js';

beforeEach(() => isolateGit());
const VERSION = kitVersion();

describe('init errors name their commands as the reader runs them (T3-9)', () => {
  it('a missing token source from another checkout names the root and the neutral form', async () => {
    const base = fs.realpathSync.native(tempDir('izzy-ds-t39-'));
    const b = path.join(base, 'B');
    const a = path.join(base, 'A');
    for (const d of [a, b]) {
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 't', version: '0.0.0' }));
      fs.writeFileSync(path.join(d, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: {} }));
      initRepo(d);
    }
    fs.writeFileSync(path.join(b, 'PRODUCT.md'), '# Product\n');
    // A holds an izzy-ds of the running version, so a bare npx typed in A could run A's
    const pkg = path.join(a, 'node_modules', 'izzy-ds');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'izzy-ds', version: VERSION }));
    const io = fakeIO(b, { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') });
    const code = await initCommand(
      { scaffold: true, role: 'home', locales: 'en', sourceLocale: 'en', a11y: 'AA' },
      io,
      { adapters: [], cwd: a },
    );
    const err = io.stderr.join('');
    expect(code).toBe(2);
    expect(err).toContain('no token source');
    expect(err).toContain(`npx --prefix=/ izzy-ds@${VERSION} --root ${b} init --page`);
    expect(err).not.toContain(`run npx izzy-ds@${VERSION} init`);
  });
});
