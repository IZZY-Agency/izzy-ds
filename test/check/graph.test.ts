// Repo files, configs, specs, adapter results and digest extras below are test inputs.
import fs from 'node:fs';
import { realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDigester } from '../../src/check/digest.js';
import {
  affectedComponents, CLOSURE_PLATFORMS, componentDigest, getGraph, platformDigest, reachableInputs, type DigestExtras,
} from '../../src/check/graph.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import { unverifiedClosures } from '../../src/check/attest.js';
import type { Config } from '../../src/core/config.js';
import { walkRepo } from '../../src/core/glob.js';
import { UnsafePathError } from '../../src/core/safe-fs.js';
import type { Spec } from '../../src/core/seams.js';
import type { Platform } from '../../src/core/types.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';
import { tempDir } from '../helpers/temp.js';

// Real implementations; the spy only counts how often the repo is walked.
vi.mock(import('../../src/core/glob.js'), { spy: true });

const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: ['src/generated/**'],
  components: ['src/components/*.tsx'],
  // shared gallery files: the gallery entry and the Storybook config dir (Plan 3 / Plan 4 propose `.storybook/**`)
  galleries: ['src/components/<component>.stories.tsx', 'src/gallery/index.ts', '.storybook/**'],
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
  '.izzy-ds/web/playwright.config.mjs': 'export default {};\n',
  '.izzy-ds/ios/swiftlint.yml': 'only_rules: []\n',
  '.izzy-ds/cache/web/last.json': '{}\n',
  '.storybook/preview.tsx': 'export default {};\n',
  'package-lock.json': '{"lockfileVersion":3}\n',
  'next.config.mjs': 'export default {};\n',
  'tailwind.config.ts': 'import preset from "./tailwind.preset.js";\n',
  'tailwind.preset.js': 'export default {};\n',
  'package.json': '{"browserslist":["defaults"]}\n',
  'public/fonts/inter.woff2': 'font bytes\n',
  'tsconfig.json': '{}\n',
  'tokens-dist/registry.json': '{"version":1}\n',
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
  'src/gallery/theme.tsx': 'gallery theme\n',
  'src/stories/fixtures.ts': 'export const longLabel = 1;\n',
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
const WEB_DEPS = {
  'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/styles/button.css'],
  // gallery closures: Button's stories, and the shared gallery entry and Storybook preview
  'src/components/Button.stories.tsx': ['src/components/Button.tsx', 'src/components/Icon.tsx', 'src/stories/fixtures.ts', 'src/styles/button.css'],
  'src/gallery/index.ts': ['src/gallery/theme.tsx'],
  '.storybook/preview.tsx': ['src/gallery/theme.tsx'],
  // a build config's closure: a Tailwind preset
  'tailwind.config.ts': ['tailwind.preset.js'],
};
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
    root, cli: 'npx izzy-ds@0.0.0', config: cfg, registry: REGISTRY, specs, tier: 'pr', scope: { all: true }, adapters, platforms: o.platforms, host: o.host ?? 'darwin',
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
// The directories fs.promises.readdir lists while `fn` runs, repo-relative ('' for the root), whether a caller passes
// the root as given or its real path (macOS tmpdir is a symlink).
async function recordingReaddir(root: string, fn: () => Promise<unknown>): Promise<string[]> {
  const real = await realpath(root);
  const fsp = fs.promises as unknown as Record<string, (p: string, ...rest: unknown[]) => Promise<unknown>>;
  const original = fsp.readdir!;
  const seen: string[] = [];
  fsp.readdir = async (p, ...rest) => {
    const rel = path.relative(root, String(p));
    seen.push((rel.startsWith('..') ? path.relative(real, String(p)) : rel).split(path.sep).join('/'));
    return original(p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    fsp.readdir = original;
    syncBuiltinESMExports();
  }
  return seen;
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
      { file: '.izzy-ds/ios/swiftlint.yml', platforms: ['ios'] }, // kit files: .izzy-ds/<p>/**
      { file: '.izzy-ds/web/playwright.config.mjs', platforms: ['web'] },
      { file: '.storybook/preview.tsx', platforms: ['web'] }, // a shared gallery file
      { file: 'ios/Localizable.xcstrings', platforms: ['ios'] },
      { file: 'next.config.mjs', platforms: ['web'] }, // web build config
      { file: 'package-lock.json', platforms: ['web'] }, // web lockfile
      { file: 'package.json', platforms: ['web'] }, // browserslist, postcss and babel keys
      { file: 'public/fonts/inter.woff2', platforms: ['web'] }, // <packageDir>/public/**
      { file: 'specs/foundations/color.md', platforms: ['web', 'ios'] },
      { file: 'src/gallery/index.ts', platforms: ['web'] },
      { file: 'src/gallery/theme.tsx', platforms: ['web'] }, // the closure of the shared gallery files
      { file: 'src/locales/en.json', platforms: ['web'] },
      { file: 'src/locales/fr.json', platforms: ['web'] },
      { file: 'src/styles/global.css', platforms: ['web'] },
      { file: 'styles/shared.css', platforms: ['web', 'ios'] },
      { file: 'tailwind.config.ts', platforms: ['web'] },
      { file: 'tailwind.preset.js', platforms: ['web'] }, // a build config's import closure
      { file: 'tokens-dist/registry.json', platforms: ['web', 'ios'] },
      { file: 'tokens/color.tokens.json', platforms: ['web', 'ios'] },
      { file: 'tsconfig.json', platforms: ['web'] },
    ]);
    expect(g.globals.map((x) => x.file)).not.toContain('.izzy-ds/cache/web/last.json'); // the cache is never an input
    expect(g.sourceFiles).toEqual({
      web: [
        'src/components/Button.stories.tsx', 'src/components/Button.tsx', 'src/components/Card.stories.tsx', 'src/components/Card.tsx',
        'src/components/FormRow.stories.tsx', 'src/components/Icon.stories.tsx', 'src/components/Icon.tsx', 'src/gallery/index.ts',
        'src/gallery/theme.tsx', 'src/patterns/FormRow.tsx', 'src/stories/fixtures.ts', 'src/styles/button.css', 'src/styles/global.css',
        'src/util/format.ts',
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
          implementationFile: 'src/components/Button.tsx',
          implementation: ['src/components/Button.tsx', 'src/components/Icon.tsx', 'src/styles/button.css'],
          // the gallery file and its import closure
          galleries: [
            'src/components/Button.stories.tsx', 'src/components/Button.tsx', 'src/components/Icon.tsx', 'src/stories/fixtures.ts',
            'src/styles/button.css',
          ],
        },
        // ios is unresolved: the implementation file alone
        ios: { spec: 'specs/components/button.md', implementationFile: 'ios/Components/Button.swift', implementation: ['ios/Components/Button.swift'], galleries: ['ios/Gallery/ButtonGallery.swift'] },
      },
    });
    expect(g.components.Icon!.usedBy).toEqual(['Button']);
    expect(g.components.FormRow).toMatchObject({ platforms: ['web'], builtFrom: ['Button'], usedBy: [] });
    expect(Object.keys(g.components.FormRow!.inputs)).toEqual(['web']);
    expect(g.components.Card!.inputs.ios!.galleries).toEqual([]);
    // one dependencies() call per ready, on-host platform, with every implementation, gallery and source file on it
    expect(web.calls).toEqual([
      {
        method: 'dependencies',
        files: [
          '.storybook/preview.tsx', 'next.config.mjs', 'src/components/Button.stories.tsx', 'src/components/Button.tsx',
          'src/components/Card.stories.tsx', 'src/components/Card.tsx', 'src/components/FormRow.stories.tsx', 'src/components/Icon.stories.tsx',
          'src/components/Icon.tsx', 'src/gallery/index.ts', 'src/gallery/theme.tsx', 'src/patterns/FormRow.tsx', 'src/stories/fixtures.ts',
          'src/styles/button.css', 'src/styles/global.css', 'src/util/format.ts', 'tailwind.config.ts',
        ],
      },
    ]);
    expect(ios.calls).toEqual([
      {
        method: 'dependencies',
        files: ['ios/Components/Button.swift', 'ios/Components/Card.swift', 'ios/Components/Icon.swift', 'ios/Gallery/ButtonGallery.swift', 'ios/Gallery/IconGallery.swift'],
      },
    ]);
  });

  it('keeps an import closure unique and sorted', async () => {
    const root = await repo();
    const closure = ['src/styles/button.css', 'src/components/Icon.tsx', 'src/styles/button.css'];
    const { graph: g } = await build(root, { web: { dependencies: { 'src/components/Button.tsx': closure } } });
    expect(g.unresolved).toEqual(['ios']);
    expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx', 'src/components/Icon.tsx', 'src/styles/button.css']);
  });

  it("a closure entry that isn't a repo path marks the platform unresolved, and is never an input", async () => {
    const root = await repo();
    for (const bad of ['../outside/x.ts', '/etc/hosts', 'C:/x.ts', 'src/./a.ts', 'src\\b.ts']) {
      for (const key of ['src/components/Button.tsx', 'src/components/Button.stories.tsx', 'src/gallery/index.ts']) {
        const { graph: g } = await build(root, { web: { dependencies: { ...WEB_DEPS, [key]: ['src/components/Icon.tsx', bad] } } });
        expect(g.unresolved, `${key}: ${bad}`).toEqual(['web', 'ios']);
        expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
        expect(g.components.Button!.inputs.web!.galleries).toEqual(['src/components/Button.stories.tsx']);
        expect(reachableInputs(g, 'web', 'Button')).not.toContain(bad);
      }
    }
  });

  it("a requested key whose value isn't an array of strings marks the platform unresolved", async () => {
    const root = await repo();
    for (const bad of [new Set(['src/components/Icon.tsx']), 'src/components/Icon.tsx', null, [42], ['src/components/Icon.tsx', null]]) {
      const { graph: g } = await build(root, { web: { dependencies: { ...WEB_DEPS, 'src/components/Button.tsx': bad as never } } });
      expect(g.unresolved, String(bad)).toEqual(['web', 'ios']);
      expect(g.errors, String(bad)).toEqual([]); // unusable, not a crash: no error unit
      expect(g.components.Button!.inputs.web!.implementation).toEqual(['src/components/Button.tsx']);
    }
    // a key nobody asked for is ignored
    const cfg = config();
    const web = stubAdapter('web');
    web.dependencies = async () => ({ ...WEB_DEPS, 'src/not-requested.ts': null as never }); // test input
    const g = await getGraph({ root, config: cfg, specs: SPECS, prepared: prepare(root, cfg, SPECS, [web, stubAdapter('ios', { dependencies: null })]) });
    expect(g.unresolved).toEqual(['ios']);
  });

  it('drops an implementation path that is not a repo path: never passed to dependencies(), never read', async () => {
    const root = await repo();
    const specs = [testSpec({ name: 'Card', implementations: { web: '../../outside/Card.tsx' }, file: 'specs/components/card.md' })];
    const { graph: g, web } = await build(root, { specs });
    expect(g.components.Card!.inputs.web!.implementation).toEqual([]);
    // the source files are requested too (their closure is a platform-wide input); the bad path never is
    expect(web.calls).toEqual([
      {
        method: 'dependencies',
        files: [
          '.storybook/preview.tsx', 'next.config.mjs', 'src/components/Button.stories.tsx', 'src/components/Button.tsx',
          'src/components/Card.stories.tsx', 'src/components/Card.tsx', 'src/components/FormRow.stories.tsx', 'src/components/Icon.stories.tsx',
          'src/components/Icon.tsx', 'src/gallery/index.ts', 'src/gallery/theme.tsx', 'src/patterns/FormRow.tsx', 'src/stories/fixtures.ts',
          'src/styles/button.css', 'src/styles/global.css', 'src/util/format.ts', 'tailwind.config.ts',
        ],
      },
    ]);
    expect(web.calls[0]!.files).not.toContain('../../outside/Card.tsx');
  });

  it('treats a dependencies() result that is not a record as unresolved, like null', async () => {
    const root = await repo();
    for (const bad of [undefined, ['src/components/Icon.tsx'], 'src/components/Icon.tsx', new Map(Object.entries(WEB_DEPS))]) {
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
      vi.mocked(walkRepo).mockClear();
      await build(root, { specs });
      return vi.mocked(walkRepo).mock.calls;
    };
    const extra = Array.from({ length: 25 }, (_, i) =>
      testSpec({ name: `Extra${i}`, platforms: ['web', 'ios'], implementations: both(`components/Extra${i}.tsx`, `Extra${i}.swift`), file: `specs/components/extra${i}.md` }),
    );
    const few = await walks(SPECS);
    const many = await walks([...SPECS, ...extra]);
    expect(many).toHaveLength(few.length);
    expect(many.filter(([, globs]) => globs.includes('src/components/*.stories.tsx'))).toHaveLength(1);
    expect(many.filter(([, globs]) => globs.includes('ios/Gallery/*Gallery.swift'))).toHaveLength(1);
    // the shared gallery globs too: once, in the gallery walk, not again with the other configured globals
    expect(many.filter(([, globs]) => globs.includes('src/gallery/index.ts'))).toHaveLength(1);
    expect(many.filter(([, globs]) => globs.includes('.storybook/**'))).toHaveLength(1);
  });

  // issue #121: files nobody could list are inputs no digest covers
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder of its inputs that cannot be listed: one error per platform it is an input of, which is unresolved', async () => {
    const root = await repo({ 'data/db/pages': 'test input\n' });
    const gapsWith = async (dir: string, o: BuildOptions = {}) => {
      fs.chmodSync(path.join(root, dir), 0o000);
      try {
        const { graph: g } = await build(root, { ios: { dependencies: {} }, ...o });
        expect(g.errors).toEqual([]); // a gap is its own list: only a closure that failed is an error of the graph
        const units = g.gaps.map((x) => x.unit);
        return { errors: units.map((e) => [e.unit, e.scope, e.stage, e.outcome]), keys: units.map((e) => / or narrow (.*), then/.exec(e.detail!)?.[1]), unresolved: g.unresolved };
      } finally {
        fs.chmodSync(path.join(root, dir), 0o755);
      }
    };
    const error = (p: Platform, dir: string) => [`${p}:dependencies:unread:${dir}`, p, 'spec', 'error'];
    // the source and the gallery globs both reach it: one error, both keys
    expect(await gapsWith('src/components')).toEqual({
      errors: [error('web', 'src/components')], keys: ['platforms.web.components and platforms.web.galleries and platforms.web.source'], unresolved: ['web'],
    });
    expect(await gapsWith('src/locales')).toEqual({ errors: [error('web', 'src/locales')], keys: ['platforms.web.source and platforms.web.translations'], unresolved: ['web'] });
    expect(await gapsWith('public/fonts')).toEqual({ errors: [error('web', 'public/fonts')], keys: [undefined], unresolved: ['web'] });
    expect(await gapsWith('styles')).toEqual({ errors: [error('web', 'styles'), error('ios', 'styles')], keys: ['globalStyles', 'globalStyles'], unresolved: ['web', 'ios'] });
    expect(await gapsWith('specs/foundations')).toEqual({ errors: [error('web', 'specs/foundations'), error('ios', 'specs/foundations')], keys: [undefined, undefined], unresolved: ['web', 'ios'] });
    // review 1 of #255, finding 3: a global stylesheet there may be no platform's source, so an input of every one, also
    // where one platform's source could be there too
    expect((await gapsWith('src/styles')).unresolved).toEqual(['web', 'ios']);
    const shared = testConfig({
      platforms: { web: { ...WEB, source: ['web/src/**'] }, ios: { ...IOS, source: ['shared/**/*.swift'] } }, outputs: ['web', 'ios'], globalStyles: ['shared/**/*.css'],
    });
    await writeRepoFile(root, 'shared/theme.css', ':root {}\n');
    expect(await gapsWith('shared', { config: shared })).toEqual({
      errors: [error('web', 'shared'), error('ios', 'shared')], keys: ['globalStyles', 'globalStyles and platforms.ios.source'], unresolved: ['web', 'ios'],
    });
    // review 2 of #255, finding 2: where a platform's source repeats every global style glob that reaches the folder word for
    // word, each stylesheet there has a source, so it is an input only of the platforms whose source could be there
    const styled = (globalStyles: string[], ios: object = {}) => ({ config: testConfig({
      platforms: { web: { ...WEB, source: ['shared/**/*.css'] }, ios: { ...IOS, source: ['ios/**/*.swift'], ...ios } }, outputs: ['web', 'ios'], globalStyles,
    }) });
    await writeRepoFile(root, 'shared/theme/a.css', ':root {}\n');
    expect(await gapsWith('shared/theme', styled(['styles/*.css', 'shared/**/*.css']))).toEqual({
      errors: [error('web', 'shared/theme')], keys: ['globalStyles and platforms.web.source'], unresolved: ['web'],
    });
    expect((await gapsWith('shared/theme', styled(['shared/**/*.css', 'shared/**/*.pcss']))).unresolved).toEqual(['web', 'ios']);
    expect((await gapsWith('shared/theme', styled(['shared/**/*.css'], { source: ['shared/**'], generated: ['shared/theme/**'] }))).unresolved).toEqual(['web', 'ios']);
    // a folder one rule excludes is not that rule's: a consumer's synced component specs are no global input, so only the
    // platform whose translations are there is unresolved
    const specs = '.izzy-ds/home/specs/components/i18n';
    await writeRepoFile(root, `${specs}/en.json`, '{}\n');
    const consumer = testConfig({
      role: 'consumer', home: HOME_PIN, platforms: { web: { ...WEB, translations: [`${specs}/*.json`] }, ios: IOS }, outputs: [], globalStyles: [],
    });
    expect((await gapsWith(specs, { config: consumer })).unresolved).toEqual(['web']);
    // no input of any platform, and generated output, are no gap
    for (const dir of ['data/db', 'src/generated']) expect(await gapsWith(dir), dir).toEqual({ errors: [], keys: [], unresolved: [] });
    // a platform this host or run does not prepare is named too: an attestation covers it
    expect(await gapsWith('ios/Gallery', { ios: { dependencies: null, hosts: ['darwin'] }, host: 'linux' })).toEqual({
      errors: [error('ios', 'ios/Gallery')], keys: ['platforms.ios.galleries and platforms.ios.source'], unresolved: ['ios'],
    });
  });

  // review 1 of #255, finding 4: the closure is null, and what the adapter could not look at is an error too
  it('a gap the adapter meets while it follows imports is an error of its platform, once with one of the walks', async () => {
    const gap = (p: string) => ({ path: p, kind: 'folder' as const, why: 'unreadable' as const, code: 'EACCES' });
    const { graph: g } = await build(await repo(), { web: { dependencies: null, unresolved: ['src/components/Card.tsx'], gaps: [gap('plugins/locked'), gap('plugins/locked')] } });
    expect(g.gaps.map((x) => [x.unit.unit, x.unit.outcome, x.unit.detail])).toEqual([
      ['web:dependencies:unread:plugins/locked', 'error', expect.stringMatching(/^plugins\/locked can't be listed \(EACCES\), so what it holds was not checked; make the folder readable \([^)]*\), then check again$/)],
    ]);
    expect(g.unresolved).toContain('web');
    expect(g.closureless).toContain('web');
    expect(g.unresolvedFiles.web).toEqual(['src/components/Card.tsx']);
  });

  it('CLOSURE_PLATFORMS is web (v1): the platforms whose adapters resolve import closures', () => {
    expect(CLOSURE_PLATFORMS).toEqual(['web']);
  });
});

