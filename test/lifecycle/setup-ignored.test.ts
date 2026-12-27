// A setup plan whose build writes into an output folder git ignores carries a conflict, with the way out: the outputs
// would never be committed, and CI's freshness check needs them (the brief of 2026-12-02). The token fixture is the
// labelled basic fixture (test/fixtures/tokens/basic); every ignore file, repository and option here is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { OUTPUT_DIR } from '../../src/core/layout.js';
import { REGISTRY_PATH } from '../../src/core/registry.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { ignoredFolder, planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { PlanError, type Conflict } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

const SLOW = 120_000;
const opts: SetupOptions = { createdAt: '2026-12-02T00:00:00.000Z', mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', agents: ['claude-code'] };
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

async function home(gitignore: string | null, repo = true): Promise<{ root: string; env: NodeJS.ProcessEnv }> {
  const root = fs.realpathSync.native(await copyFixture('basic'));
  write(root, 'package.json', '{\n  "name": "site",\n  "version": "1.0.0"\n}\n');
  write(root, 'package-lock.json', '{\n  "name": "site",\n  "lockfileVersion": 3,\n  "requires": true,\n  "packages": {}\n}\n');
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture home for the setup tests.\n');
  if (gitignore !== null) write(root, '.gitignore', gitignore);
  if (repo) git(root, 'init', '-q', '-b', 'main');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

const plan = async (r: { root: string; env: NodeJS.ProcessEnv }) =>
  planSetup(r.root, opts, { adapters: [lifecycleStub('web', { detect: true, installSteps: () => [] })], env: r.env });
const conflictReason = (rule: string) =>
  `git ignores ${OUTPUT_DIR}/ (${rule}), so the outputs the setup plan's build writes there can't be committed and CI's freshness check fails without them; change that rule so git no longer ignores ${OUTPUT_DIR}/, then plan the setup again`;

beforeEach(() => isolateGit());

describe('a setup plan over an output folder git ignores', { timeout: SLOW }, () => {
  it('carries a conflict on the folder that names the rule and the way out', async () => {
    const r = await home('# a project rule (test input)\nnode_modules\n*-dist\n');
    const p = await plan(r);
    expect(p.conflicts.filter((c) => c.path === OUTPUT_DIR)).toEqual([{ path: OUTPUT_DIR, reason: conflictReason('.gitignore:3: *-dist') }]);
  });

  it('a rule that ignores only files in the folder is a conflict too', async () => {
    const r = await home(`${OUTPUT_DIR}/*.json\n`);
    expect((await plan(r)).conflicts.filter((c) => c.path === OUTPUT_DIR)).toEqual([{ path: OUTPUT_DIR, reason: conflictReason(`.gitignore:1: ${OUTPUT_DIR}/*.json`) }]);
  });

  it("a starter's own rules (dist/, node_modules) are no conflict", async () => {
    for (const r of [await home('dist/\nnode_modules/\n.astro/\n'), await home('node_modules\ndist\ndist-ssr\n*.local\n'), await home(null)]) {
      expect((await plan(r)).conflicts.filter((c) => c.path === OUTPUT_DIR)).toEqual([]);
    }
  });

  it("when git can't say what it ignores, that is the conflict, never a silent pass", async () => {
    const r = await home('node_modules\n');
    fs.writeFileSync(path.join(r.root, '.git/index'), 'not an index (test input)\n');
    const conflicts: Conflict[] = [];
    await ignoredFolder(r.root, conflicts);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.path).toBe(OUTPUT_DIR);
    expect(conflicts[0]!.reason).toMatch(new RegExp(`^git can't say whether it ignores ${OUTPUT_DIR}/ \\(.*index.*\\); fix that, then plan the setup again$`));
    // the whole plan is refused as before: the build's own git check (check-attr) fails on the same index
    await expect(plan(r)).rejects.toThrow(PlanError);
  });

  it('outside a git repository there is nothing to ignore: no conflict', async () => {
    const r = await home('*-dist\n', false); // test input: no repository reads it
    expect((await plan(r)).conflicts.filter((c) => c.path === OUTPUT_DIR)).toEqual([]);
  });
});

// Issue #39, item 1: git answers check-ignore for untracked paths only, so a tracked registry and a folder rule that
// matches only what is inside the folder leave both probes unanswered. The planned outputs are asked too.
describe('issue #39: an ignored output beside a tracked registry', { timeout: SLOW }, () => {
  it.each([`${OUTPUT_DIR}/css/`, `${OUTPUT_DIR}/**/*.css`])('a rule %s that ignores a planned output is a conflict naming it', async (rule) => {
    const r = await home(null);
    await runBuild(r.root, await loadConfig(r.root), generators);
    git(r.root, 'add', '--', REGISTRY_PATH); // the registry is tracked; the other outputs are not
    write(r.root, '.gitignore', `${rule}\n`);
    const conflicts = (await plan(r)).conflicts.filter((c) => c.path.startsWith(OUTPUT_DIR));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.reason).toMatch(new RegExp(`^git ignores ${OUTPUT_DIR}/css/[^ ]+ \\(\\.gitignore:1: ${rule.replace(/[*/]/g, (c) => `\\${c}`)}\\), so the outputs`));
  });

  // the build refuses every file of the release git ignores (issue #272); only an ignored output is this conflict
  it.each([
    ['an ignored input alone', '*.resolver.json\n', /tokens\/izzy-ds\.resolver\.json: ignored by git \(\.gitignore:1: \*\.resolver\.json\)/],
    ['an ignored input beside an ignored output', `${OUTPUT_DIR}/css/\n*.resolver.json\n`, new RegExp(`${OUTPUT_DIR}/css/tokens\\.css: ignored by git .*; tokens/izzy-ds\\.resolver\\.json: ignored by git`)],
  ])('%s refuses the plan, naming the file and its rule', async (_, rules, message) => {
    await expect(plan(await home(rules))).rejects.toThrow(message);
  });

  it.each([
    ['an output', REGISTRY_PATH, "executable in git's index", (root: string) => git(root, 'update-index', '--chmod=+x', '--assume-unchanged', '--', REGISTRY_PATH)],
    ['an input', RESOLVER_PATH, "git's index holds other bytes than the working tree", (root: string) => {
      git(root, 'update-index', '--assume-unchanged', '--', RESOLVER_PATH);
      fs.appendFileSync(path.join(root, RESOLVER_PATH), '\n');
    }],
  ])('an ignored output beside %s, %s, refused for another reason (%s) refuses the plan, naming both', async (_, rel, why, change) => {
    const { root, env } = await home(null);
    await runBuild(root, await loadConfig(root), generators);
    git(root, 'add', '--', rel);
    change(root);
    write(root, '.gitignore', `${OUTPUT_DIR}/css/\n`);
    await expect(plan({ root, env })).rejects.toThrow(new RegExp(`${OUTPUT_DIR}/css/tokens\\.css: ignored by git .*; ${rel.replace(/\./g, '\\.')}: ${why}`));
  });
});
