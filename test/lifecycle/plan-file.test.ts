import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_DIFF_PATH, PLAN_PATH, PlanError, type ApplyStep, type Plan } from '../../src/lifecycle/plan/types.js';
import { PlatformPatchError, mergePlatformPatch } from '../../src/lifecycle/plan/platform-patch.js';
import { planDigest, readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { readTextSafe, writeFileSafe } from '../../src/core/safe-fs.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { testConfig } from '../support/fixtures.js';
import { readTree } from './helpers/tree.js';

// All plan contents below are test inputs.
const webConfig = () =>
  JSON.stringify(testConfig({ outputs: ['web'], platforms: { web: { level: 'observe', source: ['src/**/*.tsx'], options: { tailwind: true } } } }), null, 2) + '\n';

function basePlan(steps: ApplyStep[] = []): Plan {
  const draft: Omit<Plan, 'digest'> = {
    version: 1,
    command: 'init',
    phase: 'install',
    kitVersion: '0.0.0',
    createdAt: '2026-10-26',
    packageManager: 'npm',
    packageDir: '.',
    steps,
    conflicts: [],
    hooks: [],
    notes: [],
    next: [],
    base: {},
  };
  return { ...draft, digest: planDigest(draft) };
}
function withDigest(p: Omit<Plan, 'digest'>): Plan {
  return { ...p, digest: planDigest(p) };
}

describe('prettyJson', () => {
  it('sorts keys recursively, indents by two and ends with a newline', () => {
    expect(prettyJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n');
  });
});

describe('mergePlatformPatch', () => {
  it('changes only the patched keys of the platform', () => {
    const before = webConfig();
    const out = mergePlatformPatch(before, 'web', { translations: ['src/i18n/*.json'], options: { tailwind: false } });
    const a = JSON.parse(before);
    const b = JSON.parse(out);
    expect(b.platforms.web.translations).toEqual(['src/i18n/*.json']);
    expect(b.platforms.web.options).toEqual({ tailwind: false });
    expect(b.platforms.web.source).toEqual(a.platforms.web.source);
    expect({ ...b, platforms: undefined }).toEqual({ ...a, platforms: undefined });
    expect(out).toBe(JSON.stringify(b, null, 2) + '\n');
  });
  it('throws when the platform is not configured', () => {
    expect(() => mergePlatformPatch(webConfig(), 'ios', { translations: [] })).toThrow(PlatformPatchError);
  });
});

describe('planDigest', () => {
  it('ignores key order', () => {
    const a = basePlan();
    const { digest: _d, ...rest } = a;
    const reordered = Object.fromEntries(Object.entries(rest).reverse()) as Omit<Plan, 'digest'>;
    expect(planDigest(reordered)).toBe(planDigest(rest));
    expect(planDigest(rest)).toMatch(/^sha256:[0-9a-f]{64}$/);
  });
});

describe('writePlan and readPlan', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({});
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  const steps: ApplyStep[] = [
    { kind: 'create', path: 'a.txt', contents: 'A\n', owner: 'kit', source: 'templates/a.txt' },
    { kind: 'integrate', path: 'package.json', before: '{}\n', after: '{"a":1}\n', description: 'add a', reverse: { kind: 'json-unset', pointer: ['a'], value: 1 } },
    { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'x' },
    { kind: 'run', command: ['npm', 'install'], description: 'install' },
    { kind: 'set-platform-config', platform: 'web', patch: { translations: ['t/*.json'] } },
    { kind: 'delete', path: 'old.txt', digest: 'sha256:' + 'a'.repeat(64), description: 'drop' },
  ];

  it('round-trips deep-equal and writes the diff file', async () => {
    await writeRepoFile(root, CONFIG_PATH, webConfig());
    const plan = withDigest({ ...basePlan(steps), base: { 'a.txt': null, 'package.json': 'sha256:' + 'b'.repeat(64) }, notes: ['n'], next: ['go'] });
    await writePlan(root, plan);
    expect(await readPlan(root)).toEqual(plan);
    const tree = await readTree(root);
    expect(Object.keys(tree)).toContain(PLAN_PATH);
    expect(tree[PLAN_DIFF_PATH]).toContain('+++ b/a.txt');
  });

  it("throws 'missing' without a file", async () => {
    await expect(readPlan(root)).rejects.toMatchObject({ name: 'PlanError', code: 'missing' });
  });

  it("throws 'invalid' on bad JSON, an unknown kind and unsafe paths", async () => {
    await writeFileSafe(root, PLAN_PATH, '{nope');
    await expect(readPlan(root)).rejects.toMatchObject({ code: 'invalid' });
    const unknownKind = withDigest({ ...basePlan(), steps: [{ kind: 'explode', path: 'a' } as unknown as ApplyStep] });
    await writeFileSafe(root, PLAN_PATH, prettyJson(unknownKind));
    await expect(readPlan(root)).rejects.toMatchObject({ code: 'invalid' });
    for (const bad of ['../x', '/abs/x', 'a\\b']) {
      const p = withDigest(basePlan([{ kind: 'create', path: bad, contents: '', owner: 'project' }]));
      await writeFileSafe(root, PLAN_PATH, prettyJson(p));
      await expect(readPlan(root)).rejects.toMatchObject({ code: 'invalid' });
    }
    const badBase = withDigest({ ...basePlan(), base: { '../x': null } });
    await writeFileSafe(root, PLAN_PATH, prettyJson(badBase));
    await expect(readPlan(root)).rejects.toMatchObject({ code: 'invalid' });
  });

  it("throws 'tampered' after a step's contents are edited", async () => {
    const plan = basePlan([{ kind: 'create', path: 'a.txt', contents: 'A\n', owner: 'kit' }]);
    await writePlan(root, plan);
    const text = await readTextSafe(root, PLAN_PATH);
    await writeFileSafe(root, PLAN_PATH, text.replace('A\\n', 'B\\n'));
    const err = await readPlan(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as PlanError).code).toBe('tampered');
  });
});

