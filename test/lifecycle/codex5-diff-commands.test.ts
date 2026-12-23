// Codex pass 5 U1-4. Invariant: a command a planner writes into a plan's notes, conflicts or next steps reaches the
// reader of the saved approval diff (.izzy-ds/plan.diff) in the neutral pinned form, naming the root:
// `npx --prefix=/ izzy-ds@<the plan's version> --root <the real root>` (PowerShell form on Windows), never a bare `npx …`
// or a relative launcher that, followed from another checkout, acts on that one. The rendering depends only on the plan
// (its version, packageDir), the checkout's real root and the platform, so the diff verifies the same way for the same
// checkout (assertDiffOfPlan) whether or not izzy-ds is installed there yet. Every file, version and path below is a test
// input; the SKILL.md shape is what `npx impeccable@4.7.0 install` wrote on 2026-11-26.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { kitVersion, neutralNpx } from '../../src/lifecycle/package.js';
import { assertDiffOfPlan, readPlan } from '../../src/lifecycle/plan/plan-file.js';
import { printShell } from '../../src/lifecycle/shell.js';
import { tempDir } from '../helpers/temp.js';
import { isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';
import { limit } from '../helpers/limits.js';

const SLOW = limit(60_000);
const VERSION = kitVersion();
const PKG = '{\n  "name": "site",\n  "version": "1.0.0"\n}\n';
const LOCK = '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n';
const SKILL = '---\nname: impeccable\nversion: 4.11.1\n---\n# impeccable (test input)\n';
const SKILL_FILE = '.claude/skills/impeccable/SKILL.md';
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

beforeEach(() => isolateGit());

describe('U1-4: the saved plan diff prints every command rooted and pinned', { timeout: SLOW }, () => {
  it('init run from checkout A against B: the unrecorded impeccable note in B/.izzy-ds/plan.diff names B', async () => {
    const a = fs.realpathSync.native(tempDir('izzy-ds-a-'));
    write(a, 'package.json', PKG);
    const b = fs.realpathSync.native(tempDir('izzy-ds-b-'));
    write(b, 'package.json', PKG);
    write(b, 'package-lock.json', LOCK);
    write(b, SKILL_FILE, SKILL); // installed by hand before izzy-ds; no izzy-ds launcher in B
    const env = { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') };
    const io = fakeIO(b, env);
    await initCommand({ agents: 'claude-code' }, io, { adapters: [], cwd: a });
    const plan = await readPlan(b);
    const stored = plan.notes.find((n) => n.includes('not recorded in the manifest'));
    expect(stored).toContain(`run npx izzy-ds@${VERSION} init --agents claude-code`); // the plan keeps cliCommand's form
    const diff = fs.readFileSync(path.join(b, '.izzy-ds/plan.diff'), 'utf8');
    const rooted = `run ${neutralNpx(VERSION, b, printShell())} init --agents claude-code to install it again and record it`;
    expect(diff).toContain(rooted);
    expect(diff).not.toMatch(/(^|[^-])npx izzy-ds@/m);
    // the diff still verifies for the same checkout, before and after a launcher appears there
    await assertDiffOfPlan(b, plan);
    write(b, 'node_modules/izzy-ds/package.json', JSON.stringify({ name: 'izzy-ds', version: VERSION, bin: { 'izzy-ds': 'dist/cli/index.js' } }));
    await assertDiffOfPlan(b, plan);
  });
});
