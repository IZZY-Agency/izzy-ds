// Repo files, configs, specs, adapter results and digest extras below are test inputs.
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDigester } from '../../src/check/digest.js';
import {
  affectedComponents, componentDigest, getGraph, platformDigest, reachableInputs, type DigestExtras,
} from '../../src/check/graph.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import type { Config } from '../../src/core/config.js';
import { expandRepoGlobs } from '../../src/core/glob.js';
import { UnsafePathError } from '../../src/core/safe-fs.js';
import type { Spec } from '../../src/core/seams.js';
import type { Platform } from '../../src/core/types.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';

// Real implementations; the spy only counts how often the repo is walked.
vi.mock(import('../../src/core/glob.js'), { spy: true });

const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: ['src/generated/**'],
  components: ['src/components/*.tsx'],
  galleries: ['src/components/<component>.stories.tsx', 'src/gallery/index.ts'],
  translations: ['src/locales/*.json'],
};
const IOS = {
  level: 'baseline',
  source: ['ios/**/*.swift'],
  components: ['ios/Components/*.swift'],
  galleries: ['ios/Gallery/<component>Gallery.swift'],
  translations: ['ios/Localizable.xcstrings'],
};
// src/styles/global.css matches web's source globs; styles/shared.css matches no platform's
const GLOBAL_STYLES = ['src/styles/global.css', 'styles/shared.css'];
const HOME_PIN = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };

const config = (over: Record<string, unknown> = {}): Config =>
  testConfig({ platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'], globalStyles: GLOBAL_STYLES, ...over });
const consumerConfig = (): Config =>
  testConfig({ role: 'consumer', home: HOME_PIN, platforms: { web: WEB, ios: IOS }, outputs: [], globalStyles: GLOBAL_STYLES });

const FILES: Record<string, string> = {
  '.izzy-ds/config.json': '{"version":1}\n',
  'dist/registry.json': '{"version":1}\n',
  'tokens/color.tokens.json': '{"color":{}}\n',
  'specs/foundations/color.md': '# Color\n',
  'specs/index.md': '# Specs\n',
  'specs/components/icon.md': 'Icon spec\n',
  'specs/components/button.md': 'Button spec\n',
  'specs/components/card.md': 'Card spec\n',
  'specs/patterns/form-row.md': 'FormRow spec\n',
  'src/components/Icon.tsx': 'export const Icon = 1;\n',
  'src/components/Button.tsx': 'import { Icon } from "./Icon";\n',
  'src/components/Card.tsx': 'export const Card = 1;\n',
  'src/patterns/FormRow.tsx': 'import { Button } from "../components/Button";\n',
  'src/components/Icon.stories.tsx': 'Icon stories\n',
  'src/components/Button.stories.tsx': 'Button stories\n',
  'src/components/Card.stories.tsx': 'Card stories\n',
  'src/components/FormRow.stories.tsx': 'FormRow stories\n',
  'src/gallery/index.ts': 'gallery root\n',
  'src/styles/button.css': '.button {}\n',
  'src/styles/global.css': ':root {}\n',
  'src/locales/en.json': '{"ok":"OK"}\n',
  'src/locales/fr.json': '{"ok":"D\'accord"}\n',
  'src/util/format.ts': 'export const format = 1;\n',
  'src/generated/tokens.css': ':root {}\n',
  'styles/shared.css': ':root {}\n',
  'ios/Components/Icon.swift': 'struct Icon {}\n',
  'ios/Components/Button.swift': 'struct Button {}\n',
  'ios/Components/Card.swift': 'struct Card {}\n',
  'ios/Gallery/IconGallery.swift': 'Icon gallery\n',
  'ios/Gallery/ButtonGallery.swift': 'Button gallery\n',
  'ios/Localizable.xcstrings': '{}\n',
  'README.md': '# Readme\n',
};

const both = (web: string, ios: string) => ({ web: `src/${web}`, ios: `ios/Components/${ios}` });
const SPECS: Spec[] = [
  testSpec({ name: 'Icon', platforms: ['web', 'ios'], implementations: both('components/Icon.tsx', 'Icon.swift'), file: 'specs/components/icon.md' }),
  testSpec({
    name: 'Button', platforms: ['web', 'ios'], builtFrom: ['Icon'], implementations: both('components/Button.tsx', 'Button.swift'),
    file: 'specs/components/button.md',
  }),
  testSpec({ name: 'Card', platforms: ['web', 'ios'], implementations: both('components/Card.tsx', 'Card.swift'), file: 'specs/components/card.md' }),
  testSpec({
    kind: 'pattern', name: 'FormRow', platforms: ['web'], builtFrom: ['Button'], implementations: { web: 'src/patterns/FormRow.tsx' },
    file: 'specs/patterns/form-row.md',
  }),
];
const WEB_DEPS = { 'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/styles/button.css'] };
const ALL_WEB = ['Button', 'Card', 'FormRow', 'Icon'];
const ALL_IOS = ['Button', 'Card', 'Icon'];
const REGISTRY = testRegistry(['color.action.primary']);
const X: DigestExtras = { tier: 'pr', tools: { stylelint: '17.16.0', eslint: null }, compat: `sha256:${'0'.repeat(64)}` };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRepo));
});
async function repo(extra: Record<string, string> = {}): Promise<string> {
  const root = await makeRepo({ ...FILES, ...extra });
  roots.push(root);
  return root;
}