describe('renderPlanDiff', () => {
  let root = '';
  beforeEach(async () => {
    root = await makeRepo({
      [CONFIG_PATH]: webConfig(),
      'AGENTS.md': '# Team\n\nOwn text\n',
      'old.txt': 'gone\n',
      'package.json': '{\n  "name": "x"\n}\n',
    });
  });
  afterEach(async () => {
    await removeRepo(root);
  });

  it('renders each step kind', async () => {
    const plan = basePlan([
      { kind: 'create', path: 'new.txt', contents: 'hello\n', owner: 'kit' },
      { kind: 'integrate', path: 'package.json', before: '{\n  "name": "x"\n}\n', after: '{\n  "name": "y"\n}\n', description: 'rename' },
      { kind: 'delete', path: 'old.txt', digest: 'sha256:' + 'c'.repeat(64), description: 'remove old' },
      { kind: 'run', command: ['npm', 'install'], description: 'install deps' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'rules here' },
      { kind: 'set-platform-config', platform: 'web', patch: { translations: ['src/i18n/*.json'] } },
    ]);
    const out = await renderPlanDiff(root, plan);
    expect(out).toContain('--- /dev/null');
    expect(out).toContain('+++ b/new.txt');
    expect(out).toContain('-  "name": "x"');
    expect(out).toContain('+  "name": "y"');
    expect(out).toContain('--- a/old.txt');
    expect(out).toContain('+++ /dev/null');
    expect(out).toContain('$ npm install');
    // managed block: the whole host file appears, before and after
    expect(out).toContain(' # Team');
    expect(out).toContain(' Own text');
    expect(out).toContain('+<!-- izzy-ds:begin izzy-ds -->');
    expect(out).toContain('+rules here');
    // set-platform-config: before and after of the config
    expect(out).toContain(`--- a/${CONFIG_PATH}`);
    expect(out).toContain('+++ b/' + CONFIG_PATH);
    expect(out).toContain('+        "src/i18n/*.json"');
  });

  it('treats an integrate with before "" as an absent file', async () => {
    const out = await renderPlanDiff(root, basePlan([{ kind: 'integrate', path: 'fresh.json', before: '', after: '{}\n', description: 'x' }]));
    expect(out).toContain('--- /dev/null');
    expect(out).toContain('+++ b/fresh.json');
  });

  it('lists hooks and conflicts', async () => {
    const plan = withDigest({
      ...basePlan(),
      hooks: [{ agent: 'claude-code', owner: 'izzy-ds', file: '.claude/settings.json', event: 'PostToolUse', matcher: 'Edit|Write', command: 'node ./node_modules/izzy-ds/dist/cli/index.js hook', timeout: 30 }],
      conflicts: [{ path: 'CODEOWNERS', reason: 'already has a block' }],
    });
    const out = await renderPlanDiff(root, plan);
    expect(out).toContain('## Hooks this plan installs');
    expect(out).toContain('node ./node_modules/izzy-ds/dist/cli/index.js hook');
    expect(out).toContain('## Conflicts (not applied)');
    expect(out).toContain('CODEOWNERS: already has a block');
  });
});
