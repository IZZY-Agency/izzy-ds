// Repos, specs, configs, registries and adapter answers below are test inputs.
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as graphModule from '../../src/check/graph.js';
import { getGraph } from '../../src/check/graph.js';
import { prepareAdapters, type SelectedCoreCheckContext } from '../../src/check/prepare.js';
import type { Adapter } from '../../src/core/adapter.js';
import type { Config } from '../../src/core/config.js';
import type { Spec } from '../../src/core/seams.js';
import type { CheckUnitResult, Platform } from '../../src/core/types.js';
import { createIosAdapter } from '../../src/adapters/ios/index.js';
import { checkAllowlist, ownedFiles } from '../../src/spec/allowlist.js';
import { createSpecIntegrityCheck } from '../../src/spec/integrity.js';
import { checkerAnswer, ctx as iosCtx, deps as iosDeps, tools } from '../adapters/ios/source/support.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';

// lets one test make the graph build fail; every other test gets the real getGraph
const graphControl = vi.hoisted(() => ({ fail: false }));
vi.mock('../../src/check/graph.js', async (orig) => {
  const actual = await orig<typeof graphModule>();
  return { ...actual, getGraph: (...a: Parameters<typeof actual.getGraph>) => (graphControl.fail ? Promise.reject(new Error('graph failed')) : actual.getGraph(...a)) };
});

const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: [],
  components: ['src/components/*.tsx'],
  galleries: ['src/components/<component>.stories.tsx'],
};
const IOS = {
  level: 'baseline',
  source: ['ios/**/*.swift'],
  generated: [],
  components: ['ios/Components/*.swift'],
  galleries: ['ios/Gallery/<component>Gallery.swift'],
};
const TOKENS = ['color.action.primary', 'color.text.on-action', 'radius.control', 'space.inline.md'];
const BTN = 'src/components/Button.tsx';
const ICO = 'src/components/Icon.tsx';
const SPEC_BTN = 'specs/components/button.md';

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

interface Setup {
  specs: Spec[];
  files?: string[];
  aliases?: Record<string, string[]>;
  adapters?: Adapter[];
  config?: Config;
  selection?: { platforms: Platform[]; host: NodeJS.Platform };
  unlisted?: string[]; // folders that can be entered and not listed (mode 311) while the check runs
}
async function run(s: Setup): Promise<{ units: CheckUnitResult[]; root: string; ctx: SelectedCoreCheckContext }> {
  const files = s.files ?? [BTN, ICO];
  const root = await makeRepo(Object.fromEntries(files.map((f) => [f, 'x\n'])));
  cleanup.push(root);
  const config = s.config ?? testConfig({ platforms: { web: WEB }, outputs: ['web'] });
  const ctx: SelectedCoreCheckContext = {
    root, config, registry: testRegistry(TOKENS, s.aliases), specs: s.specs, tier: 'pr', scope: { all: true },
    selection: s.selection ?? { platforms: ['web'], host: process.platform },
  };
  for (const dir of s.unlisted ?? []) chmodSync(path.join(root, dir), 0o311);
  try {
    const units = await createSpecIntegrityCheck({ adapters: () => s.adapters ?? [] }).run(ctx);
    return { units, root, ctx };
  } finally {
    for (const dir of s.unlisted ?? []) chmodSync(path.join(root, dir), 0o755);
  }
}
const unitOf = (units: CheckUnitResult[], id: string): CheckUnitResult => {
  const u = units.find((x) => x.unit === id);
  if (!u) throw new Error(`no unit ${id} in ${units.map((x) => x.unit).join(', ')}`);
  return u;
};
const web = (init: StubInit): StubAdapter => stubAdapter('web', init);
const button = (tokens: string[], builtFrom: string[] = []): Spec =>
  testSpec({ name: 'Button', builtFrom, tokens: { web: tokens }, implementations: { web: BTN } });
const icon = (tokens: string[]): Spec => testSpec({ name: 'Icon', tokens: { web: tokens }, implementations: { web: ICO } });

