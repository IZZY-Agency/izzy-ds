// Codex re-check round 2, cross items wired by r2-x: what the apply engine prints from a shell in another folder, and the
// review a prompt-less apply checks under the checkout claim.
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, beginTransaction, printingFrom, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { applyLockPath, userStateDir } from '../../src/lifecycle/user-dir.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';
import { blockKey } from '../../src/lifecycle/plan/manifest.js';
import { printedCli } from '../../src/lifecycle/package.js';
import { printedWord } from '../../src/lifecycle/shell.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { PLAN_DIFF_PATH } from '../../src/lifecycle/plan/types.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { FIXTURE_LOCKFILE, applyOpts, draft, dropFixture, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';
import { locksOfStoppedRun } from './helpers/follow.js';

let f: Fixture;
beforeEach(async () => {
  f = await makeFixture();
});
afterEach(async () => {
  await dropFixture(f);
});

const message = (p: Promise<unknown>) => p.then((r) => `finished ${JSON.stringify(r)}`, (e: Error) => e.message);

describe('cross d/1b, d/2a: the consent refusal under the lock names the plan, and the root as the shell runs it', () => {
  // pre-existing izzy-ds markers around team text in AGENTS.md (test input): applying replaces edited text, which needs consent
  const consentPlan = async () => {
    await writeRepoFile(f.root, 'AGENTS.md', upsertBlock('# Team\n', 'AGENTS.md', 'izzy-ds', 'Team text inside the markers.'));
    return planned(f, draft('init', [{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: '## Design system' }], { kitBlocks: { [blockKey('AGENTS.md', 'izzy-ds')]: '## Design system' } }));
  };

  it('from the root: the retry is `<cli> apply --yes --plan <digest>`', async () => {
    const plan = await consentPlan();
    const said = await message(applyPlan(f.root, applyOpts(f, plan)));
    expect(said).toBe(`izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${await printedCli(f.root, '.', undefined, undefined)} apply --yes --plan ${printedWord(plan.digest)}`);
  });

  it('from another folder: the retry names the root (printedCli from that folder)', async () => {
    const plan = await consentPlan();
    const elsewhere = path.join(f.home, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const said = await message(printingFrom(elsewhere, () => applyPlan(f.root, applyOpts(f, plan))));
    const cli = await printedCli(f.root, '.', undefined, elsewhere);
    expect(cli).toContain(` --root ${realpathSync.native(f.root)}`);
    expect(said).toBe(`izzy-ds init would replace edited text in AGENTS.md; review the diff and re-run with --yes: ${cli} apply --yes --plan ${printedWord(plan.digest)}`);
  });
});

describe.skipIf(process.platform === 'win32')('cross d/1a: a way out names the root when a bare command from the shell would reach another project', () => {
  it('from the root itself, an unconfigured folder below a configured one: --root is printed (R4-2)', async () => {
    // the outer project: a config file (test input) one folder above the root the apply works in
    await writeRepoFile(f.root, '.izzy-ds/config.json', '{}\n');
    const child = path.join(f.root, 'child');
    await writeRepoFile(f.root, 'child/package-lock.json', FIXTURE_LOCKFILE);
    await writeRepoFile(f.root, 'child/docs/x.md', 'x\n');
    const c: Fixture = { ...f, root: child };
    const plan = await planned(c, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'kit' }]));
    await beginTransaction(child, plan, c.env);
    locksOfStoppedRun(userStateDir(c.env));
    const said = await message(printingFrom(child, () => rollbackPending(child, { XDG_CONFIG_HOME: path.join(f.home, 'other') })));
    const cli = await printedCli(child, '.', undefined, child, { absolute: true });
    expect(cli).toContain(` --root ${realpathSync.native(child)}`);
    expect(said).toContain(`${cli} apply --rollback`);
  });
});

describe('cross a/2, d/2b: the apply CLI checks the plan pair with its way out as the shell at io.root runs it (R4-4)', () => {
  const noTTY = { isTTY: false, confirm: async () => '' };
  const pairFromElsewhere = async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'kit' }]));
    // a diff that isn't this plan's (test input: what a stop between writePlan's two renames, or a hand edit, leaves)
    await writeRepoFile(f.root, PLAN_DIFF_PATH, `${readFileSync(path.join(f.root, PLAN_DIFF_PATH), 'utf8')}+ a line nobody rendered\n`);
    const elsewhere = path.join(f.home, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const io = { ...fakeIO(elsewhere, f.env), findRoot: async () => f.root };
    const code = await applyCommand({ yes: true }, io, { confirm: noTTY });
    return { plan, code, err: io.stderr.join(''), elsewhere };
  };

  it('--yes from another folder: plan again names --root, from that folder', async () => {
    const { code, err, elsewhere, plan } = await pairFromElsewhere();
    const cli = await printedCli(f.root, plan.packageDir, undefined, elsewhere);
    expect(cli).toContain(' --root ');
    expect(code).toBe(2);
    expect(err).toContain(`run ${cli} init again, with the options it was run with, and read the ${PLAN_DIFF_PATH} it writes`);
  });
});