describe('affectedComponents', () => {
  it('tokens/color.tokens.json → every component on every platform it lists', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['tokens/color.tokens.json'])).toEqual({ web: ALL_WEB, ios: ALL_IOS });
    for (const global of ['tokens-dist/registry.json', '.izzy-ds/config.json', 'specs/foundations/color.md', 'styles/shared.css'])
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
      [home('tokens-dist/registry.json')]: '{"version":1}\n',
      [home('DESIGN.md')]: '# Design\n',
      [home('.impeccable/design.json')]: '{}\n',
    });
    const specs = SPECS.map((s) => ({ ...s, file: home(s.file) }));
    const { graph: g } = await build(root, { config: consumerConfig(), specs });
    const everything = { web: ALL_WEB, ios: ALL_IOS };
    expect(affectedComponents(g, [home('specs/components/button.md')])).toEqual({ web: ['Button', 'FormRow'], ios: ['Button'] });
    expect(affectedComponents(g, [home('specs/patterns/form-row.md')])).toEqual({ web: ['FormRow'] });
    expect(affectedComponents(g, [home('tokens/color.tokens.json')])).toEqual(everything);
    expect(affectedComponents(g, [home('specs/foundations/color.md')])).toEqual(everything);
    expect(affectedComponents(g, [home('DESIGN.md')])).toEqual(everything);
    expect(affectedComponents(g, [home('tokens-dist/registry.json')])).toEqual(everything);
    expect(affectedComponents(g, ['tokens/color.tokens.json'])).toEqual({}); // the home's tokens live under .izzy-ds/home
    const globals = g.globals.map((x) => x.file);
    expect(globals).toContain(home('DESIGN.md'));
    expect(globals).toContain(home('tokens-dist/registry.json'));
    expect(globals).not.toContain(home('specs/components/button.md'));
    expect(globals).not.toContain('tokens/color.tokens.json');
    // Not a global input: Plan 0's matcher never lets '**' match a dot segment, and the walk and the classifier share
    // that glob, so selection and digests agree. The impeccable sidecar is agent-facing design data, not a render
    // input, and isn't a global in a home either (.impeccable/design.json at the root).
    expect(globals).not.toContain(home('.impeccable/design.json'));
    expect(affectedComponents(g, [home('.impeccable/design.json')])).toEqual({});
  });

  it("a gallery's import closure: a component gallery's → that component; a shared gallery file's → every component on the platform", async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['src/stories/fixtures.ts'])).toEqual({ web: ['Button', 'FormRow'] });
    expect(affectedComponents(g, ['src/gallery/theme.tsx'])).toEqual({ web: ALL_WEB });
    // the Storybook config dir is a shared gallery glob: an existing, a deleted or a new file there affects all of web
    expect(affectedComponents(g, ['.storybook/preview.tsx'])).toEqual({ web: ALL_WEB });
    expect(affectedComponents(g, ['.storybook/main.ts'])).toEqual({ web: ALL_WEB });
  });

  it('kit files under .izzy-ds/<p>/ touch that platform, except .izzy-ds/android/build/; the cache touches nothing', async () => {
    const ANDROID = { level: 'baseline', source: ['android/**/src/main/**/*.kt'], galleries: ['android/app/src/debug/kotlin/**/<component>Previews.kt'] };
    const cfg = config({ platforms: { web: WEB, ios: IOS, android: ANDROID }, outputs: ['web', 'ios', 'android'] });
    const specs = [testSpec({ name: 'Card', platforms: ['web', 'ios', 'android'], implementations: { web: 'src/components/Card.tsx' } })];
    const root = await repo({ '.izzy-ds/android/settings.gradle.kts': 'kit\n', '.izzy-ds/android/build/tmp/out.txt': 'build output\n' });
    const { graph: g } = await build(root, { config: cfg, specs });
    expect(affectedComponents(g, ['.izzy-ds/web/rendered.spec.mjs'])).toEqual({ web: ['Card'] });
    expect(affectedComponents(g, ['.izzy-ds/ios/IzzyDSTestKit/Sources/Kit.swift'])).toEqual({ ios: ['Card'] });
    expect(affectedComponents(g, ['.izzy-ds/android/settings.gradle.kts'])).toEqual({ android: ['Card'] });
    expect(affectedComponents(g, ['.izzy-ds/android/build/tmp/out.txt'])).toEqual({});
    expect(affectedComponents(g, ['.izzy-ds/cache/web/last.json', '.izzy-ds/cache/rendered/x.json', '.izzy-ds/baseline.json'])).toEqual({});
    const globals = g.globals.map((x) => x.file);
    expect(globals).toContain('.izzy-ds/android/settings.gradle.kts');
    expect(globals).not.toContain('.izzy-ds/android/build/tmp/out.txt');
    // a platform not built here gets no kit rule
    const { graph: webIos } = await build(root, { specs });
    expect(affectedComponents(webIos, ['.izzy-ds/android/settings.gradle.kts'])).toEqual({});
  });

  it('web lockfiles and build configs, at the repo root and in packageDir, are web global inputs', async () => {
    const { graph: g } = await build(await repo());
    for (const f of [
      'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'next.config.mjs', 'next.config.ts', 'tailwind.config.ts',
      'postcss.config.cjs', 'tsconfig.json', 'tsconfig.app.json', 'babel.config.js', '.babelrc', '.babelrc.json', '.postcssrc',
      '.postcssrc.json', '.postcssrc.mjs', 'package.json',
    ])
      expect(affectedComponents(g, [f]), f).toEqual({ web: ALL_WEB });
    expect(affectedComponents(g, ['src/components/tsconfig.json', 'src/package.json', 'Package.resolved'])).toEqual({});
    const root = await repo({
      'site/pnpm-lock.yaml': 'lockfileVersion: 9\n', 'site/tailwind.config.ts': 'export default {};\n', 'site/package.json': '{}\n', 'site/.babelrc': '{}\n',
    });
    const { graph: site } = await build(root, { config: config({ packageDir: 'site' }) });
    for (const f of ['site/pnpm-lock.yaml', 'site/tailwind.config.ts', 'site/tsconfig.base.json', 'site/package.json', 'site/.babelrc', 'package-lock.json', 'tsconfig.json'])
      expect(affectedComponents(site, [f]), f).toEqual({ web: ALL_WEB });
    expect(affectedComponents(site, ['site/src/tsconfig.json', 'other/next.config.mjs'])).toEqual({});
    const globals = site.globals.map((x) => x.file);
    for (const f of ['site/pnpm-lock.yaml', 'site/tailwind.config.ts', 'site/package.json', 'site/.babelrc', 'package-lock.json', 'next.config.mjs', 'tsconfig.json'])
      expect(globals).toContain(f);
  });

  it("a build config's import closure is a web global: a Tailwind preset counts", async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['tailwind.preset.js'])).toEqual({ web: ALL_WEB });
    // a build config that's no longer requested (deleted) still classifies by name
    expect(affectedComponents(g, ['postcss.config.mjs'])).toEqual({ web: ALL_WEB });
  });

  it('<packageDir>/public/** is a web global (fonts and images reached through url(), next/font/local, Storybook staticDirs)', async () => {
    const { graph: g } = await build(await repo());
    expect(affectedComponents(g, ['public/fonts/inter.woff2'])).toEqual({ web: ALL_WEB });
    expect(affectedComponents(g, ['public/images/hero.png'])).toEqual({ web: ALL_WEB }); // a new or deleted file
    const root = await repo({ 'site/public/logo.svg': '<svg/>\n' });
    const { graph: site } = await build(root, { config: config({ packageDir: 'site' }) });
    expect(site.globals).toContainEqual({ file: 'site/public/logo.svg', platforms: ['web'] });
    expect(affectedComponents(site, ['site/public/logo.svg'])).toEqual({ web: ALL_WEB });
    expect(affectedComponents(site, ['public/fonts/inter.woff2'])).toEqual({}); // not under packageDir
  });

  it('the kit walk never enters .build, .gradle or the Android kit build output', async () => {
    const ANDROID = { level: 'baseline', source: ['android/**/src/main/**/*.kt'] };
    const cfg = () => config({ platforms: { web: WEB, ios: IOS, android: ANDROID }, outputs: ['web', 'ios', 'android'] });
    const heavy: Record<string, string> = {
      '.izzy-ds/ios/tools/Package.swift': 'kit\n',
      '.izzy-ds/ios/IzzyDSTestKit/Package.swift': 'kit\n',
      '.izzy-ds/android/settings.gradle.kts': 'kit\n',
    };
    for (let i = 0; i < 12; i++) {
      heavy[`.izzy-ds/ios/tools/.build/checkouts/pkg${i}/Sources/F${i}.swift`] = 'build\n';
      heavy[`.izzy-ds/ios/IzzyDSTestKit/.build/debug/m${i}/o${i}.o`] = 'build\n';
      heavy[`.izzy-ds/android/.gradle/9.1/c${i}/x${i}.bin`] = 'build\n';
      heavy[`.izzy-ds/android/build/tmp/t${i}/y${i}.txt`] = 'build\n';
    }
    const root = await repo(heavy);
    const listed = await recordingReaddir(root, () => build(root, { config: cfg() }));
    for (const dir of ['.izzy-ds/ios/tools/.build', '.izzy-ds/ios/IzzyDSTestKit/.build', '.izzy-ds/android/.gradle', '.izzy-ds/android/build'])
      expect(listed.filter((d) => d === dir || d.startsWith(`${dir}/`)), dir).toEqual([]);
    expect(listed).toContain('.izzy-ds/ios/tools'); // the kit dir itself is walked
    const { graph: g } = await build(root, { config: cfg() });
    expect(g.globals.map((x) => x.file)).toEqual(expect.arrayContaining(['.izzy-ds/ios/tools/Package.swift', '.izzy-ds/android/settings.gradle.kts']));
  });

  it('never walks the tree for the web build inputs: a root .next/ and node_modules/ are not entered', async () => {
    const big: Record<string, string> = { '.next/server/app/page.js': 'built\n', 'node_modules/next/dist/server/next.js': 'dependency\n' };
    for (let i = 0; i < 40; i++) big[`.next/cache/webpack/client-${i % 8}/${i}.pack`] = 'cache\n';
    const root = await repo(big);
    const listed = await recordingReaddir(root, () => build(root));
    expect(listed.filter((d) => d === '.next' || d.startsWith('.next/'))).toEqual([]);
    expect(listed.filter((d) => d === 'node_modules' || d.startsWith('node_modules/'))).toEqual([]);
    // as many listings as in the same repo without them
    const plain = await repo();
    expect(listed).toHaveLength((await recordingReaddir(plain, () => build(plain))).length);
  });

  it.skipIf(process.platform === 'win32')('lists the root and packageDir once each, not below, and still finds the web build inputs in both', async () => {
    const outside = tempDir('izzy-ds-outside-');
    roots.push(outside);
    await writeFile(path.join(outside, 'next.config.js'), 'export default {};\n');
    const root = await repo({
      'site/pnpm-lock.yaml': 'lockfileVersion: 9\n',
      'site/tailwind.config.ts': 'export default {};\n',
      'site/src/tsconfig.json': '{}\n', // below packageDir: not a build input
      'site/tsconfig.d.json/x': 'a directory named like a config\n',
    });
    await symlink(path.join(outside, 'next.config.js'), path.join(root, 'site/next.config.js')); // a symlink is never an input
    const listed = await recordingReaddir(root, () => build(root, { config: config({ packageDir: 'site' }) }));
    // one listing for the build inputs, and at most one more where the site/public/** walk checks its start
    expect(listed.filter((d) => d === 'site').length).toBeLessThanOrEqual(2);
    expect(listed.filter((d) => d.startsWith('site/') && d !== 'site/public' && !d.startsWith('site/public/'))).toEqual([]);
    const { graph: g } = await build(root, { config: config({ packageDir: 'site' }) });
    const web = g.globals.filter((x) => x.platforms.join() === 'web').map((x) => x.file);
    for (const f of ['site/pnpm-lock.yaml', 'site/tailwind.config.ts', 'package-lock.json', 'next.config.mjs', 'tsconfig.json']) expect(web, f).toContain(f);
    const files = g.globals.map((x) => x.file);
    for (const f of ['site/next.config.js', 'site/tsconfig.d.json/x', 'site/src/tsconfig.json']) expect(files, f).not.toContain(f);
    // a packageDir that is a symlinked directory isn't followed, as a walk wouldn't
    await symlink(path.join(root, 'site'), path.join(root, 'linked'));
    const { graph: linked } = await build(root, { config: config({ packageDir: 'linked' }) });
    expect(linked.globals.map((x) => x.file).filter((f) => f.startsWith('linked/'))).toEqual([]);
    expect(linked.globals.map((x) => x.file)).toContain('package-lock.json');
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
      '.izzy-ds/web/playwright.config.mjs',
      '.storybook/preview.tsx',
      'next.config.mjs',
      'package-lock.json',
      'package.json',
      'public/fonts/inter.woff2',
      'specs/components/button.md',
      'specs/components/icon.md',
      'specs/foundations/color.md',
      'src/components/Button.stories.tsx',
      'src/components/Button.tsx',
      'src/components/Icon.stories.tsx',
      'src/components/Icon.tsx',
      'src/gallery/index.ts',
      'src/gallery/theme.tsx',
      'src/locales/en.json',
      'src/locales/fr.json',
      'src/stories/fixtures.ts',
      'src/styles/button.css',
      'src/styles/global.css',
      'styles/shared.css',
      'tailwind.config.ts',
      'tailwind.preset.js',
      'tokens-dist/registry.json',
      'tokens/color.tokens.json',
      'tsconfig.json',
    ]);
    expect(reachableInputs(g, 'ios', 'Button')).toEqual([
      '.izzy-ds/config.json',
      '.izzy-ds/ios/swiftlint.yml',
      'ios/Components/Button.swift',
      'ios/Components/Icon.swift',
      'ios/Gallery/ButtonGallery.swift',
      'ios/Gallery/IconGallery.swift',
      'ios/Localizable.xcstrings',
      'specs/components/button.md',
      'specs/components/icon.md',
      'specs/foundations/color.md',
      'styles/shared.css',
      'tokens-dist/registry.json',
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
      'tokens/color.tokens.json', 'tokens-dist/registry.json', 'src/gallery/index.ts', 'src/stories/fixtures.ts', 'src/gallery/theme.tsx',
      '.storybook/preview.tsx', '.izzy-ds/web/playwright.config.mjs', 'package-lock.json', 'next.config.mjs', 'tsconfig.json',
      'package.json', 'tailwind.preset.js', 'public/fonts/inter.woff2',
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
    const outside = tempDir('izzy-ds-outside-');
    roots.push(outside);
    await writeFile(path.join(outside, 'secret.css'), 'secret\n');
    await rm(path.join(root, 'src/styles/button.css'));
    await symlink(path.join(outside, 'secret.css'), path.join(root, 'src/styles/button.css'));
    await expect(webDigest(root)).rejects.toBeInstanceOf(UnsafePathError);
  });

  it('rejects for an unresolved platform or one not built here, as platformDigest does', async () => {
    const root = await repo();
    const { graph: g } = await build(root);
    const d = createDigester(root);
    await expect(componentDigest(g, d, 'ios', 'Button', X)).rejects.toThrow('ios is unresolved');
    await expect(platformDigest(g, d, 'ios', X)).rejects.toThrow('ios is unresolved');
    await expect(componentDigest(g, d, 'android', 'Button', X)).rejects.toThrow('android is not built here');
    await expect(platformDigest(g, d, 'android', X)).rejects.toThrow('android is not built here');
    const { graph: none } = await build(root, { web: { dependencies: null } });
    await expect(componentDigest(none, d, 'web', 'Button', X)).rejects.toThrow('web is unresolved');
  });

  it('stays the same when Card.tsx changes', async () => {
    const root = await repo();
    const base = await webDigest(root);
    for (const file of [
      'src/components/Card.tsx', 'src/patterns/FormRow.tsx', 'specs/patterns/form-row.md', 'ios/Components/Button.swift', 'README.md',
      'src/util/format.ts', '.izzy-ds/cache/web/last.json', '.izzy-ds/ios/swiftlint.yml', 'src/package.json',
    ]) {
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
    expect(await digest(root, 'web', { ...X, tier: 'nightly' })).not.toBe(base);
    let previous = base;
    for (const file of ['src/util/format.ts', 'specs/patterns/form-row.md', 'src/locales/fr.json', 'tokens/color.tokens.json', 'tsconfig.json']) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      const next = await digest(root, 'web');
      expect(next, file).not.toBe(previous);
      previous = next;
    }
    for (const file of ['README.md', 'ios/Components/Button.swift', 'src/generated/tokens.css', '.izzy-ds/cache/web/last.json']) {
      await writeRepoFile(root, file, `changed ${file}\n`);
      expect(await digest(root, 'web'), file).toBe(previous);
    }
  });
});

