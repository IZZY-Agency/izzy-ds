// `izzy-ds attest` (Plan 2 Task 13). Every repo, spec, token value and stub here is a labelled test input.
import { readFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { computeContext } from '../../src/check/attest.js';
import { createDigester } from '../../src/check/digest.js';
import { getGraph } from '../../src/check/graph.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import { attestCommand, type AttestCliOptions, type AttestDeps } from '../../src/cli/commands/attest.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { buildProgram } from '../../src/cli/program.js';
import { webAdapter } from '../../src/adapters/web/index.js';
import { loadConfig } from '../../src/core/config.js';
import type { ResolvedSet, Spec } from '../../src/core/seams.js';
import type { TokenResolver } from '../../src/core/token-resolvers.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { loadSpecs } from '../../src/spec/load.js';
import { testRegistry, testSpec } from '../support/fixtures.js';
import { fakeIO, makeRepo, removeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';

// test inputs
const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: ['src/generated/**'],
  components: ['src/components/*.tsx'],
  galleries: ['src/components/<component>.stories.tsx'],
  translations: ['src/locales/*.json'],
};
const CONFIG = JSON.stringify({
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' }, platforms: { web: WEB }, outputs: ['web'],
});
const REGISTRY = testRegistry(['color.action.primary']);

function specText(s: Spec): string {
  return [
    '---',
    `spec: izzy-ds/${s.kind}@1`,
    `name: ${s.name}`,
    `status: ${s.status}`,
    `platforms: [${s.platforms.join(', ')}]`,
    `built-from: [${s.builtFrom.join(', ')}]`,
    'tokens:',
    ...Object.entries(s.tokens).map(([p, names]) => `  ${p}: [${(names ?? []).join(', ')}]`),
    `states: [${s.states.join(', ')}]`,
    ...(s.kind === 'component' ? ['a11y:', '  role: button', '  min-target: { web: 24px }'] : []),
    'i18n:',
    '  expansion: 40%',
    '  rtl: mirror-icon-only',
    'implementations:',
    ...Object.entries(s.implementations).map(([p, v]) => `  ${p}: ${v}`),
    'fixtures: []',
    '---',
    '',
    `# ${s.name}`,
    '',
    ...['Purpose', 'Anatomy', 'Variants and states', 'Accessibility', 'Internationalisation', 'Platform mapping', "Do's and don'ts"].flatMap((h) => [`## ${h}`, '', `${s.builtFrom.join(' ')} ${s.states.join(' ')} text`, '']),
  ].join('\n');
}
const BUTTON = testSpec({ name: 'Button', tokens: { web: ['color.action.primary'] }, implementations: { web: 'src/components/Button.tsx' }, file: 'specs/components/button.md' });
const FILES: Record<string, string> = {
  '.izzy-ds/config.json': CONFIG,
  'tokens-dist/registry.json': JSON.stringify(REGISTRY),
  'specs/components/button.md': specText(BUTTON),
  'specs/foundations/color.md': 'colour foundations\n',
  'PRODUCT.md': 'product\n',
  'DESIGN.md': 'design\n',
  'src/components/Button.tsx': 'button\n',
  'src/components/Button.stories.tsx': 'stories\n',
};
const SET: ResolvedSet = {
  brands: ['izzy'],
  appearances: ['light', 'dark'],
  defaultPermutation: { brand: 'izzy', appearance: 'light' },
  permutations: (['light', 'dark'] as const).map((appearance) => ({
    input: { brand: 'izzy', appearance },
    tokens: new Map([['color.action.primary', { name: 'color.action.primary', type: 'color' as const, tier: 'semantic' as const, value: appearance === 'light' ? '#0055ff' : '#88aaff' }]]),
  })),
};
const resolver: TokenResolver = async () => SET;
const OK: AttestCliOptions = { impeccable: '4.7.0', commands: ['harden', 'audit', 'unslop', 'polish', 'audit'], p0: '0', p1: '0' };

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});
async function repo(files: Record<string, string> = FILES): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
const deps = (over: Partial<AttestDeps> = {}): Partial<AttestDeps> => ({ adapters: [stubAdapter('web', { dependencies: {} })], resolvers: [resolver], ...over });