describe('per-platform token allowlist', () => {
  it('a token the allowlist lacks -> web/spec-token-not-allowed on the file that uses it', async () => {
    const { units } = await run({
      specs: [button(['space.inline.md'])],
      adapters: [web({ tokenUsage: { [BTN]: ['space.inline.md', 'radius.control'] } })],
    });
    const u = unitOf(units, 'web:spec:Button');
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'web/spec-token-not-allowed', scope: 'web', stage: 'spec', file: BTN, snippet: 'radius.control', symbol: 'Button',
    });
  });

  it('a listed token nothing uses -> web/spec-token-stale on the spec', async () => {
    const { units } = await run({
      specs: [button(['space.inline.md'])],
      adapters: [web({ tokenUsage: { [BTN]: [] } })],
    });
    const u = unitOf(units, 'web:spec:Button');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'web/spec-token-stale', scope: 'web', stage: 'spec', file: SPEC_BTN, snippet: 'space.inline.md', symbol: 'tokens.web',
    });
  });

  it('a token used only by a built-from child: required in the child, stale in the parent', async () => {
    const usage = { [BTN]: [], [ICO]: ['color.text.on-action'] };
    const deps = { [BTN]: [ICO] };
    const wrong = await run({ specs: [button(['color.text.on-action'], ['Icon']), icon([])], adapters: [web({ tokenUsage: usage, dependencies: deps })] });
    expect(unitOf(wrong.units, 'web:spec:Button').findings.map((f) => [f.rule, f.snippet])).toEqual([['web/spec-token-stale', 'color.text.on-action']]);
    expect(unitOf(wrong.units, 'web:spec:Icon').findings.map((f) => [f.rule, f.file, f.snippet])).toEqual([
      ['web/spec-token-not-allowed', ICO, 'color.text.on-action'],
    ]);
    const right = await run({ specs: [button([], ['Icon']), icon(['color.text.on-action'])], adapters: [web({ tokenUsage: usage, dependencies: deps })] });
    expect(unitOf(right.units, 'web:spec:Button').findings).toEqual([]);
    expect(unitOf(right.units, 'web:spec:Icon').findings).toEqual([]);
  });

  it('a token alias returned by tokenUsage counts as its token', async () => {
    const { units } = await run({
      specs: [button(['space.inline.md'])],
      aliases: { 'space.inline.md': ['--izzy-legacy-gap'] },
      adapters: [web({ tokenUsage: { [BTN]: ['--izzy-legacy-gap'] } })],
    });
    expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
  });

  it('the dotted name and the CSS variable both count as the token', async () => {
    const { units } = await run({
      specs: [button(['radius.control'])],
      adapters: [web({ tokenUsage: { [BTN]: ['radius.control', '--izzy-radius-control'] } })],
    });
    expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
  });

  it('ios with dependencies null: only Button.swift is read for Button', async () => {
    const swift = 'ios/Components/Button.swift';
    const ios = stubAdapter('ios', { dependencies: null, tokenUsage: { [swift]: ['radius.control'] } });
    const { units } = await run({
      files: [swift],
      config: testConfig({ platforms: { ios: IOS }, outputs: ['ios'] }),
      specs: [testSpec({ name: 'Button', platforms: ['ios'], tokens: { ios: ['radius.control'] }, implementations: { ios: swift } })],
      adapters: [ios],
      selection: { platforms: ['ios'], host: 'darwin' },
    });
    const usageCalls = ios.calls.filter((c) => c.method === 'tokenUsage');
    expect(usageCalls).toHaveLength(1);
    expect(usageCalls[0]?.files).toEqual([swift]);
    expect(unitOf(units, 'ios:spec:Button').findings).toEqual([]);
  });

  it('a helper imported only by Button counts for Button', async () => {
    const helper = 'src/components/helper.ts';
    const { units } = await run({
      files: [BTN, ICO, helper],
      specs: [button([])],
      adapters: [web({ tokenUsage: { [helper]: ['radius.control'] }, dependencies: { [BTN]: [helper] } })],
    });
    const f = unitOf(units, 'web:spec:Button').findings;
    expect(f.map((x) => [x.rule, x.file, x.snippet])).toEqual([['web/spec-token-not-allowed', helper, 'radius.control']]);
  });

  it('unresolved web (dependencies null): no stale finding, not-allowed is kept', async () => {
    const helper = 'src/components/helper.ts';
    const { units } = await run({
      files: [BTN, ICO, helper],
      specs: [button(['space.inline.md'])],
      adapters: [web({ dependencies: null, tokenUsage: { [BTN]: [], [helper]: ['space.inline.md', 'radius.control'] } })],
    });
    // helper.ts isn't owned (no closure), so space.inline.md looks unused; that must not be reported as stale
    expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
    const { units: u2 } = await run({
      specs: [button([])],
      adapters: [web({ dependencies: null, tokenUsage: { [BTN]: ['radius.control'] } })],
    });
    expect(unitOf(u2, 'web:spec:Button').findings.map((f) => f.rule)).toEqual(['web/spec-token-not-allowed']);
  });

  // issue #121: the iOS usage list has no entry for a file its walk could not reach. The real list, with a fake checker.
  const asUser = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod keeps a non-root user out
  it.skipIf(!asUser)('iOS, the implementation in a folder that cannot be listed: its tokens are not called stale, those of a file that was read are', async () => {
    const [locked, read] = ['ios/Locked/Button.swift', 'ios/App/Icon.swift'];
    const ios = stubAdapter('ios', { dependencies: null });
    const { exec } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.map((f) => [f, []])) })) });
    ios.tokenUsage = (c, files, onUnread) => createIosAdapter(() => iosDeps(exec)).tokenUsage(iosCtx(c.root), files, onUnread);
    const setup = (): Setup => ({ // its own config each time: the graph is kept by it
      files: [locked, read],
      specs: [['Button', locked], ['Icon', read]].map(([name, file]) => testSpec({ name: name!, platforms: ['ios'], tokens: { ios: ['radius.control'] }, implementations: { ios: file! } })),
      adapters: [ios],
      config: testConfig({ platforms: { ios: IOS }, outputs: ['ios'] }),
      selection: { platforms: ['ios'], host: 'darwin' },
    });
    const stale = (units: CheckUnitResult[]) => ['Button', 'Icon'].map((n) => unitOf(units, `ios:spec:${n}`).findings.map((f) => [f.rule, f.snippet]));
    const found = [['ios/spec-token-stale', 'radius.control']];
    expect(stale((await run(setup())).units)).toEqual([found, found]);
    expect(stale((await run({ ...setup(), unlisted: ['ios/Locked'] })).units)).toEqual([[], found]);
    expect(stale((await run({ ...setup(), unlisted: ['ios'] })).units)).toEqual([[], []]);
  });

  // review 2 of #273, finding 5: only a gap of the usage walk itself, over a file it would have taken, leaves usage unknown
  it.skipIf(!asUser)('iOS, an implementation the source globs do not reach: stale as before, whatever another walk could not list', async () => {
    const file = 'ios/Copy/Button.swift';
    const stale = async (source: string[], translations: string[], unlisted: string[]) => {
      const ios = stubAdapter('ios', { dependencies: null });
      ios.tokenUsage = (c, files, onUnread) => createIosAdapter(() => iosDeps(tools().exec)).tokenUsage(iosCtx(c.root, { source, translations }), files, onUnread);
      const { units } = await run({
        files: [file, 'ios/App/A.swift'],
        specs: [testSpec({ name: 'Button', platforms: ['ios'], tokens: { ios: ['radius.control'] }, implementations: { ios: file } })],
        adapters: [ios],
        config: testConfig({ platforms: { ios: { ...IOS, source, translations, components: [], galleries: ['ios/Copy/*Gallery.swift'] } }, outputs: ['ios'] }),
        selection: { platforms: ['ios'], host: 'darwin' },
        unlisted,
      });
      return unitOf(units, 'ios:spec:Button').findings.map((f) => f.rule);
    };
    const found = ['ios/spec-token-stale'];
    const [app, copy] = [['ios/App/**/*.swift'], ['ios/Copy/**/*.xcstrings']];
    expect(await stale(app, copy, [])).toEqual(found);
    expect(await stale(app, copy, ['ios/Copy'])).toEqual(found);
    expect(await stale(app, copy, ['ios/App'])).toEqual(found);
    expect(await stale(['ios/**/*View.swift'], copy, ['ios/Copy'])).toEqual(found); // the walk met the folder, for other files
    expect(await stale(['ios/**/*.swift'], copy, ['ios/Copy'])).toEqual([]);
  });

  it.skipIf(!asUser)('a file that was read by its path keeps its stale tokens, though its folder cannot be listed', async () => {
    const file = 'app/Locked/Button.kt';
    const { units } = await run({
      files: [file],
      specs: [testSpec({ name: 'Button', platforms: ['android'], tokens: { android: ['radius.control'] }, implementations: { android: file } })],
      adapters: [stubAdapter('android', { dependencies: null, tokenUsage: { [file]: [] } })],
      config: testConfig({ platforms: { android: { ...IOS, source: ['app/**/*.kt'], components: [], galleries: [] } }, outputs: ['android'] }),
      selection: { platforms: ['android'], host: process.platform },
      unlisted: ['app/Locked'],
    });
    expect(unitOf(units, 'android:spec:Button').findings.map((f) => f.rule)).toEqual(['android/spec-token-stale']);
  });

  it.skipIf(!asUser)("a folder that only another platform's walk could not list says nothing of this one's", async () => {
    const file = 'shared/Locked/Button.swift';
    const platform = { ...IOS, components: [], galleries: [] };
    const { units } = await run({
      files: [file],
      specs: [testSpec({ name: 'Button', platforms: ['ios'], tokens: { ios: ['radius.control'] }, implementations: { ios: file } })],
      adapters: [stubAdapter('ios', { dependencies: null, tokenUsage: {} }), stubAdapter('android', { dependencies: null })],
      config: testConfig({ platforms: { ios: platform, android: { ...platform, source: ['shared/**/*.kt'] } }, outputs: ['ios', 'android'] }),
      selection: { platforms: ['ios', 'android'], host: 'darwin' },
      unlisted: ['shared/Locked'],
    });
    expect(unitOf(units, 'ios:spec:Button').findings.map((f) => f.rule)).toEqual(['ios/spec-token-stale']);
  });

  it('a file with no usage and no folder that could not be listed: its tokens are stale', async () => {
    const { units } = await run({ specs: [button(['space.inline.md'])], adapters: [web({ tokenUsage: {} })] });
    expect(unitOf(units, 'web:spec:Button').findings.map((f) => f.rule)).toEqual(['web/spec-token-stale']);
  });

  it('a failed graph build: falls back to the implementation file, no stale finding', async () => {
    graphControl.fail = true;
    try {
      const { units } = await run({ specs: [button(['space.inline.md'])], adapters: [web({ tokenUsage: { [BTN]: [] } })] });
      expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
      const { units: u2 } = await run({ specs: [button([])], adapters: [web({ tokenUsage: { [BTN]: ['radius.control'] } })] });
      expect(unitOf(u2, 'web:spec:Button').findings.map((f) => f.rule)).toEqual(['web/spec-token-not-allowed']);
    } finally {
      graphControl.fail = false;
    }
  });

  it('a file shared by two components, neither built from the other, is owned by both', async () => {
    const shared = 'src/components/shared.ts';
    const adapter = web({ tokenUsage: { [shared]: ['radius.control'] }, dependencies: { [BTN]: [shared], [ICO]: [shared] } });
    const { units } = await run({
      files: [BTN, ICO, shared],
      specs: [button([]), icon([])],
      adapters: [adapter],
    });
    for (const name of ['Button', 'Icon']) {
      expect(unitOf(units, `web:spec:${name}`).findings.map((f) => [f.rule, f.file])).toEqual([['web/spec-token-not-allowed', shared]]);
    }
  });

  it('a file shared by a parent and the child it is built from goes to the child only', async () => {
    const shared = 'src/components/shared.ts';
    const adapter = web({ tokenUsage: { [shared]: ['radius.control'] }, dependencies: { [BTN]: [ICO, shared], [ICO]: [shared] } });
    const { units } = await run({
      files: [BTN, ICO, shared],
      specs: [button([], ['Icon']), icon(['radius.control'])],
      adapters: [adapter],
    });
    expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
    expect(unitOf(units, 'web:spec:Icon').findings).toEqual([]);
  });

  it('cycle Button <-> Icon: each spec owns only its own file', async () => {
    const adapter = web({ dependencies: { [BTN]: [ICO], [ICO]: [BTN] } });
    const specs = [button([], ['Icon']), icon([])];
    const root = await makeRepo({ [BTN]: 'x\n', [ICO]: 'x\n' });
    cleanup.push(root);
    const config = testConfig({ platforms: { web: WEB }, outputs: ['web'] });
    const { ready } = prepareAdapters({
      root, cli: 'npx izzy-ds@0.0.0', config, registry: testRegistry(TOKENS), specs, tier: 'pr', scope: { all: true }, adapters: [adapter], platforms: ['web'], host: process.platform,
    });
    const g = await getGraph({ root, config, specs, prepared: ready });
    expect(g.components.Button?.inputs.web?.implementation).toEqual([BTN, ICO]);
    expect(ownedFiles(g, 'web', 'Button')).toEqual([BTN]);
    expect(ownedFiles(g, 'web', 'Icon')).toEqual([ICO]);
  });

  it('tokenUsage throwing -> error unit web:spec:token-usage and no allowlist findings', async () => {
    const { units } = await run({ specs: [button(['space.inline.md'])], adapters: [web({ tokenUsage: new Error('boom') })] });
    const u = unitOf(units, 'web:spec:token-usage');
    expect(u).toMatchObject({ scope: 'web', stage: 'spec', outcome: 'error', detail: 'boom' });
    expect(unitOf(units, 'web:spec:Button').findings).toEqual([]);
  });

  it('off-host adapter: not-run web:spec:token-usage, tokenUsage never called, missing implementation still reported', async () => {
    const ios = stubAdapter('ios', { hosts: ['darwin'] });
    const { units } = await run({
      files: [],
      config: testConfig({ platforms: { ios: IOS }, outputs: ['ios'] }),
      specs: [testSpec({ name: 'Button', platforms: ['ios'], tokens: { ios: [] }, implementations: { ios: 'ios/Components/Button.swift' } })],
      adapters: [ios],
      selection: { platforms: ['ios'], host: 'linux' },
    });
    expect(unitOf(units, 'ios:spec:token-usage')).toMatchObject({
      scope: 'ios', stage: 'spec', outcome: 'not-run', requires: 'ci-environment', detail: 'runs on darwin',
    });
    expect(ios.calls.filter((c) => c.method === 'tokenUsage')).toEqual([]);
    expect(unitOf(units, 'ios:spec:Button').findings.map((f) => f.rule)).toEqual(['ios/spec-implementation-missing']);
  });
});

describe('checkAllowlist', () => {
  const registry = testRegistry(TOKENS, { 'space.inline.md': ['--izzy-legacy-gap'] });
  it('reports the first sorted owned file per token, sorted by token, and the stale entries sorted', () => {
    const r = checkAllowlist(
      ['space.inline.md', 'color.action.primary'],
      ['b.ts', 'a.ts'],
      { 'b.ts': ['radius.control', 'color.text.on-action'], 'a.ts': ['radius.control'], 'z.ts': ['space.inline.md'] },
      registry,
    );
    expect(r.notAllowed).toEqual([
      { token: 'color.text.on-action', file: 'b.ts' },
      { token: 'radius.control', file: 'a.ts' },
    ]);
    expect(r.stale).toEqual(['color.action.primary', 'space.inline.md']);
  });
});