interface BuildOptions {
  config?: Config;
  specs?: Spec[];
  web?: StubInit;
  ios?: StubInit;
  platforms?: Platform[];
  host?: NodeJS.Platform;
}
function prepare(root: string, cfg: Config, specs: Spec[], adapters: StubAdapter[], o: Pick<BuildOptions, 'platforms' | 'host'> = {}) {
  return prepareAdapters({
    root, config: cfg, registry: REGISTRY, specs, tier: 'pr', scope: { all: true }, adapters, platforms: o.platforms, host: o.host ?? 'darwin',
  }).ready;
}
// A fresh Config each call, so every call builds its own graph.
async function build(root: string, o: BuildOptions = {}) {
  const cfg = o.config ?? config();
  const specs = o.specs ?? SPECS;
  const web = stubAdapter('web', o.web ?? { dependencies: WEB_DEPS });
  const ios = stubAdapter('ios', o.ios ?? { dependencies: null });
  const graph = await getGraph({ root, config: cfg, specs, prepared: prepare(root, cfg, specs, [web, ios], o) });
  return { graph, web, ios, config: cfg };
}
const webDigest = async (root: string, x = X, name = 'Button') => {
  const { graph } = await build(root);
  return componentDigest(graph, createDigester(root), 'web', name, x);
};