async function attest(root: string, spec = 'Button', opts: Partial<AttestCliOptions> = {}, d: Partial<AttestDeps> = deps()) {
  const io = fakeIO(root);
  const code = await attestCommand(spec, { ...OK, ...opts }, io, d);
  return { code, io, out: io.stdout.join(''), err: io.stderr.join('') };
}
const exists = (root: string, rel: string) => readFile(path.join(root, rel), 'utf8').then(() => true, () => false);

// The real web adapter on an Astro project. The component is the web-install-astro fixture's; the page, the spec and
// the config are test inputs: the page holds Astro's redirect form, a `return` outside any function.
async function astroRepo(pageFrontmatter: string): Promise<string> {
  const component = await readFile(new URL('../fixtures/web-install-astro/src/components/SkipLink.astro', import.meta.url), 'utf8');
  const catalog = await readFile(new URL('../fixtures/web-install-astro/src/i18n/en.json', import.meta.url), 'utf8');
  const spec = testSpec({ name: 'SkipLink', tokens: { web: [] }, implementations: { web: 'src/components/SkipLink.astro' }, file: 'specs/components/skip-link.md' });
  const web = { level: 'baseline', source: ['src/**/*.astro'], generated: [], components: ['src/components/*.astro'], galleries: [], translations: ['src/i18n/*.json'] };
  return repo({
    '.izzy-ds/config.json': JSON.stringify({ ...JSON.parse(CONFIG), platforms: { web } }),
    'tokens-dist/registry.json': JSON.stringify(REGISTRY),
    [spec.file]: specText(spec),
    'specs/foundations/color.md': 'colour foundations\n',
    'PRODUCT.md': 'product\n',
    'DESIGN.md': 'design\n',
    'src/components/SkipLink.astro': component,
    'src/i18n/en.json': catalog,
    'src/pages/index.astro': `---\n${pageFrontmatter}\n---\n`,
  });
}

describe('izzy-ds attest on an Astro project', () => {
  it('writes the record when a page returns a redirect from its frontmatter', async () => {
    const root = await astroRepo("return Astro.redirect('/en/services/'); // test input");
    const r = await attest(root, 'SkipLink', {}, deps({ adapters: [webAdapter] }));
    expect([r.err, r.code]).toEqual(['', 0]);
    expect(await exists(root, '.izzy-ds/reviews/skip-link.json')).toBe(true);
  });

  it('refuses a page whose frontmatter has a syntax error: what it imports is unknown', async () => {
    const root = await astroRepo("import SkipLink from '../components/SkipLink.astro';\nconst = ; // test input");
    const r = await attest(root, 'SkipLink', {}, deps({ adapters: [webAdapter] }));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/web: .*could not resolve/);
    expect(r.err).toContain('unresolved in src/pages/index.astro (');
    expect(await exists(root, '.izzy-ds/reviews/skip-link.json')).toBe(false);
  });

  it('names the first three unresolved files and counts the rest', async () => {
    const root = await astroRepo("return Astro.redirect('/en/services/'); // test input");
    for (const n of ['a', 'b', 'c', 'd', 'e']) await writeRepoFile(root, `src/pages/${n}.astro`, '---\nconst = ; // test input\n---\n');
    const r = await attest(root, 'SkipLink', {}, deps({ adapters: [webAdapter] }));
    expect(r.code).toBe(2);
    expect(r.err).toContain('unresolved in src/pages/a.astro, src/pages/b.astro, src/pages/c.astro, and 2 more (');
  });
});

