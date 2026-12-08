// Task 11: the DTCG writer. Proposals here are test inputs built from IZZY's real colours (spec §10): light
// ("Daylight terminal") text #101219, card #ffffff, amber #f5c542; dark (the izzy.agency site) background #0a0b10,
// text #dddacf. Member files and names are test inputs.
import { afterEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import type { GeneratedFile } from '../../src/core/seams.js';
import { NameCollisionError } from '../../src/core/names.js';
import { contrastFile, assertApproved, expectedTestFile, TOKENS_LAYOUT, writeTokenSource } from '../../src/lifecycle/adopt/dtcg.js';
import { clusterValues, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { ALIASES_PATH, type ProjectAliases } from '../../src/tokens/aliases.js';
import { toHex, type DtcgColor } from '../../src/tokens/color.js';
import { CONTRAST_PATH, loadContrastPairs } from '../../src/tokens/contrast.js';
import { compareExpected, loadExpectedCases } from '../../src/tokens/expected-output.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { buildRegistry } from '../../src/tokens/registry-build.js';
import { RESOLVER_PATH } from '../../src/tokens/resolver.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const roots: string[] = [];
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

const web = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });

/** An approved proposal: every cluster approved under its proposed name, brand izzy. */
function approved(members: ProposalMember[], appearances: Proposal['appearances']): Proposal {
  const p = clusterValues(members);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  p.appearances = appearances;
  return p;
}

function lightAndDark(): Proposal {
  return approved(
    [
      web('color', '#101219', '--color-ink'),
      web('color', '#ffffff', '--color-card'),
      web('color', '#dddacf', '--color-paper'),
      web('color', '#0a0b10', '--color-night'),
      web('color', '#f5c542', '--color-amber'),
      web('dimension', '6px', '--radius-control'),
      web('dimension', '16px', '--space-inset-md'),
    ],
    {
      light: { 'color.text.default': 'palette.ink', 'color.surface.default': 'palette.card' },
      dark: { 'color.text.default': 'palette.paper', 'color.surface.default': 'palette.night' },
    },
  );
}

const file = (files: GeneratedFile[], path: string) => {
  const f = files.find((x) => x.path === path);
  if (!f) throw new Error(`no ${path}`);
  return JSON.parse(f.contents as string) as Record<string, unknown>;
};