describe('getGraph', () => {
  it('lists built platforms, globals, source files and each component\'s inputs', async () => {
    const root = await repo();
    const { graph: g, web, ios } = await build(root);
    expect(g.platforms).toEqual(['web', 'ios']);
    expect(g.unresolved).toEqual(['ios']);
    expect(g.errors).toEqual([]);
    expect(g.globals).toEqual([
      { file: '.izzy-ds/config.json', platforms: ['web', 'ios'] },
      { file: 'dist/registry.json', platforms: ['web', 'ios'] },
      { file: 'ios/Localizable.xcstrings', platforms: ['ios'] },
      { file: 'specs/foundations/color.md', platforms: ['web', 'ios'] },
      { file: 'src/gallery/index.ts', platforms: ['web'] },
      { file: 'src/locales/en.json', platforms: ['web'] },
      { file: 'src/locales/fr.json', platforms: ['web'] },
      { file: 'src/styles/global.css', platforms: ['web'] },
      { file: 'styles/shared.css', platforms: ['web', 'ios'] },
      { file: 'tokens/color.tokens.json', platforms: ['web', 'ios'] },
    ]);
    expect(g.sourceFiles).toEqual({
      web: [
        'src/components/Button.stories.tsx', 'src/components/Button.tsx', 'src/components/Card.stories.tsx', 'src/components/Card.tsx',
        'src/components/FormRow.stories.tsx', 'src/components/Icon.stories.tsx', 'src/components/Icon.tsx', 'src/gallery/index.ts',
        'src/patterns/FormRow.tsx', 'src/styles/button.css', 'src/styles/global.css', 'src/util/format.ts',
      ],
      ios: [
        'ios/Components/Button.swift', 'ios/Components/Card.swift', 'ios/Components/Icon.swift', 'ios/Gallery/ButtonGallery.swift',
        'ios/Gallery/IconGallery.swift',
      ],
    });
    expect(g.components.Button).toEqual({
      name: 'Button',
      platforms: ['web', 'ios'],
      builtFrom: ['Icon'],
      usedBy: ['FormRow'],
      inputs: {
        web: {
          spec: 'specs/components/button.md',
          implementation: ['src/components/Button.tsx', 'src/components/Icon.tsx', 'src/styles/button.css'],
          galleries: ['src/components/Button.stories.tsx'],
        },
        // ios is unresolved: the implementation file alone
        ios: { spec: 'specs/components/button.md', implementation: ['ios/Components/Button.swift'], galleries: ['ios/Gallery/ButtonGallery.swift'] },
      },
    });
    expect(g.components.Icon!.usedBy).toEqual(['Button']);
    expect(g.components.FormRow).toMatchObject({ platforms: ['web'], builtFrom: ['Button'], usedBy: [] });
    expect(Object.keys(g.components.FormRow!.inputs)).toEqual(['web']);
    expect(g.components.Card!.inputs.ios!.galleries).toEqual([]);
    // one dependencies() call per ready, on-host platform, with every implementation file on it
    expect(web.calls).toEqual([
      { method: 'dependencies', files: ['src/components/Button.tsx', 'src/components/Card.tsx', 'src/components/Icon.tsx', 'src/patterns/FormRow.tsx'] },
    ]);
    expect(ios.calls).toEqual([
      { method: 'dependencies', files: ['ios/Components/Button.swift', 'ios/Components/Card.swift', 'ios/Components/Icon.swift'] },
    ]);
  });

  it('keeps only repo paths from an import closure, unique and sorted', async () => {
    const root = await repo();
    const closure = ['src/styles/button.css', '../outside/x.ts', '/etc/hosts', 'C:/x.ts', 'src/./a.ts', 'src\\b.ts', 'src/components/Icon.tsx', 'src/styles/button.css'];
    const { graph: g } = await build(root, { web: { dependencies: { 'src/components/Button.tsx': closure } } });
    expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx', 'src/components/Icon.tsx', 'src/styles/button.css']);
  });

  it('drops an implementation path that is not a repo path: never passed to dependencies(), never read', async () => {
    const root = await repo();
    const specs = [testSpec({ name: 'Card', implementations: { web: '../../outside/Card.tsx' }, file: 'specs/components/card.md' })];
    const { graph: g, web } = await build(root, { specs });
    expect(g.components.Card!.inputs.web!.implementation).toEqual([]);
    expect(web.calls).toEqual([{ method: 'dependencies', files: [] }]);
  });

  it('treats a dependencies() result that is not a record as unresolved, like null', async () => {
    const root = await repo();
    for (const bad of [undefined, ['src/components/Icon.tsx'], 'src/components/Icon.tsx']) {
      const cfg = config();
      const web = stubAdapter('web');
      web.dependencies = async () => bad as never; // an adapter bug: test input
      const g = await getGraph({ root, config: cfg, specs: SPECS, prepared: prepare(root, cfg, SPECS, [web, stubAdapter('ios', { dependencies: null })]) });
      expect(g.unresolved, String(bad)).toEqual(['web', 'ios']);
      expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
    }
  });

  it('gives a component inputs only on the platforms it lists that are built here', async () => {
    const root = await repo();
    const specs = [testSpec({ name: 'Card', platforms: ['ios', 'android'], implementations: { ios: 'ios/Components/Card.swift' }, file: 'specs/components/card.md' })];
    const { graph: g } = await build(root, { specs });
    expect(g.components.Card!.platforms).toEqual(['ios']);
    expect(Object.keys(g.components.Card!.inputs)).toEqual(['ios']);
  });

  it("dependencies() throwing → one error unit 'web:dependencies' and 'web' in unresolved", async () => {
    const root = await repo();
    const { graph: g } = await build(root, { web: { dependencies: new Error('module graph failed: src/x.tsx') } });
    expect(g.errors).toEqual([
      { unit: 'web:dependencies', scope: 'web', stage: 'spec', outcome: 'error', findings: [], detail: 'module graph failed: src/x.tsx' },
    ]);
    expect(g.unresolved).toEqual(['web', 'ios']);
    expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
  });

  it('getGraph called twice with the same Config calls dependencies() once', async () => {
    const root = await repo();
    const cfg = config();
    const web = stubAdapter('web', { dependencies: WEB_DEPS });
    const ios = stubAdapter('ios', { dependencies: null });
    const prepared = prepare(root, cfg, SPECS, [web, ios]);
    const first = await getGraph({ root, config: cfg, specs: SPECS, prepared });
    const second = await getGraph({ root, config: cfg, specs: SPECS, prepared: prepare(root, cfg, SPECS, [web, ios]) });
    expect(second).toBe(first);
    expect(web.calls.filter((c) => c.method === 'dependencies')).toHaveLength(1);
    // a fresh Config (a new run) builds a new graph
    await getGraph({ root, config: config(), specs: SPECS, prepared: prepare(root, cfg, SPECS, [web, ios]) });
    expect(web.calls.filter((c) => c.method === 'dependencies')).toHaveLength(2);
  });

  it("getGraph with only the ios adapter prepared never calls web's dependencies() and lists web in unresolved; a later call on the same Config with both prepared builds its own graph and resolves web", async () => {
    const root = await repo();
    const cfg = config();
    const web = stubAdapter('web', { dependencies: WEB_DEPS });
    const ios = stubAdapter('ios', { dependencies: null });
    const iosOnly = prepare(root, cfg, SPECS, [web, ios], { platforms: ['ios'] });
    const narrowed = await getGraph({ root, config: cfg, specs: SPECS, prepared: iosOnly });
    expect(web.calls).toEqual([]);
    expect(narrowed.unresolved).toEqual(['web', 'ios']);
    expect(narrowed.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
    const full = await getGraph({ root, config: cfg, specs: SPECS, prepared: prepare(root, cfg, SPECS, [web, ios]) });
    expect(full).not.toBe(narrowed);
    expect(full.unresolved).toEqual(['ios']);
    expect(web.calls.map((c) => c.method)).toEqual(['dependencies']);
    expect(await getGraph({ root, config: cfg, specs: SPECS, prepared: iosOnly })).toBe(narrowed);
  });

  it("an off-host adapter's dependencies() is never called, and its platform is unresolved", async () => {
    const root = await repo();
    const { graph: g, web } = await build(root, { web: { dependencies: WEB_DEPS, hosts: ['darwin'] }, host: 'linux' });
    expect(web.calls).toEqual([]);
    expect(g.unresolved).toEqual(['web', 'ios']);
    expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
  });

  it('expands the gallery globs once per call, however many components there are', async () => {
    const root = await repo();
    const walks = async (specs: Spec[]) => {
      vi.mocked(expandRepoGlobs).mockClear();
      await build(root, { specs });
      return vi.mocked(expandRepoGlobs).mock.calls;
    };
    const extra = Array.from({ length: 25 }, (_, i) =>
      testSpec({ name: `Extra${i}`, platforms: ['web', 'ios'], implementations: both(`components/Extra${i}.tsx`, `Extra${i}.swift`), file: `specs/components/extra${i}.md` }),
    );
    const few = await walks(SPECS);
    const many = await walks([...SPECS, ...extra]);
    expect(many).toHaveLength(few.length);
    expect(many.filter(([, globs]) => globs.includes('src/components/*.stories.tsx'))).toHaveLength(1);
    expect(many.filter(([, globs]) => globs.includes('ios/Gallery/*Gallery.swift'))).toHaveLength(1);
  });
});

describe('affectedComponents', () => {
  it('tokens/color.tokens.json → every component on every platform it lists', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['tokens/color.tokens.json'])).toEqual({ web: ALL_WEB, ios: ALL_IOS });
    for (const global of ['dist/registry.json', '.izzy-ds/config.json', 'specs/foundations/color.md', 'styles/shared.css'])
      expect(affectedComponents(g, [global])).toEqual({ web: ALL_WEB, ios: ALL_IOS });
  });

  it('src/locales/fr.json → every web component, no ios', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/locales/fr.json'])).toEqual({ web: ALL_WEB });
    expect(affectedComponents(g, ['ios/Localizable.xcstrings'])).toEqual({ ios: ALL_IOS });
  });

  it('a globalStyles file matching web source globs → web only', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/styles/global.css'])).toEqual({ web: ALL_WEB });
  });

  it("src/components/Icon.tsx → web: ['Button','FormRow','Icon'] (transitive usedBy)", async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/components/Icon.tsx'])).toEqual({ web: ['Button', 'FormRow', 'Icon'] });
  });

  it("specs/components/button.md → { web: ['Button','FormRow'], ios: ['Button'] }", async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['specs/components/button.md'])).toEqual({ web: ['Button', 'FormRow'], ios: ['Button'] });
    expect(affectedComponents(g, ['specs/patterns/form-row.md'])).toEqual({ web: ['FormRow'] });
  });

  it('gallery files: a component\'s own → it and its users; a shared one → every web component', async () => {
    const root = await repo();
    await rm(path.join(root, 'src/components/Card.stories.tsx'));
    const { graph: g } = await build(root);
    expect(affectedComponents(g, ['src/components/Button.stories.tsx'])).toEqual({ web: ['Button', 'FormRow'] });
    expect(affectedComponents(g, ['src/gallery/index.ts'])).toEqual({ web: ALL_WEB });
    // a deleted gallery file classifies by glob (web is resolved, so the source-glob rule doesn't apply)
    expect(g.components.Card!.inputs.web!.galleries).toEqual([]);
    expect(affectedComponents(g, ['src/components/Card.stories.tsx', 'src/components/Missing.stories.tsx'])).toEqual({ web: ['Card'] });
    expect(affectedComponents(g, ['ios/Gallery/CardGallery.swift'])).toEqual({ ios: ALL_IOS }); // also an ios source file
  });

  it('any ios source file → every ios component; unresolved contains ios', async () => {
    const { graph: g } = await build(await repo());
    expect(g.unresolved).toContain('ios');
    expect(affectedComponents(g, ['ios/Components/Card.swift'])).toEqual({ ios: ALL_IOS });
    expect(affectedComponents(g, ['ios/Support/Haptics.swift'])).toEqual({ ios: ALL_IOS });
  });

  it('a web source file outside every closure affects nothing on a resolved platform', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/util/format.ts'])).toEqual({});
  });

  it('consumer layout: home spec files follow the spec rule, everything else under the home is global', async () => {
    const home = (rel: string) => `.izzy-ds/home/${rel}`;
    const root = await repo({
      [home('tokens/color.tokens.json')]: '{"color":{}}\n',
      [home('specs/foundations/color.md')]: '# Color\n',
      [home('specs/components/button.md')]: 'Button spec\n',
      [home('dist/registry.json')]: '{"version":1}\n',
      [home('DESIGN.md')]: '# Design\n',
    });
    const specs = SPECS.map((s) => ({ ...s, file: home(s.file) }));
    const { graph: g } = await build(root, { config: consumerConfig(), specs });
    const everything = { web: ALL_WEB, ios: ALL_IOS };
    expect(affectedComponents(g, [home('specs/components/button.md')])).toEqual({ web: ['Button', 'FormRow'], ios: ['Button'] });
    expect(affectedComponents(g, [home('specs/patterns/form-row.md')])).toEqual({ web: ['FormRow'] });
    expect(affectedComponents(g, [home('tokens/color.tokens.json')])).toEqual(everything);
    expect(affectedComponents(g, [home('specs/foundations/color.md')])).toEqual(everything);
    expect(affectedComponents(g, [home('DESIGN.md')])).toEqual(everything);
    expect(affectedComponents(g, [home('dist/registry.json')])).toEqual(everything);
    expect(affectedComponents(g, ['tokens/color.tokens.json'])).toEqual({}); // the home's tokens live under .izzy-ds/home
    const globals = g.globals.map((x) => x.file);
    expect(globals).toContain(home('DESIGN.md'));
    expect(globals).toContain(home('dist/registry.json'));
    expect(globals).not.toContain(home('specs/components/button.md'));
    expect(globals).not.toContain('tokens/color.tokens.json');
  });

  it('src/styles/button.css (in Button\'s closure) → Button and FormRow', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/styles/button.css'])).toEqual({ web: ['Button', 'FormRow'] });
  });

  it('README.md → {}', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['README.md'])).toEqual({});
    expect(affectedComponents(g, [])).toEqual({});
  });

  it('a deleted file that matches ios source globs still affects ios', async () => {
    const root = await repo();
    await rm(path.join(root, 'ios/Components/Card.swift'));
    const { graph: g } = await build(root);
    expect(g.sourceFiles.ios).not.toContain('ios/Components/Card.swift');
    expect(affectedComponents(g, ['ios/Components/Card.swift'])).toEqual({ ios: ALL_IOS });
    expect(affectedComponents(g, ['ios/Deleted/Old.swift'])).toEqual({ ios: ALL_IOS });
  });

  it('merges several changes, each list sorted', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/components/Card.tsx', 'src/components/Icon.tsx', 'README.md'])).toEqual({ web: ['Button', 'Card', 'FormRow', 'Icon'] });
  });
});

