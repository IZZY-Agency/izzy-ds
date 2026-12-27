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

describe('prettyJson with __proto__', () => {
  it('prints and hashes an own __proto__ key', () => {
    const evil = JSON.parse('{"a":1,"__proto__":{"x":1}}');
    expect(prettyJson(evil)).toContain('"__proto__"');
    expect(prettyJson(evil)).not.toBe(prettyJson({ a: 1 }));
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

describe('planDigest and stale digests', () => {
  it('changes when a __proto__ key is added', () => {
    const plan = basePlan();
    const { digest: _d, ...rest } = plan;
    const evil = JSON.parse(JSON.stringify(rest).replace('{', '{"__proto__":{"x":1},')) as Omit<Plan, 'digest'>;
    expect(Object.keys(evil)).toContain('__proto__');
    expect(planDigest(evil)).not.toBe(planDigest(rest));
  });
  it('ignores a stale digest field', () => {
    const plan = basePlan();
    const { digest: _d, ...rest } = plan;
    expect(planDigest({ ...rest, digest: 'sha256:stale' } as Plan)).toBe(planDigest(rest));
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

  it("throws 'tampered' when the stored digest is wrong", async () => {
    const plan = { ...basePlan([{ kind: 'create', path: 'a.txt', contents: 'A\n', owner: 'kit' }]), digest: 'sha256:' + '0'.repeat(64) };
    await writeFileSafe(root, PLAN_PATH, prettyJson(plan));
    await expect(readPlan(root)).rejects.toMatchObject({ code: 'tampered' });
  });

  it('refuses __proto__, constructor and prototype keys anywhere, naming the path', async () => {
    const plan = basePlan([{ kind: 'run', command: ['npm', 'install'], description: 'x' }]);
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const text = prettyJson(plan).replace('"description": "x"', `"description": "x", "${key}": 1`);
      expect(text).toContain(key);
      await writeFileSafe(root, PLAN_PATH, text);
      const err = await readPlan(root).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      expect((err as PlanError).message).toContain(key);
      expect((err as PlanError).message).toContain('steps.0');
    }
  });

  it('refuses a bad managed-block marker and control or bidi characters in block text', async () => {
    const bad: ApplyStep[] = [
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'Bad Marker', block: 'x' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block: 'a\u001b[2Jb' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block: 'a\u202eb' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block: 'a\rb' },
      { kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block: '```js\ncode' },
    ];
    for (const b of bad) {
      await writeFileSafe(root, PLAN_PATH, prettyJson(withDigest(basePlan([b]))));
      await expect(readPlan(root)).rejects.toMatchObject({ code: 'invalid' });
    }
    for (const block of ['a\tb\nc', '```sh\nx\n```']) {
      await writeFileSafe(root, PLAN_PATH, prettyJson(withDigest(basePlan([{ kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block }]))));
      await expect(readPlan(root)).resolves.toBeDefined();
    }
    // a non-markdown host takes any fence text
    await writeFileSafe(root, PLAN_PATH, prettyJson(withDigest(basePlan([{ kind: 'managed-block', path: '.gitignore', marker: 'ok', block: '```js' }]))));
    await expect(readPlan(root)).resolves.toBeDefined();
    // the error names the step
    await writeFileSafe(root, PLAN_PATH, prettyJson(withDigest(basePlan([{ kind: 'managed-block', path: 'AGENTS.md', marker: 'ok', block: '```js\ncode' }]))));
    await expect(readPlan(root)).rejects.toThrow(/steps\.0/);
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

  // PR #21 Opus pass, area 1 (fix 2b): after '' is a removal, as finalizePlan, ownership and apply read it
  it('renders an integrate with after "" as a removal, and later steps on that path against an absent file', async () => {
    const out = await renderPlanDiff(
      root,
      basePlan([
        { kind: 'integrate', path: 'package.json', before: '{\n  "name": "x"\n}\n', after: '', description: 'undo' },
        { kind: 'create', path: 'package.json', contents: '{}\n', owner: 'project' },
      ]),
    );
    const rest = out.split('# undo')[1]!;
    // the removal: a/ to /dev/null; then the create: /dev/null to b/, against an absent file
    expect(rest).toMatch(/--- a\/package\.json\n\+\+\+ \/dev\/null\n[\s\S]*--- \/dev\/null\n\+\+\+ b\/package\.json/);
    expect(rest.match(/\+\+\+ b\/package\.json/g)).toHaveLength(1);
  });

  // fix 2b: a parent that is a file (ENOTDIR) is an absent file, as finalizePlan reads it
  it('treats a path under a file (ENOTDIR) as absent', async () => {
    await writeRepoFile(root, '.github', 'not a folder\n');
    const out = await renderPlanDiff(root, basePlan([{ kind: 'managed-block', path: '.github/CODEOWNERS', marker: 'izzy-ds', block: '* @team' }]));
    expect(out).toContain('--- /dev/null');
    expect(out).toContain('+++ b/.github/CODEOWNERS');
  });

  // fix 2b: a diff that can't be rendered leaves neither plan.json nor plan.diff
  it('writePlan renders the diff before it writes either file', async () => {
    const plan = basePlan([{ kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'x' }]);
    await writeRepoFile(root, 'AGENTS.md', '<!-- izzy-ds:begin izzy-ds -->\nunbalanced\n');
    await expect(writePlan(root, plan)).rejects.toThrow();
    await expect(readTextSafe(root, PLAN_PATH)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readTextSafe(root, PLAN_DIFF_PATH)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // Review L05 (a): each argument of a run is shown so its limits can be read. One the allowlist's characters cover
  // ([A-Za-z0-9@._/:=,+-]) is shown as it is, so no allowlisted command's preview changes; any other is a shell word.
  // The Xcode names are test inputs.
  it('shows a run argument with a space as one quoted word, and the others as they are', async () => {
    const plan = basePlan([
      { kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-project', 'My App.xcodeproj'], description: 'resolve' },
      { kind: 'run', command: ['xcodebuild', '-resolvePackageDependencies', '-workspace', 'App.xcworkspace', '-scheme', 'My Scheme'], description: 'resolve' },
      { kind: 'run', command: ['izzy-ds', 'build', '--only-delete=tokens-dist/css/a.css,tokens-dist/css/b.css'], description: 'build' },
      { kind: 'run', command: ['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude,codex', '--scope=project'], description: 'impeccable' },
    ]);
    const out = await renderPlanDiff(root, plan);
    expect(out).toContain("$ xcodebuild -resolvePackageDependencies -project 'My App.xcodeproj'\n");
    expect(out).toContain("$ xcodebuild -resolvePackageDependencies -workspace App.xcworkspace -scheme 'My Scheme'\n");
    expect(out).toContain('$ izzy-ds build --only-delete=tokens-dist/css/a.css,tokens-dist/css/b.css\n');
    expect(out).toContain('$ npx impeccable@4.7.0 install -y --providers=claude,codex --scope=project\n');
  });

  it('escapes control and bidi characters everywhere, one per line', async () => {
    const plan = withDigest({
      ...basePlan([
        { kind: 'create', path: 'new.txt', contents: 'a\u001b[2Jb\rc\u202ed\nline2\n', owner: 'kit' },
        { kind: 'run', command: ['echo', 'x\u001b[1Ay\u202ez\rw'], description: 'd\u001b' },
        { kind: 'managed-block', path: 'AGENTS.md', marker: 'izzy-ds', block: 'ok' },
      ]),
      notes: ['n\u001b[2J'],
      next: ['go\u202e'],
      hooks: [{ agent: 'codex', owner: 'izzy-ds', file: '.codex/hooks.json', event: 'E\u001b', matcher: null, command: 'cmd\rx\u202e', timeout: 1 }],
      conflicts: [{ path: 'C\u001bODEOWNERS', reason: 'r\u0085' }],
    });
    const out = await renderPlanDiff(root, plan);
    // eslint-disable-next-line no-control-regex
    expect(out).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/);
    expect(out).toContain('a\\u001b[2Jb\\u000dc\\u202ed');
    // review L05: an argument the run allowlist's characters don't cover is one word of the reader's shell (printedWord), each
    // unsafe character in that shell's own escape, so the raw escape never reaches the output (asserted above) and the word stays one
    expect(out).toContain(
      process.platform === 'win32'
        ? '$ echo "x$([char]0x001b)[1Ay$([char]0x202e)z$([char]0x000d)w"'
        : `$ echo 'x'"$(printf '\\033')"'[1Ay'"$(printf '\\342\\200\\256')"'z'"$(printf '\\015')"'w'`,
    );
    expect(out).toContain('n\\u001b[2J');
    expect(out).toContain('go\\u202e');
    expect(out).toContain('cmd\\u000dx\\u202e');
    expect(out).toContain('C\\u001bODEOWNERS: r\\u0085');
    // the injected text stays on its own diff line
    expect(out.split('\n').filter((l) => l.startsWith('+a\\u001b'))).toHaveLength(1);
  });

  it('keeps a TAB readable and escapes U+061C, U+2028 and U+2029', async () => {
    const out = await renderPlanDiff(root, basePlan([{ kind: 'create', path: 'new.txt', contents: 'a\tb\u061cc\u2028d\u2029e\n', owner: 'kit' }]));
    expect(out).toContain('+a\tb\\u061cc\\u2028d\\u2029e');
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
