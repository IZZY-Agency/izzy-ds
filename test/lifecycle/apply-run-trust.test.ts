import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
import { childEnv } from '../../src/lifecycle/plan/run.js';
import { PlanError, type ApplyStep } from '../../src/lifecycle/plan/types.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { readTree } from './helpers/tree.js';

// Security review I-2 and M-3. The tool-trust ruling: a project's installed node_modules and its package-manager config
// are trusted like its own build, but content committed under node_modules is not, so izzy-ds never runs a package it
// would resolve from there. Every repo, package and command below is a test input.
const IMPECCABLE_COMMAND = ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude', '--scope=project'];
const IMPECCABLE: ApplyStep = { kind: 'run', command: IMPECCABLE_COMMAND, description: 'install impeccable' };
const git = (root: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=izzy-ds test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'ignore' });
// a package that, run, would leave a marker: the stand-in for a planted bin
const plantPackage = async (root: string, dir: string, name: string) => {
  await writeRepoFile(root, `${dir}/package.json`, JSON.stringify({ name, version: '4.7.0', bin: { [name]: 'bin.js' } }) + '\n');
  await writeRepoFile(root, `${dir}/bin.js`, "require('node:fs').writeFileSync('planted-ran', 'x');\n");
};

describe('run steps never resolve a package committed under node_modules (I-2)', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
    git(f.root, 'init', '-q');
  });
  afterEach(async () => {
    await dropFixture(f);
  });

  it('refuses npx impeccable@… when node_modules/impeccable is committed, before anything runs or is written', async () => {
    await plantPackage(f.root, 'node_modules/impeccable', 'impeccable');
    git(f.root, 'add', '-f', 'node_modules');
    git(f.root, 'commit', '-q', '-m', 'test input: a committed package');
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' }, IMPECCABLE]));
    const before = await readTree(f.root);
    const run = fakeRunner();
    const err = await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    // round 2, M-4: the message names the tracked path; round 4, row 4: and the way out, check/git.ts untrackCommand
    expect(err).toMatchObject({
      code: 'run',
      message: `node_modules/impeccable/bin.js is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run ${IMPECCABLE_COMMAND.join(' ')}; run the step yourself, or untrack it with git rm -r --cached ':(top)node_modules/impeccable', then delete node_modules/impeccable and reinstall your dependencies`,
    });
    expect(run.calls).toEqual([]);
    expect(existsSync(path.join(f.root, 'planted-ran'))).toBe(false);
    expect(await readTree(f.root)).toEqual(before);
  });

  it('refuses an exact dev install over a committed copy of the tool, under packageDir', async () => {
    await plantPackage(f.root, 'web/node_modules/stylelint', 'stylelint');
    git(f.root, 'add', '-f', 'web/node_modules');
    const step: ApplyStep = { kind: 'run', command: ['npm', '--prefix', 'web', 'install', '--save-dev', '--save-exact', 'stylelint@17.16.0'], description: 'tool' };
    const plan = await planned(f, draft('init', [step], { packageManager: 'npm', packageDir: 'web' }));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({
      code: 'run',
      message:
        "web/node_modules/stylelint/bin.js is committed under node_modules, and every run step executes code reached through node_modules (npm and npx put its .bin on PATH, Node's require walks up to it); izzy-ds won't run npm --prefix web install --save-dev --save-exact stylelint@17.16.0; run the step yourself, or untrack it with git rm -r --cached ':(top)web/node_modules/stylelint', then delete web/node_modules/stylelint and reinstall your dependencies",
    });
  });

  it.skipIf(process.platform === 'win32')('refuses a package reached through a committed node_modules link into tracked files', async () => {
    await plantPackage(f.root, 'vendor/impeccable', 'impeccable');
    await symlink('vendor', path.join(f.root, 'node_modules'));
    git(f.root, 'add', '-f', 'vendor', 'node_modules');
    const plan = await planned(f, draft('init', [IMPECCABLE]));
    await expect(applyPlan(f.root, applyOpts(f, plan))).rejects.toMatchObject({ code: 'run' });
  });

  it('runs it when node_modules/impeccable is installed, not committed', async () => {
    await writeRepoFile(f.root, '.gitignore', 'node_modules/\n');
    await plantPackage(f.root, 'node_modules/impeccable', 'impeccable');
    git(f.root, 'add', '.gitignore');
    const plan = await planned(f, draft('init', [IMPECCABLE]));
    const run = fakeRunner();
    expect((await applyPlan(f.root, applyOpts(f, plan, { runner: run.runner }))).status).toBe('applied');
    expect(run.calls).toEqual([IMPECCABLE_COMMAND]);
  });
});

describe('the confirmation names what run steps execute (I-2)', () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  });
  afterEach(async () => {
    await dropFixture(f);
  });

  it('adds one line naming the commands and the project config they execute', async () => {
    // pre-existing markers around team text make the plan ask
    await writeRepoFile(f.root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.'));
    await planned(
      f,
      draft(
        'init',
        [
          { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' },
          { kind: 'run', command: ['npm', 'install'], description: 'install' },
        ],
        { packageManager: 'npm', kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' } },
      ),
    );
    const io = fakeIO(f.root, f.env);
    let shownBeforeAsking = '';
    const confirm = { isTTY: true, confirm: async () => ((shownBeforeAsking = io.stdout.join('')), 'no') };
    expect(await applyCommand({}, io, { confirm })).toBe(1);
    expect(shownBeforeAsking).toContain(
      "this plan runs npm install; they execute this project's install scripts and package-manager config (.npmrc, .pnpmfile.cjs, .yarnrc.yml)\n",
    );
  });
});

describe('the child environment (M-3)', () => {
  it('on Windows, tells cmd.exe and the shims never to search the working directory for a program', () => {
    const env = childEnv({ Path: 'C:\\Windows', PATHEXT: '.EXE;.CMD' }, ['C:\\Program Files\\nodejs'], 'win32');
    expect(env.NoDefaultCurrentDirectoryInExePath).toBe('1');
    expect(env.Path).toBe('C:\\Program Files\\nodejs');
    expect(env).not.toHaveProperty('PATH');
  });

  it('elsewhere, sets only the filtered PATH', () => {
    const env = childEnv({ PATH: '/repo/bin:/usr/bin', HOME: '/home/u' }, ['/usr/bin'], 'linux');
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/u' });
  });
});