describe('built-from cycles', () => {
  const CYCLE = [
    testSpec({ name: 'A', builtFrom: ['B'], implementations: { web: 'src/components/A.tsx' }, file: 'specs/components/a.md' }),
    testSpec({ name: 'B', builtFrom: ['A', 'Missing'], implementations: { web: 'src/components/B.tsx' }, file: 'specs/components/b.md' }),
    testSpec({ name: 'Self', builtFrom: ['Self'], implementations: { web: 'src/components/Self.tsx' }, file: 'specs/components/self.md' }),
  ];

  it('built-from cycle A → B → A: affectedComponents and reachableInputs terminate and include both', async () => {
    const { graph: g } = await build(await repo(), { specs: CYCLE });
    expect(g.components.A!.usedBy).toEqual(['B']);
    expect(g.components.B!.usedBy).toEqual(['A']);
    expect(g.components.B!.builtFrom).toEqual(['A', 'Missing']); // a dangling child stays listed, and has no component
    expect(g.components.Missing).toBeUndefined();
    expect(affectedComponents(g, ['src/components/A.tsx'])).toEqual({ web: ['A', 'B'] });
    expect(affectedComponents(g, ['specs/components/self.md'])).toEqual({ web: ['Self'] });
    const reach = reachableInputs(g, 'web', 'A');
    for (const f of ['specs/components/a.md', 'specs/components/b.md', 'src/components/A.tsx', 'src/components/B.tsx']) expect(reach).toContain(f);
    expect(reachableInputs(g, 'web', 'Self')).toContain('src/components/Self.tsx');
  });
});

