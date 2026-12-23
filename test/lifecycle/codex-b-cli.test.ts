import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyStepAt, beginTransaction, printingFrom, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import type { ApplyStep, Plan } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { fakeIO, writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { followWays, locksOfStoppedRun } from './helpers/follow.js';
import { cliAt, pinned } from './helpers/printed.js';
import { installKit } from './helpers/install-kit.js';
import { limit } from '../helpers/limits.js';

// Codex whole-branch review, group b: A2-1 (a way out that changes identity never names the checkout's executable) and
// A2-11 (a way out printed to a shell in another folder names the root it is for). Every repo, folder, plan, record and file
// below is a test input; "another run" is this uid with another per-user folder (XDG_CONFIG_HOME), as in round 14.
let a: Fixture;
let b: Fixture;
let undo: () => void;
beforeEach(async () => {
  a = await makeFixture();
  b = await makeFixture();
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(a);
  await dropFixture(b);
}, limit(60_000));
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const me = process.getuid?.() ?? -1;
const editX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x2\n', description: 'edit' };
const createA: ApplyStep = { kind: 'create', path: 'docs/new/a.md', contents: 'a\n', owner: 'project' };
const message = (p: Promise<unknown>) => p.then((r) => `finished ${JSON.stringify(r)}`, (e: Error) => e.message);
const stateOf = (env: NodeJS.ProcessEnv) => path.join(realpathSync.native(path.dirname(userStateDir(env))), 'izzy-ds');
const ELSEWHERE = 'if izzy-ds ran in a container or on another machine, finish it there';
const shq = (w: string) => `'${w.replace(/'/g, `'\\''`)}'`;

// docs/x.md edited and docs/new/a.md made in f's repo by a run stopped after both steps
async function stopped(f: Fixture): Promise<Plan> {
  await writeRepoFile(f.root, 'docs/x.md', 'x\n');
  const plan = await planned(f, draft('init', [editX, createA]));
  await beginTransaction(f.root, plan, f.env);
  for (const i of [0, 1]) await applyStepAt(f.root, plan, i, applyOpts(f, plan));
  return plan;
}
const read = (f: Fixture, rel: string) => (existsSync(path.join(f.root, rel)) ? readFileSync(path.join(f.root, rel), 'utf8') : null);

describe.skipIf(!posix)('A2-1: a way out run as another uid names a pinned izzy-ds, never the checkout executable', () => {
  // the checkout's own install at this version: the plain way out names it, by its absolute path (round 2d)
  const installed = async (f: Fixture) => installKit(f.root, kitVersion());
  const local = (f: Fixture) => path.join(realpathSync.native(f.root), 'node_modules', '.bin', 'izzy-ds'); // printedCli's absolute form: the real root
  const head = (id: string, dir: string) =>
    `.izzy-ds/journal.json records an apply in progress (${id}) that uid ${me} began, with its record in ${dir}; izzy-ds finishes a transaction only as the uid ` +
    'that began it, from that record, so nothing was changed: ';

  it('under sudo from another uid: sudo -u <name> … npx --prefix=/ izzy-ds@<v>, though the checkout has the install', async () => {
    await installed(b);
    const plan = await stopped(b);
    const dir = stateOf(b.env);
    const said = await message(rollbackPending(b.root, { XDG_CONFIG_HOME: path.join(b.home, 'other'), SUDO_UID: String(me + 1) }));
    expect(said).toBe(`${head(plan.digest, dir)}run sudo -u ${userInfo().username} env XDG_CONFIG_HOME=${path.dirname(dir)} ${pinned(b.root)} apply --rollback; ${ELSEWHERE}`);
    expect(said).not.toContain('node_modules/.bin');
  });

  it('as the reader, with no change of uid: the checkout install stays the way out (it is the reader’s own)', async () => {
    await installed(b);
    const plan = await stopped(b);
    const dir = stateOf(b.env);
    expect(await message(rollbackPending(b.root, { XDG_CONFIG_HOME: path.join(b.home, 'other') }))).toBe(
      `${head(plan.digest, dir)}run env XDG_CONFIG_HOME=${path.dirname(dir)} ${local(b)} apply --rollback; ${ELSEWHERE}`,
    );
  });
});

describe.skipIf(!posix)('A2-11: a way out printed to a shell in another project names the root it is for', () => {
  // B's owner meets B's stopped apply under another per-user folder: the way out names B's record folder, and B's root
  const other = (f: Fixture) => ({ XDG_CONFIG_HOME: path.join(f.home, 'other') });
  // Codex re-check 4 T3-10 (ruling): the npx fallback is always the neutral form, which names the root wherever it is read
  const way = (f: Fixture, plan: Plan) =>
    `.izzy-ds/journal.json records an apply in progress (${plan.digest}) that uid ${me} began, with its record in ${stateOf(f.env)}; izzy-ds finishes a ` +
    `transaction only as the uid that began it, from that record, so nothing was changed: run env XDG_CONFIG_HOME=${path.dirname(stateOf(f.env))} ` +
    `${cliAt(f.root)} apply --rollback; ${ELSEWHERE}`;
  it('from A, B stopped: the printed rollback, followed from A, rolls back B and leaves A pending', { timeout: 180_000 }, async () => {
    await stopped(a);
    const planB = await stopped(b);
    locksOfStoppedRun(userStateDir(a.env));
    locksOfStoppedRun(userStateDir(b.env));
    const said = await message(printingFrom(a.root, () => rollbackPending(b.root, other(b))));
    expect(said).toBe(way(b, planB));
    // followed as printed, from A's folder
    // the first hop prints the message from a file (the walk maps a printed izzy-ds in a command line it runs)
    const said1 = path.join(b.home, 'said.txt');
    writeFileSync(said1, `izzy-ds apply: ${said}\n`);
    const walk = await followWays(a.root, `cat ${shq(said1)}; exit 2`, { env: other(b) });
    expect(walk.end, walk.messages.join('\n---\n')).toBe('finished');
    expect([read(b, 'docs/x.md'), read(b, 'docs/new/a.md'), (await loadJournal(b.root)).pending ?? null]).toEqual(['x\n', null, null]);
    expect([read(a, 'docs/x.md'), read(a, 'docs/new/a.md')]).toEqual(['x2\n', 'a\n']);
    expect((await loadJournal(a.root)).pending?.id).toMatch(/^sha256:/);
  });

  it('the CLI: `izzy-ds --root <B> apply --rollback` run from A prints the way out with --root <B> (cross item b/1)', async () => {
    const planB = await stopped(b);
    const io = { ...fakeIO(a.root, other(b)), findRoot: async () => b.root };
    expect(await applyCommand({ rollback: true }, io)).toBe(2);
    expect(io.stderr.join('')).toBe(`izzy-ds apply: ${way(b, planB)}\n`);
  });

  it('from the root itself, or outside printingFrom: the same neutral form, naming the root', async () => {
    const planB = await stopped(b);
    expect(await message(printingFrom(b.root, () => rollbackPending(b.root, other(b))))).toBe(way(b, planB));
    expect(await message(rollbackPending(b.root, other(b)))).toBe(way(b, planB));
  });
});
