// Repos, specs, configs and registries below are test inputs.
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { coreChecks } from '../../src/check/core-checks.js';
import { getGraph } from '../../src/check/graph.js';
import { prepareAdapters, type SelectedCoreCheckContext } from '../../src/check/prepare.js';
import type { Adapter } from '../../src/core/adapter.js';
import type { Config } from '../../src/core/config.js';
import type { Registry } from '../../src/core/registry.js';
import type { Spec } from '../../src/core/seams.js';
import type { CheckUnitResult, Platform } from '../../src/core/types.js';
import { createSpecIntegrityCheck, findCycles, specIntegrityCheck } from '../../src/spec/integrity.js';
import { renderSpecIndex } from '../../src/spec/index-md.js';
import { loadSpecs } from '../../src/spec/load.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { formsAreOne } from '../support/unicode.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter } from '../support/stub-adapter.js';
import { tempDir } from '../helpers/temp.js';

const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: ['src/generated/**'],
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
const registry = (): Registry => testRegistry(TOKENS);

const BUTTON = testSpec({
  name: 'Button',
  builtFrom: ['Icon'],
  tokens: { web: TOKENS },
  implementations: { web: 'src/components/Button.tsx' },
});
const ICON = testSpec({ name: 'Icon', tokens: { web: [] }, implementations: { web: 'src/components/Icon.tsx' } });

function specText(s: Spec): string {
  const lines = [
    '---',
    `spec: ${s.kind === 'component' ? 'izzy-ds/component@1' : 'izzy-ds/pattern@1'}`,
    `name: ${s.name}`,
    `status: ${s.status}`,
    `platforms: [${s.platforms.join(', ')}]`,
    `built-from: [${s.builtFrom.join(', ')}]`,
    'tokens:',
    ...Object.entries(s.tokens).map(([p, names]) => `  ${p}: [${(names ?? []).join(', ')}]`),
    `states: [${s.states.join(', ')}]`,
    ...(s.kind === 'component'
      ? ['a11y:', '  role: button', `  min-target: { ${s.platforms.map((p) => `${p}: ${{ web: '24px', ios: '44pt', android: '48dp' }[p]}`).join(', ')} }`, 'i18n:', '  expansion: 40%', '  rtl: mirror-icon-only']
      : []),
    'implementations:',
    ...Object.entries(s.implementations).map(([p, v]) => `  ${p}: ${v}`),
    'fixtures: []',
    '---',
    '',
    `# ${s.name}`,
    '',
    ...['Purpose', 'Anatomy', 'Variants and states', 'Accessibility', 'Internationalisation', 'Platform mapping', "Do's and don'ts"].flatMap(
      (h) => [`## ${h}`, '', `${s.builtFrom.join(' ')} ${s.states.join(' ')} text`, ''],
    ),
  ];
  return lines.join('\n');
}

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

interface Setup {
  specs?: Spec[];
  config?: Config;
  registry?: Registry | null;
  adapters?: Adapter[];
  extraFiles?: Record<string, string>;
  index?: string | null;
  selection?: { platforms: Platform[]; host: NodeJS.Platform };
  readOnly?: true;
}
async function run(setup: Setup = {}): Promise<{ units: CheckUnitResult[]; root: string; web: StubAdapter }> {
  const specs = setup.specs ?? [BUTTON, ICON];
  const files: Record<string, string> = {
    'src/components/Button.tsx': 'export const Button = 1;\n',
    'src/components/Icon.tsx': 'export const Icon = 1;\n',
    'src/components/Button.stories.tsx': 'stories\n',
    ...setup.extraFiles,
  };
  for (const s of specs) files[s.file] = specText(s);
  const root = await makeRepo(files);
  cleanup.push(root);
  const config = setup.config ?? testConfig({ platforms: { web: WEB }, outputs: ['web'] });
  const loaded = await loadSpecs(root);
  expect(loaded.problems).toEqual([]);
  if (setup.index !== null) await writeRepoFile(root, 'specs/index.md', setup.index ?? renderSpecIndex(loaded.specs, 'specs'));
  const web = stubAdapter('web', { tokenUsage: { 'src/components/Button.tsx': TOKENS, 'src/components/Icon.tsx': [] } });
  const adapters = setup.adapters ?? [web];
  const check = createSpecIntegrityCheck({ adapters: () => adapters });
  const ctx: SelectedCoreCheckContext = {
    root,
    config,
    registry: setup.registry === undefined ? registry() : setup.registry,
    specs: loaded.specs,
    tier: 'pr',
    scope: { all: true },
    selection: setup.selection ?? { platforms: ['web'], host: process.platform },
    ...(setup.readOnly ? { readOnly: true } : {}),
  };
  return { units: await check.run(ctx), root, web };
}
const byUnit = (units: CheckUnitResult[], id: string): CheckUnitResult => {
  const u = units.find((x) => x.unit === id);
  if (!u) throw new Error(`no unit ${id} in ${units.map((x) => x.unit).join(', ')}`);
  return u;
};

