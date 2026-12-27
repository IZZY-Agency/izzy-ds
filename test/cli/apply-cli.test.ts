// `izzy-ds apply` as the CLI runs it (PR #21 Opus review, fix round 2a): it finds the project root as sync does (the walk
// up to .izzy-ds/config.json, or the global --root), and after a sync plan is applied it names no further apply. The home is
// a real git repository made in a temp folder from labelled test inputs (the basic token fixture and the fixture specs),
// placed inside the consumer so the pin's URL is a relative path: nothing reaches the network.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { remoteGit } from '../../src/check/git.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { syncCommand } from '../../src/cli/commands/sync.js';
import type { CommandIO } from '../../src/cli/command-io.js';
import { projectRoot } from '../../src/cli/project-root.js';
import { CONFIG_PATH, loadConfig } from '../../src/core/config.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH } from '../../src/lifecycle/home/artifact.js';
import type { GitRunner } from '../../src/lifecycle/home/git.js';
import { cliCommand, localCli } from '../../src/lifecycle/package.js';
import { readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { applyStepAt, beginTransaction } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { onlyDeleteArg, onlyWriteArg } from '../../src/lifecycle/plan/run.js';
import { PLAN_PATH, PlanError } from '../../src/lifecycle/plan/types.js';
import { applyOpts, draft, dropFixture, makeFixture, planned } from '../lifecycle/helpers/apply-fixture.js';
import { tempDir } from '../helpers/temp.js';
import { testConfig } from '../support/fixtures.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { cliAt, STORED_CLI } from '../lifecycle/helpers/printed.js';
import { limit } from '../helpers/limits.js';

const HOME_URL = 'vendor/home'; // test input: where the consumer holds its copy of the fixture home
const TAG = 'izzy-ds-home@0.1.0'; // test input
const noTTY = { isTTY: false, confirm: async () => '' };

let homeSrc: string;
let pin: { url: string; ref: string; commit: string; digest: string };

beforeAll(async () => {
  isolateGit();
  try {
    homeSrc = await copyFixture('basic');
    fs.cpSync(path.resolve('test/fixtures/specs'), path.join(homeSrc, 'specs'), { recursive: true });
    git(homeSrc, 'init', '-q', '-b', 'main');
    await runBuild(homeSrc, await loadConfig(homeSrc), generators);
    git(homeSrc, 'add', '-A');
    git(homeSrc, 'commit', '-q', '-m', 'release 0.1.0 (test input)');
    git(homeSrc, 'tag', TAG);
    pin = { url: HOME_URL, ref: TAG, commit: git(homeSrc, 'rev-parse', 'HEAD').trim(), digest: sha256(fs.readFileSync(path.join(homeSrc, ARTIFACT_PATH))) };
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
beforeEach(() => {
  isolateGit();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

// A consumer project at `<top>/<sub>` (test input), pinned to the fixture home; `<top>` is a git work tree.
function consumer(sub: string): { top: string; root: string; env: NodeJS.ProcessEnv } {
  const top = fs.realpathSync.native(tempDir('izzy-ds-apply-cli-'));
  git(top, 'init', '-q');
  const root = path.join(top, sub);
  fs.mkdirSync(path.join(root, '.izzy-ds'), { recursive: true });
  fs.cpSync(homeSrc, path.join(root, HOME_URL), { recursive: true });
  const config = { version: 1, role: 'consumer', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } }, home: pin };
  fs.writeFileSync(path.join(root, CONFIG_PATH), `${JSON.stringify(config, null, 2)}\n`);
  return { top, root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}
// the IO the CLI gives a command run in `cwd`, with the global --root when given (processIO's, with captured output)
const cliIO = (cwd: string, env: NodeJS.ProcessEnv, rootOption?: string): CommandIO & { stdout: string[]; stderr: string[] } => ({
  ...fakeIO(cwd, env),
  findRoot: () => projectRoot(cwd, rootOption),
});

describe('izzy-ds apply finds the project root as sync does', { timeout: limit(60_000) }, () => {
  it('applies the plan sync wrote, run from the same subfolder', async () => {
    const c = consumer('.');
    const cwd = path.join(c.root, 'src', 'app');
    fs.mkdirSync(cwd, { recursive: true });
    const planned = cliIO(cwd, c.env);
    expect(await syncCommand({}, planned)).toBe(0);
    expect(fs.existsSync(path.join(c.root, PLAN_PATH))).toBe(true);

    const applied = cliIO(cwd, c.env);
    const code = await applyCommand({}, applied, { confirm: noTTY });
    expect(applied.stderr).toEqual([]);
    expect(applied.stdout.join('')).not.toContain('nothing to apply');
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH))).toBe(true);
    expect(fs.existsSync(path.join(cwd, '.izzy-ds'))).toBe(false);
  });

  it('honours --root, run from the git top', async () => {
    const c = consumer(path.join('apps', 'web'));
    const planned = cliIO(c.top, c.env, 'apps/web');
    expect(await syncCommand({}, planned)).toBe(0);

    const applied = cliIO(c.top, c.env, 'apps/web');
    const code = await applyCommand({}, applied, { confirm: noTTY });
    expect(applied.stderr).toEqual([]);
    expect(code).toBe(0);
    expect(fs.existsSync(path.join(c.root, HOME_DIR, ARTIFACT_PATH))).toBe(true);
    expect(fs.existsSync(path.join(c.top, '.izzy-ds'))).toBe(false);
  });
});

describe('izzy-ds apply where the interrupted apply was creating the config', { timeout: limit(60_000) }, () => {
  // test input: a plan that creates a file, then the config; stopped after the first step, as a kill leaves it
  async function stopped() {
    const f = await makeFixture();
    const plan = await planned(
      f,
      draft('init', [
        { kind: 'create', path: 'docs/a.md', contents: 'a\n', owner: 'project' },
        { kind: 'create', path: CONFIG_PATH, contents: `${JSON.stringify(testConfig(), null, 2)}\n`, owner: 'project' },
      ]),
    );
    await beginTransaction(f.root, plan, f.env);
    await applyStepAt(f.root, plan, 0, applyOpts(f, plan));
    expect(fs.existsSync(path.join(f.root, CONFIG_PATH))).toBe(false);
    return f;
  }

  it('--rollback, run in that folder, finds no config and still rolls the apply back', async () => {
    const f = await stopped();
    try {
      const io = cliIO(f.root, f.env);
      expect(await applyCommand({ rollback: true }, io, { confirm: noTTY })).toBe(0);
      expect(io.stderr).toEqual([]);
      expect(io.stdout.join('')).toContain('restored 1 file');
      expect(fs.existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
      expect((await loadJournal(f.root)).pending).toBeNull();
    } finally {
      await dropFixture(f);
    }
  });

  it('a plain apply there finishes it, never stopping at the missing config', async () => {
    const f = await stopped();
    try {
      const io = cliIO(f.root, f.env);
      expect(await applyCommand({}, io, { confirm: noTTY })).toBe(0);
      expect(io.stderr).toEqual([]);
      expect(fs.existsSync(path.join(f.root, CONFIG_PATH))).toBe(true);
      expect((await loadJournal(f.root)).pending).toBeNull();
    } finally {
      await dropFixture(f);
    }
  });

  it("init's first plan, which creates the config, applies from the folder init planned in", async () => {
    const f = await makeFixture();
    try {
      await planned(f, draft('init', [{ kind: 'create', path: CONFIG_PATH, contents: `${JSON.stringify(testConfig(), null, 2)}\n`, owner: 'project' }]));
      const io = cliIO(f.root, f.env);
      expect(await applyCommand({}, io, { confirm: noTTY })).toBe(0);
      expect(io.stderr).toEqual([]);
      expect(fs.existsSync(path.join(f.root, CONFIG_PATH))).toBe(true);
    } finally {
      await dropFixture(f);
    }
  });

  it('--rollback there finishes it with its journal lost too (its staging folder and record left)', async () => {
    const f = await stopped();
    try {
      fs.rmSync(path.join(f.root, '.izzy-ds', 'journal.json'));
      const io = cliIO(f.root, f.env);
      expect(await applyCommand({ rollback: true }, io, { confirm: noTTY })).toBe(0);
      expect(io.stderr).toEqual([]);
      expect(fs.existsSync(path.join(f.root, 'docs/a.md'))).toBe(false);
    } finally {
      await dropFixture(f);
    }
  });

  it('with no journal and no config, apply still says the config is missing', async () => {
    const f = await makeFixture();
    try {
      const io = cliIO(f.root, f.env);
      expect(await applyCommand({ rollback: true }, io, { confirm: noTTY })).toBe(2);
      expect(io.stderr.join('')).toContain('.izzy-ds/config.json not found');
    } finally {
      await dropFixture(f);
    }
  });
});

describe("a sync plan's next line", { timeout: limit(60_000) }, () => {
  it('sync names the apply itself; the applied plan names no further apply', async () => {
    const c = consumer('.');
    const planned = cliIO(c.root, c.env);
    expect(await syncCommand({}, planned)).toBe(0);
    const cli = cliAt(c.root); // no install here: the neutral pinned form (T3-10 ruling)
    // the apply names the plan sync wrote (Codex re-check R4-1)
    expect(planned.stdout.join('')).toContain(`next: ${cli} apply --plan ${printedWord((await readPlan(c.root)).digest)}\n`);

    const applied = cliIO(c.root, c.env);
    expect(await applyCommand({}, applied, { confirm: noTTY })).toBe(0);
    const out = applied.stdout.join('');
    expect(out).toMatch(/^izzy-ds apply: applied \d+ steps\n/);
    expect(out).not.toMatch(/ apply\n$/);
    expect(out).not.toContain(`${cli} apply`);
  });
});

// Issue #71. Invariant: a command an error of sync or apply names is the one its reader runs: from a shell in another
// checkout, with the project chosen by --root, it names that root, as init, adopt and migrate print theirs.
describe('a command named in an error, read from another checkout', { timeout: limit(60_000) }, () => {
  const elsewhere = () => fs.realpathSync.native(tempDir('izzy-ds-elsewhere-'));

  it("sync: the finalizer's way out, for a config that broke while the home was fetched", async () => {
    const c = consumer('.');
    const io = cliIO(elsewhere(), c.env, c.root);
    const breaking: GitRunner = (args, opts) => {
      fs.writeFileSync(path.join(c.root, CONFIG_PATH), '{ not json'); // test input: an edit half saved, after sync read the config
      return remoteGit(args, opts);
    };
    expect(await syncCommand({}, io, { git: breaking })).toBe(2);
    expect(io.stderr.join('')).toContain(`fix or delete ${CONFIG_PATH}, then re-run ${cliAt(c.root)} init\n`);
  });

  const configured = { [CONFIG_PATH]: `${JSON.stringify(testConfig(), null, 2)}\n` };
  // the second plan's package folder is one the config doesn't name (a first setup's, whose config the rollback took back)
  it.each([['.', STORED_CLI], ['apps/web', localCli('apps/web')]])("apply: a failed step's error, quoting the way out the izzy-ds the plan ran printed at the root (package folder %s)", async (packageDir, stored) => {
    const f = await makeFixture({ ...configured, 'apps/web/package.json': '{}\n' });
    try {
      await planned(f, draft('init', [{ kind: 'run', command: ['izzy-ds', 'build', onlyDeleteArg([]), onlyWriteArg(['specs/index.md'])], description: 'test input' }], { packageDir }));
      const io = cliIO(elsewhere(), f.env, f.root);
      const runner = async () => ({ code: 2, stderr: `izzy-ds build: a registry it can't read; run ${stored} build again\n` }); // test input
      expect(await applyCommand({ yes: true }, io, { confirm: noTTY, runner })).toBe(2);
      expect(io.stderr.join('')).toContain(`; run ${cliAt(f.root)} build again`);
      expect(io.stderr.join('')).not.toContain(stored);
    } finally {
      await dropFixture(f);
    }
  });

  it('apply: a refusal before the apply begins', async () => {
    const f = await makeFixture({ ...configured, 'AGENTS.md': '<!-- izzy-ds:begin izzy-ds -->\nedited\n<!-- izzy-ds:end izzy-ds -->\n' });
    try {
      await planned(f, draft('adopt', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'test input' }]));
      const io = cliIO(elsewhere(), f.env, f.root);
      // test input: no refusal of the engine is stored unrendered today; the prompt's stands for one
      const confirm = { isTTY: true, confirm: () => Promise.reject(new PlanError('invalid', `test input; run ${STORED_CLI} doctor again`)) };
      expect(await applyCommand({}, io, { confirm })).toBe(2);
      expect(io.stderr.join('')).toBe(`izzy-ds apply: test input; run ${cliAt(f.root)} doctor again\n`);
    } finally {
      await dropFixture(f);
    }
  });
});