async function repoOf(files: GeneratedFile[]): Promise<string> {
  const tree: Record<string, string> = {
    // A valid Plan 0 config (test input).
    [CONFIG_PATH]: JSON.stringify({ version: 1, role: 'home', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' } }),
  };
  for (const f of files) tree[f.path] = f.contents as string;
  const root = await makeRepo(tree);
  roots.push(root);
  return root;
}

describe('writeTokenSource', () => {
  it('writes the resolver, foundation, brand, appearances, expected output and contrast pairs that Plan 1 loads', async () => {
    const { files, notes } = writeTokenSource(lightAndDark());
    expect(files.map((f) => f.path)).toEqual([
      RESOLVER_PATH,
      TOKENS_LAYOUT.foundation,
      TOKENS_LAYOUT.brand('izzy'),
      'tokens/appearance/light.tokens.json',
      'tokens/appearance/dark.tokens.json',
      ALIASES_PATH,
      'tokens/tests/core.json',
      CONTRAST_PATH,
    ]);
    expect(file(files, RESOLVER_PATH)).toEqual({
      version: '2025.10',
      name: 'IZZY',
      sets: { foundation: { sources: [{ $ref: 'foundation/imported.tokens.json' }] } },
      modifiers: {
        brand: { contexts: { izzy: [{ $ref: 'brands/izzy.tokens.json' }] }, default: 'izzy' },
        appearance: {
          contexts: { light: [{ $ref: 'appearance/light.tokens.json' }], dark: [{ $ref: 'appearance/dark.tokens.json' }] },
          default: 'light',
        },
      },
      resolutionOrder: [{ $ref: '#/sets/foundation' }, { $ref: '#/modifiers/brand' }, { $ref: '#/modifiers/appearance' }],
    });
    // Aliases follow the default appearance (light): slots only dark or nothing targets reach no semantic token.
    expect([...notes].sort()).toEqual([
      '--color-amber maps only to the primitive palette.amber; no alias written',
      '--color-night maps only to the primitive palette.night; no alias written',
      '--color-paper maps only to the primitive palette.paper; no alias written',
    ]);
    expect(file(files, ALIASES_PATH)).toEqual({
      version: 1,
      web: { '--color-card': 'color.surface.default', '--color-ink': 'color.text.default', '--radius-control': 'radius.control', '--space-inset-md': 'space.inset.md' },
    });

    const root = await repoOf(files);
    const source = await loadTokenSource(root);
    const perm = (a: string) => source.set.permutations.find((p) => p.input.brand === 'izzy' && p.input.appearance === a)!;
    const text = perm('light').tokens.get('color.text.default')!;
    expect(toHex(text.value as DtcgColor)).toBe('#101219');
    expect(text.tier).toBe('semantic');
    expect(toHex(perm('dark').tokens.get('color.text.default')!.value as DtcgColor)).toBe('#dddacf');
    expect(perm('light').tokens.get('palette.ink')!.tier).toBe('primitive');
    expect(perm('light').tokens.get('radius.control')!).toMatchObject({ tier: 'semantic', value: { value: 6, unit: 'px' } });

    // The pinned expected output passes Plan 1's own comparison.
    const cases = await loadExpectedCases(root);
    expect(cases.map((c) => `${c.brand}/${c.appearance}`)).toEqual(['izzy/light', 'izzy/dark']);
    expect(cases[0]!.tokens).toEqual({ 'color.surface.default': '#ffffff', 'color.text.default': '#101219' });
    expect(compareExpected(source.set, cases).map((u) => u.outcome)).toEqual(['pass', 'pass']);
    expect(await loadContrastPairs(root)).toEqual([{ foreground: 'color.text.default', background: 'color.surface.default', use: 'body' }]);
  });

  it('writes a dark-only project with one appearance, default dark, and one expected case', async () => {
    const p = approved([web('color', '#dddacf', '--color-paper'), web('color', '#0a0b10', '--color-night')], {
      dark: { 'color.text.default': 'palette.paper', 'color.surface.default': 'palette.night' },
    });
    const { files } = writeTokenSource(p);
    expect(files.filter((f) => f.path.startsWith('tokens/appearance/')).map((f) => f.path)).toEqual(['tokens/appearance/dark.tokens.json']);
    const resolver = file(files, RESOLVER_PATH) as { modifiers: { appearance: { default: string; contexts: object } } };
    expect(resolver.modifiers.appearance.default).toBe('dark');
    expect(Object.keys(resolver.modifiers.appearance.contexts)).toEqual(['dark']);
    expect((file(files, 'tokens/tests/core.json') as { cases: unknown[] }).cases).toHaveLength(1);
    const source = await loadTokenSource(await repoOf(files));
    expect(source.set.appearances).toEqual(['dark']);
  });

  it('gives every token its tier, and aliases web names only to semantic tokens', () => {
    const p = approved(
      [
        web('color', '#101219', '--color-ink'),
        web('color', '#f5c542', '--color-amber'),
        web('dimension', '6px', '--radius-control'),
        web('dimension', '2px', '--hairline'),
      ],
      { light: { 'color.text.default': 'palette.ink' } },
    );
    const hairline = p.clusters.find((c) => c.id === 'dimension:2px')!;
    hairline.proposedName = 'size.hairline';
    hairline.tier = 'primitive';
    const { files, notes } = writeTokenSource(p);
    const tiers: string[] = [];
    const walk = (node: unknown, inherited?: string) => {
      if (typeof node !== 'object' || node === null) return;
      const o = node as Record<string, unknown>;
      const ext = (o.$extensions as Record<string, { tier?: string }> | undefined)?.['agency.izzy.ds']?.tier ?? inherited;
      if ('$value' in o) {
        tiers.push(ext ?? 'none');
        return;
      }
      for (const [k, v] of Object.entries(o)) if (!k.startsWith('$')) walk(v, ext);
    };
    for (const f of files.filter((x) => x.path.endsWith('.tokens.json'))) walk(JSON.parse(f.contents as string));
    expect(tiers.length).toBe(5);
    expect(tiers).not.toContain('none');

    expect(file(files, ALIASES_PATH)).toEqual({ version: 1, web: { '--color-ink': 'color.text.default', '--radius-control': 'radius.control' } });
    expect(notes).toContain('--color-amber maps only to the primitive palette.amber; no alias written');
    expect(notes).toContain('--hairline maps only to the primitive size.hairline; no alias written');
  });

  it('leaves out an alias that equals a token\'s generated web name when given the config prefix', async () => {
    // A project already using the kit's prefix (test inputs): its own --izzy-* names are the generated ones.
    const p = approved(
      [web('color', '#101219', '--izzy-color-text-default'), web('color', '#ffffff', '--color-card'), web('dimension', '6px', '--izzy-radius-control'), web('dimension', '16px', '--space-inset-md')],
      { light: { 'color.text.default': 'palette.text-default', 'color.surface.default': 'palette.card' } },
    );
    const build = async (files: GeneratedFile[]) => {
      const source = await loadTokenSource(await repoOf(files));
      const aliases = JSON.parse(files.find((f) => f.path === ALIASES_PATH)!.contents as string) as ProjectAliases;
      return buildRegistry(source.set, 'izzy', aliases, { web: [], ios: [], android: [] });
    };

    // Without the prefix the writer can't know, and Plan 1 refuses the result.
    const bare = writeTokenSource(p);
    expect(file(bare.files, ALIASES_PATH)).toMatchObject({ web: { '--izzy-color-text-default': 'color.text.default', '--izzy-radius-control': 'radius.control' } });
    await expect(build(bare.files)).rejects.toBeInstanceOf(NameCollisionError);

    const { files, notes } = writeTokenSource(p, { prefix: 'izzy' });
    expect(file(files, ALIASES_PATH)).toEqual({ version: 1, web: { '--color-card': 'color.surface.default', '--space-inset-md': 'space.inset.md' } });
    expect(notes).toContain('--izzy-color-text-default is already defined by the generated CSS (prefix izzy); no alias written');
    expect(notes).toContain('--izzy-radius-control is already defined by the generated CSS (prefix izzy); no alias written');
    expect((await build(files)).tokens.find((t) => t.name === 'radius.control')!.aliases).toEqual([]);
  });

  it('aliases a CSS name that two colour clusters carry when either reaches a semantic token', () => {
    // --color-bg: #ffffff in :root and #000000 under [data-theme=dark]: two clusters, the dark one sorts first.
    const p = approved([web('color', '#000000', '--color-bg'), web('color', '#ffffff', '--color-bg'), web('color', '#f5c542', '--color-gold')], {
      light: { 'color.surface.page': 'palette.bg-light' },
      dark: { 'color.surface.page': 'palette.bg-dark' },
    });
    p.clusters.find((c) => c.id === 'color:#000000')!.proposedName = 'palette.bg-dark';
    p.clusters.find((c) => c.id === 'color:#ffffff')!.proposedName = 'palette.bg-light';
    const { files, notes } = writeTokenSource(p);
    expect(file(files, ALIASES_PATH)).toEqual({ version: 1, web: { '--color-bg': 'color.surface.page' } });
    expect(notes.filter((n) => n.includes('--color-bg'))).toEqual([]);
    expect(notes).toContain('--color-gold maps only to the primitive palette.gold; no alias written'); // a name that reaches none is still noted, once
    expect(notes.filter((n) => n.includes('--color-gold'))).toHaveLength(1);
  });

  it('adds a note and no contrast file when no pair can be derived', () => {
    const p = approved([web('color', '#f5c542', '--color-amber')], { light: { 'color.action.primary': 'palette.amber' } });
    const { files, notes } = writeTokenSource(p);
    expect(notes).toContain('declare tokens/contrast.json pairs by hand');
    expect(files.map((f) => f.path)).not.toContain(CONTRAST_PATH);
  });

  it('writes oklch and display-p3 colours in their own space, with a 6-digit hex', () => {
    const p = approved(
      [web('color', 'oklch(0.7 0.1 80)', '--color-sand'), web('color', 'color(display-p3 1 0.5 0)', '--color-flame'), web('color', 'rgb(16 18 25 / 0.5)', '--color-veil')],
      { light: { 'color.text.default': 'palette.sand', 'color.surface.default': 'palette.flame', 'color.focus.ring': 'palette.veil' } },
    );
    const brand = file(writeTokenSource(p).files, TOKENS_LAYOUT.brand('izzy')) as { palette: Record<string, { $value: DtcgColor }> };
    expect(brand.palette.sand!.$value).toMatchObject({ colorSpace: 'oklch', components: [0.7, 0.1, 80] });
    expect(brand.palette.flame!.$value).toMatchObject({ colorSpace: 'display-p3', components: [1, 0.5, 0] });
    expect(brand.palette.veil!.$value).toMatchObject({ colorSpace: 'srgb', alpha: 0.5, hex: '#101219' });
    for (const [k, slot] of Object.entries(brand.palette)) if (!k.startsWith('$')) expect(slot.$value.hex).toMatch(/^#[0-9a-f]{6}$/);
    const expected = file(writeTokenSource(p).files, 'tokens/tests/core.json') as { cases: { tokens: Record<string, string> }[] };
    expect(expected.cases[0]!.tokens['color.focus.ring']).toBe('#10121980');
  });
});

describe('assertApproved', () => {
  const problems = (p: Proposal): string => {
    try {
      assertApproved(p);
    } catch (err) {
      expect(err).toBeInstanceOf(PlanError);
      expect((err as PlanError).code).toBe('invalid');
      return (err as Error).message;
    }
    return '';
  };

  it('passes an approved proposal', () => {
    expect(problems(lightAndDark())).toBe('');
  });

  it('lists every problem in one error', () => {
    const p = lightAndDark();
    const [ink, card, paper, night] = ['palette.ink', 'palette.card', 'palette.paper', 'palette.night'].map((n) => p.clusters.find((c) => c.proposedName === n)!);
    const amber = p.clusters.find((c) => c.proposedName === 'palette.amber')!;
    amber.approved = false;
    card!.proposedName = 'palette.ink'; // a duplicate
    paper!.proposedName = 'palette.constructor';
    night!.proposedName = 'color.x';
    p.appearances.dark = { 'color.text.default': 'palette.paper' }; // lacks color.surface.default
    void ink;
    const message = problems(p);
    expect(message).toContain(amber.id);
    expect(message).toContain('palette.ink');
    expect(message).toMatch(/duplicate|used by/);
    expect(message).toContain('palette.constructor');
    expect(message).toContain('color.x');
    expect(message).toContain('appearance dark lacks "color.surface.default"');
  });

  it('refuses a mapping that lacks a key another appearance has, when every target is an approved slot', () => {
    const p = lightAndDark();
    p.appearances.dark = { 'color.text.default': 'palette.paper' };
    expect(problems(p)).toContain('appearance dark lacks "color.surface.default", which another appearance maps');
  });

  it('refuses a brand that is a Windows device name', () => {
    for (const brand of ['con', 'nul', 'aux', 'com1', 'lpt2']) {
      const p = lightAndDark();
      p.brand = brand;
      expect(problems(p), brand).toContain(`brand "${brand}" is a reserved Windows device name`);
    }
    const ok = lightAndDark();
    ok.brand = 'console';
    expect(problems(ok)).toBe('');
  });

  it('refuses a proposal with no appearance mapped, a bad brand and an empty name', () => {
    const p = lightAndDark();
    p.appearances = {};
    p.brand = 'Izzy Brand';
    p.name = ' ';
    const message = problems(p);
    expect(message).toContain('no appearance maps any colour');
    expect(message).toContain('brand "Izzy Brand" is not a valid context name');
    expect(message).toContain('name is empty: set the resolver name');
    p.appearances = { light: {} };
    expect(problems(p)).toContain('appearance light maps no colours; design it with the developer (izzy-ds never invents values)');
  });

  it('refuses a mapping to a slot that is not an approved palette slot', () => {
    const p = lightAndDark();
    p.appearances.light!['color.text.default'] = 'palette.nowhere';
    expect(problems(p)).toContain('palette.nowhere');
  });
});

describe('expectedTestFile and contrastFile', () => {
  it('pins cases in tokens/tests/core.json', () => {
    const f = expectedTestFile([{ brand: 'izzy', appearance: 'light', tokens: { 'color.text.default': '#101219' } }]);
    expect(f.path).toBe('tokens/tests/core.json');
    expect(JSON.parse(f.contents as string)).toEqual({ version: 1, cases: [{ brand: 'izzy', appearance: 'light', tokens: { 'color.text.default': '#101219' } }] });
  });

  it('pairs text with surfaces and on-<z> text with color.<z>.*, or returns null', () => {
    expect(contrastFile(['color.action.primary'])).toBeNull();
    const f = contrastFile(['color.text.default', 'color.text.on-action', 'color.surface.page', 'color.surface.raised', 'color.action.primary'])!;
    expect(f.path).toBe(CONTRAST_PATH);
    expect(JSON.parse(f.contents as string)).toEqual({
      version: 1,
      pairs: [
        { foreground: 'color.text.default', background: 'color.surface.page', use: 'body' },
        { foreground: 'color.text.default', background: 'color.surface.raised', use: 'body' },
        { foreground: 'color.text.on-action', background: 'color.action.primary', use: 'body' },
      ],
    });
  });
});