describe('izzy-ds attest', () => {
  it('writes the review record over the reviewed context and returns 0', async () => {
    const root = await repo();
    const { code, io, out, err } = await attest(root);
    expect(err).toBe('');
    expect(code).toBe(0);
    const config = await loadConfig(root);
    const { specs } = await loadSpecs(root);
    const { ready } = prepareAdapters({ root, cli: 'npx izzy-ds@0.0.0', config, registry: REGISTRY, specs, tier: 'pr', scope: { all: true }, adapters: [stubAdapter('web', { dependencies: {} })] });
    const graph = await getGraph({ root, config, specs, prepared: ready });
    const context = await computeContext({ root, config, spec: specs[0]!, specs, graph, resolved: SET, digester: createDigester(root) });
    const written = JSON.parse(await readFile(path.join(root, '.izzy-ds/reviews/button.json'), 'utf8')) as unknown;
    expect(written).toEqual({ version: 1, spec: 'Button', date: io.today(), impeccable: '4.7.0', commands: OK.commands, findings: { p0: 0, p1: 0 }, context });
    expect(out).toBe(`wrote .izzy-ds/reviews/button.json (context ${context.digest})\n`);
  });

  it('names every rendered exception of the spec it attests, with its rule, states and reason (issue #160)', async () => {
    const withExceptions = specText(BUTTON).replace(
      'fixtures: []',
      [
        'rendered-exceptions:', // test input
        '  - platform: web',
        '    rule: web/axe/color-contrast',
        '    states: [default]',
        "    configurations: ['*,light,*,*,*']",
        '    elements: all',
        "    reason: 'IZZY (2026-12-22): axe reads the gradient behind the link'",
        '    evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160]',
        '  - platform: web',
        '    rule: web/axe/link-name',
        '    states: [default]',
        '    configurations: all',
        '    elements: all',
        "    reason: 'IZZY (2026-01-02): to look at again'",
        '    evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160]',
        "    review-by: '2026-01-31'",
        'fixtures: []',
      ].join('\n'),
    );
    const root = await repo({ ...FILES, 'specs/components/button.md': withExceptions });
    const { code, out, err } = await attest(root);
    expect([err, code]).toEqual(['', 0]);
    const lines = out.trimEnd().split('\n');
    expect(lines.slice(1)).toEqual([
      'rendered exception in force: web web/axe/color-contrast at default (*,light,*,*,*): IZZY (2026-12-22): axe reads the gradient behind the link',
      expect.stringMatching(/^rendered exception expired \(review-by 2026-01-31\): web web\/axe\/link-name at default \(all\): IZZY \(2026-01-02\): to look at again$/),
    ]);
  });

  it('finds the spec by its kebab name too', async () => {
    const root = await repo();
    expect((await attest(root, 'button')).code).toBe(0);
  });

  it('writes the same bytes for the same tree in two different folders', async () => {
    const [a, b] = [await repo(), await repo()];
    expect((await attest(a)).code).toBe(0);
    expect((await attest(b)).code).toBe(0);
    const read = (r: string) => readFile(path.join(r, '.izzy-ds/reviews/button.json'), 'utf8');
    expect(await read(a)).toBe(await read(b));
  });

  it('P0 or P1 findings → 1, and nothing is written', async () => {
    const root = await repo();
    const { code, err } = await attest(root, 'Button', { p1: '1' });
    expect(code).toBe(1);
    expect(err).toContain('fix P0/P1 findings and re-run the reviews before attesting');
    expect(await exists(root, '.izzy-ds/reviews/button.json')).toBe(false);
  });

  it('exits 2 on a bad review sequence, an unknown spec, no resolver, a bad version or count, and a broken registry', async () => {
    const root = await repo();
    expect((await attest(root, 'Button', { commands: ['harden', 'unslop', 'polish', 'audit'] })).code).toBe(2);
    expect((await attest(root, 'Card')).code).toBe(2);
    expect((await attest(root, 'Button', {}, deps({ resolvers: [] }))).err).toContain('no token resolver registered');
    expect((await attest(root, 'Button', {}, deps({ resolvers: [] }))).code).toBe(2);
    expect((await attest(root, 'Button', { impeccable: 'latest' })).code).toBe(2);
    expect((await attest(root, 'Button', { p0: '-1' })).code).toBe(2);
    expect((await attest(root, 'Button', { p0: '1.5' })).code).toBe(2);
    expect(await exists(root, '.izzy-ds/reviews/button.json')).toBe(false);
    const broken = await repo({ ...FILES, 'tokens-dist/registry.json': '{' });
    const r = await attest(broken);
    expect(r.code).toBe(2);
    expect(r.err).toContain('tokens-dist/registry.json is not valid JSON');
  });

  it('exits 2 when the adapter is missing or its dependencies() fails', async () => {
    const root = await repo();
    expect((await attest(root, 'Button', {}, deps({ adapters: [] }))).code).toBe(2);
    const r = await attest(root, 'Button', {}, deps({ adapters: [stubAdapter('web', { dependencies: new Error('tsc exploded') })] }));
    expect(r.code).toBe(2);
    expect(r.err).toContain('web:dependencies');
    expect(await exists(root, '.izzy-ds/reviews/button.json')).toBe(false);
  });

  it('prints a stored command through the reader seam, from a subfolder (A11)', async () => {
    const files = { ...FILES, 'web/app/page.tsx': 'x\n' };
    delete (files as Record<string, string>)['tokens-dist/registry.json'];
    const root = await repo(files);
    const io = { ...fakeIO(path.join(root, 'web/app')), findRoot: async () => root };
    const code = await attestCommand('Button', OK, io, deps());
    const err = io.stderr.join('');
    expect(code).toBe(2);
    expect(err).toContain('tokens-dist/registry.json is missing');
    expect(err).not.toContain(`run npx izzy-ds@${kitVersion()} build`);
    expect(err).toMatch(/run npx --prefix=\/ izzy-ds@[^ ]+ --root .+ build/);
  });

  it('refuses to write through a symlinked reviews folder (A01)', async () => {
    const root = await repo({ ...FILES, 'docs/reviews/keep.md': 'x\n' });
    await symlink(path.join(root, 'docs/reviews'), path.join(root, '.izzy-ds/reviews'));
    const r = await attest(root);
    expect(r.code).toBe(2);
    expect(r.err).toContain('.izzy-ds/reviews is a symlink');
    expect(await exists(root, 'docs/reviews/button.json')).toBe(false);
  });

  it('refuses when web could not resolve its import closures (A02)', async () => {
    const root = await repo();
    const r = await attest(root, 'Button', {}, deps({ adapters: [stubAdapter('web', { dependencies: null })] }));
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/web: .*could not resolve/);
    expect(await exists(root, '.izzy-ds/reviews/button.json')).toBe(false);
  });

  it('two specs whose names share a record are both refused before any write (A05)', async () => {
    const url = testSpec({ name: 'URL', tokens: { web: [] }, implementations: { web: 'src/components/Url.tsx' }, file: 'specs/components/url.md' });
    const pattern = testSpec({ name: 'Url', kind: 'pattern', builtFrom: ['Button'], tokens: { web: [] }, implementations: { web: 'src/components/UrlPattern.tsx' }, file: 'specs/patterns/url.md' });
    const root = await repo({ ...FILES, [url.file]: specText(url), [pattern.file]: specText(pattern) });
    const { problems, specs } = await loadSpecs(root);
    expect(specs.map((s) => s.name)).toEqual(['Button']);
    expect(problems).toContainEqual(expect.objectContaining({ field: 'name', message: expect.stringContaining('.izzy-ds/reviews/url.json') }));
    for (const name of ['URL', 'Url', 'url']) {
      const r = await attest(root, name);
      expect(r.code, name).toBe(2);
    }
    expect(await exists(root, '.izzy-ds/reviews/url.json')).toBe(false);
  });

  it('is a built command', () => {
    expect(Object.keys(NOT_BUILT)).not.toContain('attest');
    const cmd = buildProgram().commands.find((c) => c.name() === 'attest');
    expect(cmd?.description()).not.toContain('not built');
    expect(cmd?.options.map((o) => o.long)).toEqual(['--impeccable', '--commands', '--p0', '--p1']);
  });
});