describe('reachableInputs', () => {
  it("reachableInputs('web','Button') is the web globals plus Button's and Icon's spec, implementation and gallery files", async () => {
    const { graph: g } = await build(await repo());
    expect(reachableInputs(g, 'web', 'Button')).toEqual([
      '.izzy-ds/config.json',
      'dist/registry.json',
      'specs/components/button.md',
      'specs/components/icon.md',
      'specs/foundations/color.md',
      'src/components/Button.stories.tsx',
      'src/components/Button.tsx',
      'src/components/Icon.stories.tsx',
      'src/components/Icon.tsx',
      'src/gallery/index.ts',
      'src/locales/en.json',
      'src/locales/fr.json',
      'src/styles/button.css',
      'src/styles/global.css',
      'styles/shared.css',
      'tokens/color.tokens.json',
    ]);
    expect(reachableInputs(g, 'ios', 'Button')).toEqual([
      '.izzy-ds/config.json',
      'dist/registry.json',
      'ios/Components/Button.swift',
      'ios/Components/Icon.swift',
      'ios/Gallery/ButtonGallery.swift',
      'ios/Gallery/IconGallery.swift',
      'ios/Localizable.xcstrings',
      'specs/components/button.md',
      'specs/components/icon.md',
      'specs/foundations/color.md',
      'styles/shared.css',
      'tokens/color.tokens.json',
    ]);
  });

  it('every reachable input of a component, when changed, affects that component on that platform', async () => {
    for (const specs of [SPECS, [...SPECS, testSpec({ name: 'Loop', builtFrom: ['Loop', 'Card'], implementations: { web: 'src/components/Loop.tsx' } })]]) {
      const { graph: g } = await build(await repo(), { specs });
      for (const [name, c] of Object.entries(g.components))
        for (const p of c.platforms)
          for (const f of reachableInputs(g, p, name)) expect(affectedComponents(g, [f])[p], `${f} → ${p} ${name}`).toContain(name);
    }
  });
});