describe.skipIf(process.platform === 'win32')('cross a/1: init publishes its plan with its refusals as the shell at deps.cwd runs them (R4-4)', () => {
  it('a linked .izzy-ds, init run from another folder: the refusal names --root', async () => {
    // test input: .izzy-ds is a link to another folder of the checkout, which writePlan refuses to publish into (R1-3)
    const target = path.join(f.root, 'state-target');
    mkdirSync(target, { recursive: true });
    symlinkSync(target, path.join(f.root, '.izzy-ds'));
    const elsewhere = path.join(f.home, 'elsewhere');
    mkdirSync(elsewhere, { recursive: true });
    const io = fakeIO(f.root, f.env);
    const code = await initCommand({ packageDir: '.' } as Parameters<typeof initCommand>[0], io, { cwd: elsewhere });
    const err = [...io.stderr, ...io.stdout].join('');
    expect(code, err).toBe(2);
    expect(err).toContain(`run ${await printedCli(f.root, '.', undefined, elsewhere)} init again, with the options it was run with`);
  });
});

describe('cross d/1c: ApplyOptions.review runs under the claim before a fresh transaction, never on a resume', () => {
  const createPlan = () => planned(f, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'kit' }]));

  it('a review that refuses stops the apply before anything is written', async () => {
    const plan = await createPlan();
    const seen: string[] = [];
    const said = await message(
      applyPlan(f.root, {
        ...applyOpts(f, plan),
        review: async (p) => {
          seen.push(p.digest);
          throw new Error('plan.diff is not the diff of plan.json (test input refusal)');
        },
      }),
    );
    expect(said).toBe('plan.diff is not the diff of plan.json (test input refusal)');
    expect(seen).toEqual([plan.digest]);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });

  it('a review that passes lets the apply run', async () => {
    const plan = await createPlan();
    const seen: string[] = [];
    const result = await applyPlan(f.root, { ...applyOpts(f, plan), review: async (p) => void seen.push(p.digest) });
    expect([result.status, seen]).toEqual(['applied', [plan.digest]]);
  });
});

describe('S2-8: the CLI forwards the review, so a pending apply rolled back before the claim is never applied fresh unreviewed', () => {
  it('pending and matching when the CLI looks, rolled back before its claim: the fresh apply refuses on the bad diff, writing nothing', async () => {
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'kit' }]));
    // test input: a diff that isn't this plan's; the CLI skips its own check, as the plan's apply is underway
    await writeRepoFile(f.root, PLAN_DIFF_PATH, `${readFileSync(path.join(f.root, PLAN_DIFF_PATH), 'utf8')}+ a line nobody rendered\n`);
    await beginTransaction(f.root, plan, f.env);
    locksOfStoppedRun(userStateDir(f.env));
    expect((await loadJournal(f.root)).pending?.id).toBe(plan.digest);
    // another run's rollback finishes right before this apply takes its per-user lock (the first mkdir of its temp folder, renamed into place)
    const lock = applyLockPath(realpathSync.native(f.root), f.env);
    const fsp = (await import('node:fs')).promises as unknown as { mkdir: (...a: unknown[]) => Promise<unknown> };
    const real = fsp.mkdir;
    let rolled: 'no' | 'running' | 'done' = 'no';
    fsp.mkdir = async (...a: unknown[]) => {
      if (rolled === 'no' && typeof a[0] === 'string' && path.basename(a[0]).startsWith(`${path.basename(lock)}.tmp-`)) {
        rolled = 'running';
        await rollbackPending(f.root, f.env);
        rolled = 'done';
      }
      return real(...a);
    };
    syncBuiltinESMExports();
    const io = fakeIO(f.root, f.env);
    let code: number;
    try {
      code = await applyCommand({ yes: true }, { ...io, findRoot: async () => f.root }, { confirm: { isTTY: false, confirm: async () => '' } });
    } finally {
      fsp.mkdir = real;
      syncBuiltinESMExports();
    }
    expect(rolled).toBe('done');
    expect(code, io.stderr.join('')).toBe(2);
    expect(io.stderr.join('')).toContain(PLAN_DIFF_PATH);
    expect(existsSync(path.join(f.root, 'docs/new/a.md'))).toBe(false);
    expect((await loadJournal(f.root)).pending).toBeNull();
  });
});
