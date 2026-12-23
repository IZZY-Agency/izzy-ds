// Codex re-check 3 S1-5. Invariant under test: the runner never finds a program, nor keeps a PATH entry, inside any
// checkout that holds the repo it runs for: its own work tree and every checkout its `.git` file links it into. Checked
// over real git layouts: a linked worktree nested in its main checkout, one beside it, and a submodule of a superproject
// made with --separate-git-dir. A program of the same name outside every checkout must be the one that runs.
// Every repo, folder and script here is a test input.
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRunner } from '../../src/lifecycle/plan/run.js';
import { git, isolateGit } from '../support/git.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

beforeEach(() => isolateGit());
afterEach(() => vi.unstubAllEnvs());

function repo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(dir, 'README.md'), 'test input\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
}
// a script `izzy-c3a-tool` in `dir` that says where it is
function tool(dir: string, says: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'izzy-c3a-tool'), `#!/bin/sh\necho ${says} >&2\n`);
  chmodSync(path.join(dir, 'izzy-c3a-tool'), 0o755);
  return dir;
}

// each layout: where the project is, and the enclosing checkout a planted program sits in
const LAYOUTS: [string, (base: string) => { project: string; enclosing: string }][] = [
  ['a linked worktree nested in its main checkout', (base) => {
    const main = path.join(base, 'main');
    repo(main);
    git(main, 'worktree', 'add', '-q', '-b', 'side', path.join(main, 'wt', 'side'));
    return { project: path.join(main, 'wt', 'side'), enclosing: main };
  }],
  ['a linked worktree beside its main checkout', (base) => {
    const main = path.join(base, 'main');
    repo(main);
    git(main, 'worktree', 'add', '-q', '-b', 'side', path.join(base, 'side'));
    return { project: path.join(base, 'side'), enclosing: main };
  }],
  ['a submodule of a separate-git-dir superproject', (base) => {
    const source = path.join(base, 'source');
    repo(source);
    mkdirSync(path.join(base, 'admin'));
    git(base, 'init', '-q', '-b', 'main', '--separate-git-dir', path.join(base, 'admin', 'super.git'), path.join(base, 'super'));
    const top = path.join(base, 'super');
    writeFileSync(path.join(top, 'README.md'), 'test input\n');
    git(top, 'add', '-A');
    git(top, 'commit', '-q', '-m', 'init');
    git(top, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source, 'libs/ds');
    return { project: path.join(top, 'libs', 'ds'), enclosing: top };
  }],
];

describe.skipIf(process.platform === 'win32')('no program from a checkout that holds the repo (S1-5)', { timeout: limit(60_000) }, () => {
  for (const [name, layout] of LAYOUTS) {
    it(`${name}: the program outside every checkout runs`, async () => {
      const base = realpathSync.native(tempDir('izzy-ds-c3a-anchor-'));
      const { project, enclosing } = layout(base);
      const planted = tool(path.join(enclosing, 'tools', 'bin'), 'planted');
      const outside = tool(path.join(base, 'global-bin'), 'outside');
      vi.stubEnv('PATH', [planted, outside, process.env.PATH ?? ''].join(path.delimiter));
      expect(await createRunner()(['izzy-c3a-tool'], { cwd: project, repo: project })).toEqual({ code: 0, stderr: 'outside\n' });
      // a PATH entry outside that links into the enclosing checkout is skipped by its real path too
      const linked = path.join(base, 'linked-bin');
      mkdirSync(linked);
      symlinkSync(path.join(planted, 'izzy-c3a-tool'), path.join(linked, 'izzy-c3a-tool'));
      vi.stubEnv('PATH', [linked, outside].join(path.delimiter));
      expect(await createRunner()(['izzy-c3a-tool'], { cwd: project, repo: project })).toEqual({ code: 0, stderr: 'outside\n' });
    });
  }
});
