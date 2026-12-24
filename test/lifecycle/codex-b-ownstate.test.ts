// Codex review group b, the ownership pre-check (assertOwnState, rule 1(d): an unclaimed staging folder is never in a
// chown): A2-7 (the final target list keeps the exclusions), A2-8 (a folder that can't be listed is unknown, whoever owns
// it), A2-9 (nothing under a linked `.izzy-ds` is probed; the state checks refuse it), A2-10 (a folder this uid owns is looked
// into). No test here can chown: as in apply-round18.test.ts, assertOwnState's `uid` stands in for a user who isn't the
// files' owner, and where a test needs one entry another uid really owns beside this user's own folders, it hard-links a
// file root owns (/private/etc/hosts, /etc/hosts) into the repo: lstat sees uid 0, and nothing here writes through it.
// Every repo, folder, journal and file below is a test input.
import { spawnSync } from 'node:child_process';
import { chmodSync, chownSync, linkSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { assertOwnState, rollbackPending } from '../../src/lifecycle/plan/apply.js';
import { saveJournal } from '../../src/lifecycle/plan/journal.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { userStateDir } from '../../src/lifecycle/user-dir.js';
import { tempDir } from '../helpers/temp.js';
import { canRun } from '../helpers/mac-only.js';
import { dropFixture, makeFixture, type Fixture } from './helpers/apply-fixture.js';

let f: Fixture;
let reopen: (() => void)[] = [];
beforeEach(async () => {
  f = await makeFixture();
  reopen = [];
});
afterEach(async () => {
  for (const r of reopen.splice(0).reverse()) r();
  await dropFixture(f);
});
const posix = process.platform !== 'win32' && process.getuid !== undefined;
const at = (rel: string) => path.join(f.root, ...rel.split('/'));
const hex = 'c'.repeat(64);
const said = async (uid: number) => {
  const err = await assertOwnState(f.root, f.env, uid).catch((e: unknown) => e);
  return err instanceof PlanError ? err.message : `no refusal (${String(err)})`;
};
const chownOf = (m: string) => /\((sudo chown [^)]*)\)/.exec(m)?.[1] ?? '';
const recursive = (m: string) => (chownOf(m).split(' && ').find((c) => c.startsWith('sudo chown -R ')) ?? '').split(' ').slice(4);
// An entry another uid owns, in the repo (Codex re-check R2-12: a controlled mixed-uid fixture): run as root (the container
// leg), a file chowned to uid 1; otherwise a hard link to a file root owns (/private/etc/hosts, /etc/hosts), where the
// system allows linking another uid's file (Linux's protected_hardlinks doesn't). MIXED says up front whether either
// works here, so a test that needs one is reported as skipped where it can't, never passed without an assertion.
const linkRootsFile = (abs: string): boolean => {
  if (process.getuid?.() === 0) {
    writeFileSync(abs, 'another uid owns this (test input)\n');
    chownSync(abs, 1, 1);
    return true;
  }
  for (const src of ['/private/etc/hosts', '/etc/hosts']) {
    try {
      linkSync(src, abs);
      return true;
    } catch {
      // not allowed here, or another volume: the next one
    }
  }
  return false;
};
// Codex re-check 3, S2-9: as root (the container leg) the in-process cases can't stand for an unprivileged user (root lists a
// 0300 folder), so there they are the two-uid job's below: provisioned as root, asserted as the checkout's unprivileged owner.
const MIXED = canRun((() => {
  if (!posix || process.getuid?.() === 0) return false;
  const probe = tempDir('izzy-ds-mixed-');
  try {
    return linkRootsFile(path.join(probe, 'entry'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})(), 'no hard link to a file of root\'s can be made here as this user');
const rootsFile = (rel: string): boolean => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  return linkRootsFile(at(rel));
};

describe.skipIf(!posix)('A2-7: a journal path under .izzy-ds never brings .izzy-ds back as a chown -R target', () => {
  it('with an unclaimed staging folder and the record unreadable: .izzy-ds is chowned alone, never -R', async () => {
    const owner = process.getuid!();
    const me = owner + 1; // test input: the user running izzy-ds
    mkdirSync(at(`.izzy-ds/staging/${hex}/.izzy-ds`), { recursive: true });
    writeFileSync(at(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`), '{}\n');
    mkdirSync(userStateDir(f.env), { recursive: true }); // the owner's, so not the user's: its record can't be read
    // a pending transaction whose journaled paths include a state file (a sync's .izzy-ds/config.json)
    await saveJournal(f.root, {
      version: 1,
      entries: [],
      pending: { id: `sha256:${'d'.repeat(64)}`, startedAt: '2026-11-27', done: [], backups: { '.izzy-ds/config.json': null, 'docs/new/a.md': null }, uid: owner, gid: process.getgid!() },
    });
    mkdirSync(at('docs/new'), { recursive: true });
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const m = await said(me);
    expect(m).toContain(`(${path.join(state, 'staging', hex)}: uid ${owner})`);
    expect(recursive(m), m).not.toContain(state);
    expect(chownOf(m)).not.toContain(hex);
    expect(chownOf(m).startsWith(`sudo chown ${me} `)).toBe(true);
    expect(chownOf(m).split(' && ')[0]!.split(' ')).toContain(state); // alone
  });
});

describe.skipIf(!MIXED)("A2-8: this user's own staging that can't be listed is never under a chown -R", () => {
  it('names the chmod and a retry, and no chown', async () => {
    const staging = path.join(realpathSync.native(f.root), '.izzy-ds', 'staging');
    mkdirSync(path.join(staging, hex), { recursive: true });
    expect(rootsFile('.izzy-ds/config.json')).toBe(true);
    chmodSync(staging, 0o300);
    reopen.push(() => chmodSync(staging, 0o755));
    expect(await said(process.getuid!())).toBe(
      `${staging} is yours but izzy-ds can't list it, so it can't tell which folders in it hold another uid's copies, and no chown may take it yet; ` +
        `make it listable (chmod u+rwx ${staging}), then run the command again`,
    );
  });
  it('a staging/<hex> folder of its own that it cannot list: the same', async () => {
    const planted = path.join(realpathSync.native(f.root), '.izzy-ds', 'staging', hex);
    mkdirSync(planted, { recursive: true });
    expect(rootsFile('.izzy-ds/config.json')).toBe(true);
    chmodSync(planted, 0o300);
    reopen.push(() => chmodSync(planted, 0o755));
    const m = await said(process.getuid!());
    expect(m.startsWith(`${planted} is yours but izzy-ds can't list it`), m).toBe(true);
    expect(chownOf(m)).toBe('');
  });
});

describe.skipIf(!posix)('A2-9: nothing under a linked .izzy-ds is probed; the state checks refuse the link', () => {
  it("the ownership check names nothing (no chown of the other checkout's staging), and --rollback refuses the link", async () => {
    const other = realpathSync.native(tempDir('izzy-ds-other-'));
    reopen.push(() => void rm(other, { recursive: true, force: true }));
    mkdirSync(path.join(other, '.izzy-ds', 'staging'), { recursive: true });
    // another checkout's staging this user can't list: probed through the link, it would be named (and chowned)
    chmodSync(path.join(other, '.izzy-ds', 'staging'), 0o000);
    reopen.push(() => chmodSync(path.join(other, '.izzy-ds', 'staging'), 0o755));
    symlinkSync(path.join(other, '.izzy-ds'), at('.izzy-ds'));
    expect(await said(process.getuid!() + 1)).toBe('no refusal (undefined)');
    const err = await rollbackPending(f.root, f.env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    const m = (err as PlanError).message;
    expect(m).toMatch(/^\.izzy-ds is a link to .+; restore the folder, then run npx --prefix=\/ izzy-ds@\S+ --root \S+ apply --rollback$/);
    expect(chownOf(m)).toBe('');
  });
});

describe.skipIf(!MIXED)("A2-10: another uid's entry in a folder this user owns is named, beside an unclaimed staging folder", () => {
  it("a root-owned mirror file in this user's .izzy-ds/home", async () => {
    expect(rootsFile(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`)).toBe(true); // the unclaimed staging folder: it holds root's file
    expect(rootsFile('.izzy-ds/home/specs/button.md')).toBe(true);
    const state = path.join(realpathSync.native(f.root), '.izzy-ds');
    const m = await said(process.getuid!());
    expect(m).toContain(path.join(state, 'home', 'specs', 'button.md'));
    expect(chownOf(m)).toContain(path.join(state, 'home', 'specs', 'button.md'));
    expect(chownOf(m)).not.toContain(hex);
  });
});

// Codex re-check 3, S2-9: the permission-sensitive cases (A2-8, A2-10) in a two-uid job, the container leg's: this process is
// root and provisions the checkout, owned by the developer (IZZY_SUDO_TEST_USER=<uid>:<gid>), with an entry root owns; the
// assertions are on assertOwnState run as that developer, an unprivileged uid, in a child process (helpers/ownstate-child.mjs).
const [devUid, devGid] = (process.env.IZZY_SUDO_TEST_USER ?? '').split(':').map(Number) as [number, number];
const twoUid = posix && process.getuid?.() === 0 && Number.isInteger(devUid) && Number.isInteger(devGid) && devUid > 0;
describe.runIf(process.env.IZZY_SUDO_TEST_USER !== undefined)('S2-9: the two-uid job', () => {
  it('runs as root with a developer uid, so its cases below run rather than skip', () => {
    expect(twoUid).toBe(true);
  });
});
describe.runIf(twoUid)('S2-9: A2-8 and A2-10 as the unprivileged checkout owner, provisioned by root', { timeout: 120_000 }, () => {
  const child = path.join(path.dirname(fileURLToPath(import.meta.url)), 'helpers/ownstate-child.mjs');
  let top = '';
  let repo = '';
  let xdg = '';
  beforeEach(() => {
    top = realpathSync.native(tempDir('izzy-ds-twouid-'));
    repo = path.join(top, 'repo');
    xdg = path.join(top, 'home', '.config');
    mkdirSync(path.join(repo, '.izzy-ds', 'staging', hex), { recursive: true });
    mkdirSync(xdg, { recursive: true });
    const r = spawnSync('chown', ['-R', `${devUid}:${devGid}`, top], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });
  afterEach(() => rmSync(top, { recursive: true, force: true }));
  const rootOwns = (rel: string) => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), 'root owns this (test input)\n'); // this process is root: uid 0 owns it
    for (let d = path.dirname(path.join(repo, rel)); d.startsWith(repo); d = path.dirname(d)) chownSync(d, devUid, devGid);
  };
  const asDeveloper = (): string => {
    const r = spawnSync(process.execPath, ['--experimental-transform-types', '--no-warnings', child, JSON.stringify({ root: repo, xdg })], {
      uid: devUid,
      gid: devGid,
      env: { PATH: process.env.PATH, HOME: path.join(top, 'home') },
      cwd: top,
      encoding: 'utf8',
    });
    expect(r.status, `${r.stderr}${r.stdout}`).toBe(0);
    const out = JSON.parse(r.stdout) as { ok?: true; error?: string };
    return out.error ?? 'no refusal';
  };
  it("A2-8: the developer's own staging it can't list: the chmod and a retry, no chown", () => {
    const staging = path.join(repo, '.izzy-ds', 'staging');
    rootOwns('.izzy-ds/config.json');
    chmodSync(staging, 0o300);
    expect(asDeveloper()).toBe(
      `${staging} is yours but izzy-ds can't list it, so it can't tell which folders in it hold another uid's copies, and no chown may take it yet; ` +
        `make it listable (chmod u+rwx ${staging}), then run the command again`,
    );
  });
  it('A2-8: a staging/<hex> folder of its own it cannot list: the same, no chown', () => {
    const planted = path.join(repo, '.izzy-ds', 'staging', hex);
    rootOwns('.izzy-ds/config.json');
    chmodSync(planted, 0o300);
    const m = asDeveloper();
    expect(m.startsWith(`${planted} is yours but izzy-ds can't list it`), m).toBe(true);
    expect(chownOf(m)).toBe('');
  });
  it("A2-10: a root-owned mirror file in the developer's .izzy-ds/home is named, the unclaimed staging folder is not", () => {
    rootOwns(`.izzy-ds/staging/${hex}/.izzy-ds/transaction.json`);
    rootOwns('.izzy-ds/home/specs/button.md');
    const m = asDeveloper();
    const state = path.join(repo, '.izzy-ds');
    expect(m).toContain(path.join(state, 'home', 'specs', 'button.md'));
    expect(chownOf(m)).toContain(path.join(state, 'home', 'specs', 'button.md'));
    expect(chownOf(m)).not.toContain(hex);
  });
});