describe('spec integrity check', () => {
  it('a valid repo -> every unit passes', async () => {
    const { units } = await run();
    expect(units.map((u) => u.unit).sort()).toEqual(
      ['core:spec:Button', 'core:spec:Icon', 'core:spec:cycles', 'core:spec:index', 'web:spec:Button', 'web:spec:Icon', 'web:spec:coverage'],
    );
    for (const u of units) {
      expect(u.stage).toBe('spec');
      expect(u.outcome).toBe('pass');
      expect(u.findings).toEqual([]);
    }
    expect(byUnit(units, 'web:spec:Button').scope).toBe('web');
    expect(byUnit(units, 'core:spec:Button').scope).toBe('core');
  });

  it('is named spec-integrity, stage spec, and registered in coreChecks', () => {
    expect(specIntegrityCheck.name).toBe('spec-integrity');
    expect(specIntegrityCheck.stage).toBe('spec');
    expect(coreChecks).toContain(specIntegrityCheck);
  });

  it('tokens.web: [color.amber.400] -> core/spec-token-unknown', async () => {
    const button = { ...BUTTON, tokens: { web: ['color.amber.400'] } };
    const { units } = await run({ specs: [button, ICON] });
    const u = byUnit(units, 'core:spec:Button');
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'core/spec-token-unknown', scope: 'core', stage: 'spec', file: 'specs/components/button.md',
      snippet: 'color.amber.400', symbol: 'tokens.web',
    });
  });

  it('registry null -> error unit core:spec:registry, and web:spec:coverage still runs', async () => {
    const { units } = await run({ registry: null });
    const u = byUnit(units, 'core:spec:registry');
    expect(u).toMatchObject({ scope: 'core', stage: 'spec', outcome: 'error', detail: 'registry not available' });
    expect(byUnit(units, 'web:spec:coverage').outcome).toBe('pass');
    expect(byUnit(units, 'core:spec:Button').outcome).toBe('pass');
  });

  it('a missing implementation -> web/spec-implementation-missing on web:spec:Button', async () => {
    const { units } = await run({ specs: [{ ...BUTTON, implementations: { web: 'src/components/Missing.tsx' } }, ICON] });
    const u = byUnit(units, 'web:spec:Button');
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]).toMatchObject({
      rule: 'web/spec-implementation-missing', scope: 'web', stage: 'spec', file: 'specs/components/button.md',
      snippet: 'src/components/Missing.tsx', symbol: 'implementations.web',
    });
    expect(byUnit(units, 'web:spec:Icon').outcome).toBe('pass');
  });

  it('an ios implementation in a web-only repo -> no ios unit', async () => {
    const button = { ...BUTTON, platforms: ['web' as const, 'ios' as const], tokens: { ...BUTTON.tokens, ios: [] }, implementations: { ...BUTTON.implementations, ios: 'ios/Components/Button.swift' } };
    const { units } = await run({ specs: [button, ICON] });
    expect(units.filter((u) => u.unit.startsWith('ios:'))).toEqual([]);
  });

  it('an implementation symlink resolving outside the repo -> missing with "outside the repo"', async () => {
    const outside = tempDir('izzy-ds-outside-');
    cleanup.push(outside);
    await writeFile(path.join(outside, 'Button.tsx'), 'x\n');
    const button = { ...BUTTON, implementations: { web: 'src/linked/Button.tsx' } };
    // a repo with the spec files only; the link is added before the check runs
    const root = await makeRepo({ [button.file]: specText(button), [ICON.file]: specText(ICON), 'src/components/Icon.tsx': 'x\n' });
    cleanup.push(root);
    await symlink(outside, path.join(root, 'src', 'linked'));
    const loaded = await loadSpecs(root);
    expect(loaded.problems).toEqual([]);
    const check = createSpecIntegrityCheck({ adapters: () => [stubAdapter('web')] });
    const units = await check.run({
      root, config: testConfig({ platforms: { web: WEB }, outputs: ['web'] }), registry: registry(), specs: loaded.specs, tier: 'pr', scope: { all: true },
    });
    const u = byUnit(units, 'web:spec:Button');
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]!.rule).toBe('web/spec-implementation-missing');
    expect(u.findings[0]!.message).toContain('outside the repo');
  });

  describe('implementation kinds', () => {
    // builds a repo whose Button spec points at `src/impl/Button.tsx`, lets `prepare` shape that path, then runs the check
    async function withImpl(prepare: (root: string) => Promise<void>): Promise<CheckUnitResult> {
      const button = { ...BUTTON, implementations: { web: 'src/impl/Button.tsx' } };
      const root = await makeRepo({ [button.file]: specText(button), [ICON.file]: specText(ICON), 'src/components/Icon.tsx': 'x\n' });
      cleanup.push(root);
      await prepare(root);
      const loaded = await loadSpecs(root);
      expect(loaded.problems).toEqual([]);
      const units = await createSpecIntegrityCheck({ adapters: () => [stubAdapter('web', { tokenUsage: { 'src/impl/Button.tsx': TOKENS } })] }).run({
        root, config: testConfig({ platforms: { web: WEB }, outputs: ['web'] }), registry: registry(), specs: loaded.specs, tier: 'pr', scope: { all: true },
      });
      return byUnit(units, 'web:spec:Button');
    }
    const missing = (u: CheckUnitResult, why: string): void => {
      expect(u.outcome).toBe('fail');
      expect(u.findings).toHaveLength(1);
      expect(u.findings[0]!.rule).toBe('web/spec-implementation-missing');
      expect(u.findings[0]!.message).toBe(`Button: the web implementation ${why}`);
      expect(u.findings[0]!.snippet).toBe('src/impl/Button.tsx');
    };

    it('a directory is not an implementation', async () => {
      missing(await withImpl(async (r) => void (await mkdir(path.join(r, 'src/impl/Button.tsx'), { recursive: true }))), 'is not a regular file');
    });
    it('a symlink to a directory inside the repo is not an implementation', async () => {
      missing(
        await withImpl(async (r) => {
          await mkdir(path.join(r, 'src/real'), { recursive: true });
          await mkdir(path.join(r, 'src/impl'), { recursive: true });
          await symlink(path.join(r, 'src/real'), path.join(r, 'src/impl/Button.tsx'));
        }),
        'is not a regular file',
      );
    });
    it('a dangling symlink is reported as such', async () => {
      missing(
        await withImpl(async (r) => {
          await mkdir(path.join(r, 'src/impl'), { recursive: true });
          await symlink(path.join(r, 'src/impl/nowhere.tsx'), path.join(r, 'src/impl/Button.tsx'));
        }),
        'is a dangling symlink',
      );
    });
    it('a symlink loop is reported as such', async () => {
      missing(
        await withImpl(async (r) => {
          await mkdir(path.join(r, 'src/impl'), { recursive: true });
          await symlink(path.join(r, 'src/impl/Button.tsx'), path.join(r, 'src/impl/Button.tsx'));
        }),
        'is a symlink loop',
      );
    });
    it('a symlink outside the repo reads "resolves outside the repo" without the path', async () => {
      const outside = tempDir('izzy-ds-outside-');
      cleanup.push(outside);
      await writeFile(path.join(outside, 'Button.tsx'), 'x\n');
      missing(await withImpl((r) => symlink(outside, path.join(r, 'src/impl'))), 'resolves outside the repo');
    });
    it('a symlink to a file inside the repo passes', async () => {
      const u = await withImpl(async (r) => {
        await mkdir(path.join(r, 'src/impl'), { recursive: true });
        await writeFile(path.join(r, 'src/real.tsx'), 'x\n');
        await symlink(path.join(r, 'src/real.tsx'), path.join(r, 'src/impl/Button.tsx'));
      });
      expect(u.outcome).toBe('pass');
    });
  });

  it('token-unknown findings are sorted by platform then token, without duplicates', async () => {
    const spec = testSpec({
      name: 'Button', platforms: ['web', 'ios'],
      tokens: { web: ['space.zz', 'color.bb', 'space.zz', 'color.bb'], ios: ['color.aa'] },
      implementations: { web: 'a', ios: 'b' },
    });
    const units = await createSpecIntegrityCheck({ adapters: () => [] }).run({
      root: '/nonexistent-root', config: testConfig({ platforms: { web: WEB }, outputs: ['web'] }), registry: registry(), specs: [spec], tier: 'pr', scope: { all: true },
      selection: { platforms: [], host: process.platform },
    } as SelectedCoreCheckContext);
    expect(byUnit(units, 'core:spec:Button').findings.map((f) => `${f.symbol} ${f.snippet}`)).toEqual([
      'tokens.web color.bb', 'tokens.web space.zz', 'tokens.ios color.aa',
    ]);
  });

  it('issue #172: tokenUsage and dependencies are told when the run writes nothing', async () => {
    for (const readOnly of [true, undefined] as const) {
      const seen: [string, unknown][] = [];
      const web = stubAdapter('web');
      const { tokenUsage, dependencies } = web;
      web.tokenUsage = (ctx, ...rest) => {
        seen.push(['tokenUsage', ctx.readOnly]);
        return tokenUsage.call(web, ctx, ...rest);
      };
      web.dependencies = (ctx, ...rest) => {
        seen.push(['dependencies', ctx.readOnly]);
        return dependencies.call(web, ctx, ...rest);
      };
      await run({ adapters: [web], ...(readOnly ? { readOnly } : {}) });
      expect(new Map(seen)).toEqual(new Map([['dependencies', readOnly], ['tokenUsage', readOnly]]));
    }
  });

  it('shares the graph memo: a second getGraph for the same prepared set is the same promise and calls no adapter', async () => {
    const config = testConfig({ platforms: { web: WEB }, outputs: ['web'] });
    const web = stubAdapter('web');
    const { root } = await run({ config, adapters: [web] });
    const afterCheck = web.calls.length;
    expect(web.calls.some((c) => c.method === 'dependencies')).toBe(true);
    const loaded = await loadSpecs(root);
    const { ready } = prepareAdapters({ root, cli: 'npx izzy-ds@0.0.0', config, registry: registry(), specs: loaded.specs, tier: 'pr', scope: { all: true }, adapters: [web], platforms: ['web'], host: process.platform });
    const g1 = getGraph({ root, config, specs: loaded.specs, prepared: ready });
    const g2 = getGraph({ root, config, specs: loaded.specs, prepared: ready });
    expect(g1).toBe(g2);
    await g1;
    expect(web.calls.length).toBe(afterCheck); // the check's call already built this entry
  });

  it('a component file with no spec -> web/component-without-spec', async () => {
    const { units } = await run({ extraFiles: { 'src/components/Card.tsx': 'export const Card = 1;\n' } });
    const u = byUnit(units, 'web:spec:coverage');
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({ rule: 'web/component-without-spec', scope: 'web', stage: 'spec', file: 'src/components/Card.tsx' });
  });

  // issue #277: the disk lists a name in one Unicode form, and the spec, the components glob or `generated` holds the other
  it.runIf(formsAreOne()).each([['Ico\u0302ne', 'Ic\u00f4ne'], ['Ic\u00f4ne', 'Ico\u0302ne']])('a component listed as %j whose spec names it %j has a spec', async (disk, typed) => {
    const icon = { ...ICON, implementations: { web: `src/components/${typed}.tsx` } };
    const { units } = await run({ specs: [BUTTON, icon], extraFiles: { [`src/components/${disk}.tsx`]: 'export const Icon = 1;\n' } });
    // the setup's own Icon.tsx is the one file no spec lists now
    expect(byUnit(units, 'web:spec:coverage').findings.map((f) => f.file)).toEqual(['src/components/Icon.tsx']);
  });

  it('gallery and generated files are never coverage failures', async () => {
    const { units } = await run({
      extraFiles: { 'src/components/Icon.stories.tsx': 'x\n', 'src/generated/Tokens.tsx': 'x\n' },
    });
    expect(byUnit(units, 'web:spec:coverage').outcome).toBe('pass');
  });

  it('built-from with no such spec -> core/spec-built-from-unknown', async () => {
    const { units } = await run({ specs: [{ ...BUTTON, builtFrom: ['Spinner'] }, ICON] });
    const u = byUnit(units, 'core:spec:Button');
    expect(u.outcome).toBe('fail');
    expect(u.findings[0]).toMatchObject({
      rule: 'core/spec-built-from-unknown', scope: 'core', file: 'specs/components/button.md', snippet: 'Spinner', symbol: 'built-from',
    });
  });

  it('a cycle Button -> Icon -> Button gives exactly one finding', async () => {
    const { units } = await run({ specs: [BUTTON, { ...ICON, builtFrom: ['Button'] }] });
    const u = byUnit(units, 'core:spec:cycles');
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    expect(u.findings[0]).toMatchObject({
      rule: 'core/spec-built-from-cycle', message: 'Button → Icon → Button', file: 'specs/components/button.md', symbol: 'built-from',
    });
    expect(u.findings[0]!.snippet).toBe('Button → Icon → Button');
  });

  it('a self-reference is found too', async () => {
    const { units } = await run({ specs: [BUTTON, { ...ICON, builtFrom: ['Icon'] }] });
    const u = byUnit(units, 'core:spec:cycles');
    expect(u.findings.map((f) => f.message)).toEqual(['Icon → Icon']);
    expect(u.findings[0]!.file).toBe('specs/components/icon.md');
  });

  it('findCycles returns the cycle once, whatever the spec order', () => {
    const a = testSpec({ name: 'Button', builtFrom: ['Icon'] });
    const b = testSpec({ name: 'Icon', builtFrom: ['Button'] });
    expect(findCycles([a, b])).toEqual([['Button', 'Icon']]);
    expect(findCycles([b, a])).toEqual([['Button', 'Icon']]);
    expect(findCycles([testSpec({ name: 'Icon', builtFrom: ['Icon'] })])).toEqual([['Icon']]);
    expect(findCycles([a, testSpec({ name: 'Icon' })])).toEqual([]);
    expect(findCycles([testSpec({ name: 'A', builtFrom: ['Missing'] })])).toEqual([]);
  });

  it('a stale or missing specs/index.md -> core/spec-index-stale', async () => {
    const stale = await run({ index: '# old\n' });
    const su = byUnit(stale.units, 'core:spec:index');
    expect(su.outcome).toBe('fail');
    expect(su.findings[0]).toMatchObject({ rule: 'core/spec-index-stale', scope: 'core', stage: 'spec', file: 'specs/index.md' });
    const missing = await run({ index: null });
    expect(byUnit(missing.units, 'core:spec:index').findings[0]!.rule).toBe('core/spec-index-stale');
  });

  it('role consumer -> no core:spec:index unit', async () => {
    const config = testConfig({
      role: 'consumer',
      home: { url: 'https://example.com/h.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` },
      platforms: { web: WEB },
      outputs: [],
    });
    const { units } = await run({ config, index: null });
    expect(units.map((u) => u.unit)).not.toContain('core:spec:index');
  });

  it('selection ios on a web+ios repo -> ios units only and the web stub records no call', async () => {
    const config = testConfig({ platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'] });
    const web = stubAdapter('web');
    const ios = stubAdapter('ios');
    const button = { ...BUTTON, platforms: ['web' as const, 'ios' as const], tokens: { ...BUTTON.tokens, ios: [] }, implementations: { ...BUTTON.implementations, ios: 'ios/Components/Button.swift' } };
    const { units } = await run({
      config, specs: [button, ICON], adapters: [web, ios], selection: { platforms: ['ios'], host: process.platform },
      extraFiles: { 'ios/Components/Button.swift': 'x\n' },
    });
    expect(units.some((u) => u.unit.startsWith('web:'))).toBe(false);
    expect(byUnit(units, 'ios:spec:Button').outcome).toBe('pass');
    expect(byUnit(units, 'ios:spec:coverage').outcome).toBe('pass');
    expect(units.some((u) => u.unit === 'ios:spec:Icon')).toBe(false); // Icon lists only web
    expect(web.calls).toEqual([]);
  });

  it('selection platforms [] -> only core units and no stub is called', async () => {
    const web = stubAdapter('web');
    const { units } = await run({ adapters: [web], selection: { platforms: [], host: process.platform } });
    expect(units.every((u) => u.unit.startsWith('core:spec:'))).toBe(true);
    expect(units.length).toBeGreaterThan(0);
    expect(web.calls).toEqual([]);
  });
});