describe('componentDigest', () => {
  it('changes when a reachable file, the tier, a tool version or the compat digest changes, and when a closure file is deleted', async () => {
    const root = await repo();
    const base = await webDigest(root);
    expect(base).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(await webDigest(root)).toBe(base);
    expect(await webDigest(root, { ...X, tier: 'nightly' })).not.toBe(base);
    expect(await webDigest(root, { ...X, tools: { ...X.tools, stylelint: '17.15.0' } })).not.toBe(base);
    expect(await webDigest(root, { ...X, tools: { ...X.tools, eslint: '9.0.0' } })).not.toBe(base);
    expect(await webDigest(root, { ...X, compat: `sha256:${'1'.repeat(64)}` })).not.toBe(base);
    let previous = base;
    for (const file of [
      'src/components/Icon.tsx', 'src/components/Button.stories.tsx', 'specs/components/icon.md', 'src/locales/en.json',
      'tokens/color.tokens.json', 'dist/registry.json', 'src/gallery/index.ts',
    ]) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      const next = await webDigest(root);
      expect(next, file).not.toBe(previous);
      previous = next;
    }
    await rm(path.join(root, 'src/styles/button.css')); // still in the closure the adapter reports
    expect(await webDigest(root)).not.toBe(previous);
  });

  it.skipIf(process.platform === 'win32')('rejects, without hashing it, a closure file that is a symlink resolving outside the repo', async () => {
    const root = await repo();
    const outside = await mkdtemp(path.join(tmpdir(), 'izzy-ds-outside-'));
    roots.push(outside);
    await writeFile(path.join(outside, 'secret.css'), 'secret\n');
    await rm(path.join(root, 'src/styles/button.css'));
    await symlink(path.join(outside, 'secret.css'), path.join(root, 'src/styles/button.css'));
    await expect(webDigest(root)).rejects.toBeInstanceOf(UnsafePathError);
  });

  it('stays the same when Card.tsx changes', async () => {
    const root = await repo();
    const base = await webDigest(root);
    for (const file of ['src/components/Card.tsx', 'src/patterns/FormRow.tsx', 'specs/patterns/form-row.md', 'ios/Components/Button.swift', 'README.md', 'src/util/format.ts']) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      expect(await webDigest(root), file).toBe(base);
    }
  });
});

describe('platformDigest', () => {
  const digest = async (root: string, p: Platform, x = X) => {
    const { graph } = await build(root);
    return platformDigest(graph, createDigester(root), p, x);
  };

  it('covers the globals, every source file and every component input on the platform', async () => {
    const root = await repo();
    const base = await digest(root, 'web');
    const ios = await digest(root, 'ios');
    expect(await digest(root, 'web', { ...X, tier: 'nightly' })).not.toBe(base);
    let previous = base;
    for (const file of ['src/util/format.ts', 'specs/patterns/form-row.md', 'src/locales/fr.json', 'tokens/color.tokens.json']) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      const next = await digest(root, 'web');
      expect(next, file).not.toBe(previous);
      previous = next;
    }
    for (const file of ['README.md', 'ios/Components/Button.swift', 'src/generated/tokens.css']) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      expect(await digest(root, 'web'), file).toBe(previous);
    }
    expect(await digest(root, 'ios')).not.toBe(ios); // ios/Components/Button.swift and the tokens changed
  });
});
