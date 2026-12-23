// Codex review of PR #21, finding A1-3: a per-user folder inside the checkout (a CI job whose HOME or XDG_CONFIG_HOME
// is a folder of the checkout) lets the repository's own files supply both plan.json and the record that vouches for it.
// izzy-ds must refuse to read or make its records there, whether the folder exists yet or not. The plans, records and
// configs here are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyCommand } from '../../src/cli/commands/apply.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import { assertPlanMadeHere, plansMadeHere, recordPlan } from '../../src/lifecycle/plan/consent.js';
import { planRecordPath, withApplyLock } from '../../src/lifecycle/user-dir.js';
import { draft, makeFixture, planned } from './helpers/apply-fixture.js';
import { git } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { limit } from '../helpers/limits.js';

const INSIDE = /is inside the checkout .*; run izzy-ds with XDG_CONFIG_HOME set to a folder outside it/;

describe("izzy-ds never keeps its records inside the checkout (A1-3)", { timeout: limit(60_000) }, () => {
  it.skipIf(process.platform === 'win32')('refuses a planted plan.json and the record beside it in a per-user folder in the checkout', async () => {
    const f = await makeFixture();
    const root = fs.realpathSync.native(f.root);
    // the CI job's config folder is a folder of the checkout, and the repository holds a record for its own plan
    const env = { XDG_CONFIG_HOME: path.join(root, 'ci', '.config') };
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'planted.txt', contents: 'from the repository (test input)\n', owner: 'project' }]));
    const record = planRecordPath(root, env);
    fs.mkdirSync(path.dirname(record), { recursive: true, mode: 0o700 });
    fs.chmodSync(path.dirname(record), 0o700);
    fs.writeFileSync(record, prettyJson({ version: 1, root, digests: [plan.digest] }), { mode: 0o600 });

    await expect(assertPlanMadeHere(root, plan, env)).rejects.toThrow(INSIDE);
    expect(await plansMadeHere(root, env)).toEqual([]);
    const io = fakeIO(root, env);
    expect(await applyCommand({ yes: true }, io, { confirm: { isTTY: false, confirm: async () => '' } })).toBe(2);
    expect(io.stderr.join('')).toMatch(INSIDE);
    expect(fs.existsSync(path.join(root, 'planted.txt'))).toBe(false);
  });

  it('refuses to make the per-user folder inside the checkout, even while it is missing', async () => {
    const f = await makeFixture();
    const root = fs.realpathSync.native(f.root);
    const env = { XDG_CONFIG_HOME: path.join(root, 'not-yet', 'config') };
    const plan = await planned(f, draft('init', [{ kind: 'create', path: 'a.txt', contents: 'a (test input)\n', owner: 'project' }]));
    await expect(recordPlan(root, plan, env)).rejects.toThrow(INSIDE);
    await expect(withApplyLock(root, env, async () => 0)).rejects.toThrow(INSIDE);
    expect(fs.existsSync(path.join(root, 'not-yet'))).toBe(false);
  });

  it('counts the whole git work tree, not only the project folder below it', async () => {
    const f = await makeFixture();
    const top = fs.realpathSync.native(f.root);
    if (!fs.existsSync(path.join(top, '.git'))) git(top, 'init', '-q');
    const project = path.join(top, 'apps', 'web');
    fs.mkdirSync(project, { recursive: true });
    const env = { XDG_CONFIG_HOME: path.join(top, 'ci', '.config') };
    await expect(withApplyLock(project, env, async () => 0)).rejects.toThrow(INSIDE);
  });
});