// PR #56 review round 2, Y10: what each consumer gets when web's dependencies() (a) names an unresolved file and returns
// null, (b) throws, (c) names one and throws (what the web walk now does in both orders, graph-review1-walk.test.ts Z06).
describe('an unresolved web closure and a reader failure, as the consumers see them (Y10)', () => {
  const FAILED = 'src/util/format.ts: svelte is not installed in the project'; // test input
  const scenarios: [string, StubAdapter['dependencies']][] = [
    ['(a) one unresolved', async (_ctx, _files, on) => { on?.('src/util/format.ts'); return null; }],
    ['(b) one reader throws', async () => { throw new Error(FAILED); }],
    ['(c) both', async (_ctx, _files, on) => { on?.('src/util/format.ts'); throw new Error(FAILED); }],
  ];
  it.each(scenarios)('%s', async (name, dependencies) => {
    const root = await repo();
    const cfg = config();
    const web = stubAdapter('web', { dependencies: WEB_DEPS });
    web.dependencies = dependencies;
    const ios = stubAdapter('ios', { dependencies: null });
    const ready = prepare(root, cfg, SPECS, [web, ios]);
    const g = await getGraph({ root, config: cfg, specs: SPECS, prepared: ready });
    const seen = {
      unresolved: g.unresolved.includes('web'),
      names: g.unresolvedFiles.web ?? [],
      errors: g.errors.map((e) => `${e.unit}: ${e.detail}`),
      fileScope: affectedComponents(g, ['src/util/format.ts']).web ?? [],
      attest: unverifiedClosures(g, ['web'], { ready, errors: [] }),
    };
    const thrown = name !== '(a) one unresolved';
    expect(seen).toEqual({
      unresolved: true,
      names: name === '(b) one reader throws' ? [] : ['src/util/format.ts'],
      errors: thrown ? [`web:dependencies: ${FAILED}`] : [],
      fileScope: ALL_WEB, // an unresolved platform: every component of it
      attest: [expect.stringMatching(name === '(b) one reader throws'
        ? /^web: its adapter could not resolve every import closure \(a computed/
        : /^web: its adapter could not resolve every import closure: unresolved in src\/util\/format\.ts \(/)],
    });
  });
});
