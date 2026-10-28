// Token sets, brands and config in this suite are test inputs (see token-sets.ts), not a real brand.
import { describe, expect, it } from 'vitest';
import {
  projectionOf,
  selectorsFor,
  tailwindName,
  WEB_OUT,
  webDistDir,
  webTokenOutput,
  type ThemesManifest,
} from '../../../src/adapters/web/tokens/output.js';
import { ConfigError, parseConfig, type Config } from '../../../src/core/config.js';
import { EscapeError } from '../../../src/core/escape.js';
import { platformNames } from '../../../src/core/names.js';
import type { GeneratedFile, Permutation, ResolvedSet, ResolvedToken } from '../../../src/core/seams.js';
import { HarnessError } from '../../../src/tokens/style-dictionary.js';
import { configJson, fourAppearanceSet, INK, makeSet, tokensFor, twoBrandSet } from './token-sets.js';

const p = (brand: string, appearance: string): Permutation => ({ brand, appearance });
const A_LIGHT = p('a', 'light');
const config = (over: Record<string, unknown> = {}): Config => parseConfig(configJson(over));
const TAILWIND = config({ outputOptions: { web: { tailwind: true } } });
const text = (f: GeneratedFile | undefined): string => {
  if (f === undefined) throw new Error('file missing');
  return typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('utf8');
};
const file = (files: GeneratedFile[], name: string) => text(files.find((f) => f.path === `dist/css/${name}`));

// tokens.css as blocks: the selector array each block was written with, and its declarations.
interface Block {
  selector: string[];
  decls: Map<string, string>;
}
function blocks(css: string): Block[] {
  const out: Block[] = [];
  const stack: string[] = [];
  for (const line of css.split('\n')) {
    const open = /^\s*(.+) \{$/.exec(line);
    if (open) {
      stack.push(open[1]!);
      if (!open[1]!.startsWith('@media')) out.push({ selector: [...stack], decls: new Map() });
      continue;
    }
    if (/^\s*\}$/.test(line)) {
      stack.pop();
      continue;
    }
    const decl = /^\s*(--[a-z0-9-]+): (.*);$/.exec(line);
    if (decl) out[out.length - 1]!.decls.set(decl[1]!, decl[2]!);
    else if (line.trim() !== '') throw new Error(`unexpected line ${JSON.stringify(line)}`);
  }
  return out;
}
const INK_VAR = '--fx-color-text-default';

describe('selectorsFor', () => {
  it('writes the default permutation on :root', () => {
    expect(selectorsFor(A_LIGHT, A_LIGHT)).toEqual([[':root']]);
  });
  it('writes a dark appearance on its attribute, or on the system preference while the attribute is absent', () => {
    expect(selectorsFor(p('a', 'dark'), A_LIGHT)).toEqual([
      ['[data-theme="dark"]'],
      ['@media (prefers-color-scheme: dark)', ':root:not([data-theme])'],
    ]);
  });
  it('writes another brand on its attribute', () => {
    expect(selectorsFor(p('b', 'light'), A_LIGHT)).toEqual([['[data-brand="b"]']]);
    expect(selectorsFor(p('b', 'dark'), A_LIGHT)).toEqual([
      ['[data-brand="b"][data-theme="dark"]'],
      ['@media (prefers-color-scheme: dark)', '[data-brand="b"]:not([data-theme])'],
    ]);
  });
  it('writes high contrast on data-contrast or prefers-contrast', () => {
    expect(selectorsFor(p('a', 'high-contrast'), A_LIGHT)).toEqual([
      ['[data-contrast="more"]'],
      ['@media (prefers-contrast: more)', ':root:not([data-contrast])'],
    ]);
  });
  it('writes two conditions as attribute/attribute, media/media, attribute/media, media/attribute', () => {
    expect(selectorsFor(p('a', 'dark-high-contrast'), A_LIGHT)).toEqual([
      ['[data-theme="dark"][data-contrast="more"]'],
      ['@media (prefers-color-scheme: dark) and (prefers-contrast: more)', ':root:not([data-theme]):not([data-contrast])'],
      ['@media (prefers-contrast: more)', '[data-theme="dark"]:not([data-contrast])'],
      ['@media (prefers-color-scheme: dark)', '[data-contrast="more"]:not([data-theme])'],
    ]);
    expect(selectorsFor(p('b', 'dark-high-contrast'), A_LIGHT)).toEqual([
      ['[data-brand="b"][data-theme="dark"][data-contrast="more"]'],
      ['@media (prefers-color-scheme: dark) and (prefers-contrast: more)', '[data-brand="b"]:not([data-theme]):not([data-contrast])'],
      ['@media (prefers-contrast: more)', '[data-brand="b"][data-theme="dark"]:not([data-contrast])'],
      ['@media (prefers-color-scheme: dark)', '[data-brand="b"][data-contrast="more"]:not([data-theme])'],
    ]);
  });
  it('conditions on the axes that differ from a dark default', () => {
    const def = p('a', 'dark');
    expect(selectorsFor(def, def)).toEqual([[':root']]);
    expect(selectorsFor(A_LIGHT, def)).toEqual([
      ['[data-theme="light"]'],
      ['@media (prefers-color-scheme: light)', ':root:not([data-theme])'],
    ]);
    expect(selectorsFor(p('a', 'dark-high-contrast'), def)).toEqual([
      ['[data-contrast="more"]'],
      ['@media (prefers-contrast: more)', ':root:not([data-contrast])'],
    ]);
    expect(selectorsFor(p('a', 'high-contrast'), def)[0]).toEqual(['[data-theme="light"][data-contrast="more"]']);
  });
  it('refuses an appearance outside the resolver profile', () => {
    expect(() => selectorsFor(p('a', 'sepia'), A_LIGHT)).toThrow(/not an appearance/);
  });
  it('refuses a high-contrast default: a page can force high contrast on, never off', () => {
    expect(() => selectorsFor(A_LIGHT, p('a', 'high-contrast'))).toThrow(/default appearance/);
  });
  it('returns new arrays on every call', () => {
    const first = selectorsFor(p('a', 'dark'), A_LIGHT);
    first[1]!.reverse();
    expect(selectorsFor(p('a', 'dark'), A_LIGHT)[1]).toEqual(['@media (prefers-color-scheme: dark)', ':root:not([data-theme])']);
  });
});

describe('projectionOf', () => {
  it('is the default brand in light when light exists', () => {
    expect(projectionOf(twoBrandSet())).toEqual(A_LIGHT);
    expect(projectionOf(makeSet(['a', 'b'], ['light', 'dark'], p('b', 'dark')))).toEqual(p('b', 'light'));
  });
  it('is the default permutation when there is no light', () => {
    expect(projectionOf(makeSet(['a'], ['dark', 'dark-high-contrast'], p('a', 'dark')))).toEqual(p('a', 'dark'));
  });
});

describe('webDistDir', () => {
  it('is dist/css at a home and under the mounted home in a consumer', () => {
    expect(WEB_OUT).toBe('dist/css');
    expect(webDistDir({ role: 'both' })).toBe('dist/css');
    expect(webDistDir({ role: 'home' })).toBe('dist/css');
    expect(webDistDir({ role: 'consumer' })).toBe('.izzy-ds/home/dist/css');
  });
});

describe('tailwindName', () => {
  it('maps each Tailwind namespace', () => {
    expect(tailwindName('color.text.default', 'color')).toBe('--color-text-default');
    expect(tailwindName('space.inline.md', 'dimension')).toBe('--spacing-inline-md');
    expect(tailwindName('radius.control', 'dimension')).toBe('--radius-control');
    expect(tailwindName('font-size.sm', 'dimension')).toBe('--text-sm');
    expect(tailwindName('font.family.mono', 'fontFamily')).toBe('--font-mono');
    expect(tailwindName('font-weight.bold', 'fontWeight')).toBe('--font-weight-bold');
    expect(tailwindName('letter-spacing.label', 'dimension')).toBe('--tracking-label');
    expect(tailwindName('line-height.base', 'number')).toBe('--leading-base');
    expect(tailwindName('shadow.raised', 'shadow')).toBe('--shadow-raised');
    expect(tailwindName('motion.easing.standard', 'cubicBezier')).toBe('--ease-standard');
  });
  it('keeps the whole name of a typed token outside its namespace group, so it cannot shadow one inside it', () => {
    expect(tailwindName('button.primary.background', 'color')).toBe('--color-button-primary-background');
    expect(tailwindName('elevation.card', 'shadow')).toBe('--shadow-elevation-card');
    expect(tailwindName('easing.standard', 'cubicBezier')).toBe('--ease-easing-standard');
  });
  it('maps anything else to null', () => {
    expect(tailwindName('size.target.web', 'dimension')).toBeNull();
    expect(tailwindName('motion.duration.base', 'duration')).toBeNull();
    expect(tailwindName('typography.label', 'typography')).toBeNull();
    expect(tailwindName('brand.family.display', 'fontFamily')).toBeNull();
    expect(tailwindName('font.family', 'fontFamily')).toBeNull();
  });
});

describe('webTokenOutput.generate', () => {
  it('is the web platform', () => expect(webTokenOutput.platform).toBe('web'));

  it('returns tokens.css and themes.json, plus tailwind.css when outputOptions.web.tailwind is true', async () => {
    expect((await webTokenOutput.generate(twoBrandSet(), config())).map((f) => f.path)).toEqual(['dist/css/tokens.css', 'dist/css/themes.json']);
    expect((await webTokenOutput.generate(twoBrandSet(), TAILWIND)).map((f) => f.path)).toEqual([
      'dist/css/tokens.css',
      'dist/css/tailwind.css',
      'dist/css/themes.json',
    ]);
  });

  it('declares exactly the web names of the non-primitive tokens in every block', async () => {
    const set = twoBrandSet();
    const css = file(await webTokenOutput.generate(set, config()), 'tokens.css');
    const ui = [...set.permutations[0]!.tokens.values()].filter((t) => t.tier !== 'primitive');
    const expected = ui.map((t) => platformNames(t.name, t.type, 'fx').web).sort();
    for (const block of blocks(css)) expect([...block.decls.keys()].sort()).toEqual(expected);
    expect(css).not.toContain('palette');
  });

  it('writes the default brand first, its other appearances next, then each other brand the same way', async () => {
    const out = blocks(file(await webTokenOutput.generate(twoBrandSet(), config()), 'tokens.css'));
    expect(out.map((b) => [b.selector, b.decls.get(INK_VAR)])).toEqual([
      [[':root'], INK['a/light']!.css],
      [['[data-theme="dark"]'], INK['a/dark']!.css],
      [['@media (prefers-color-scheme: dark)', ':root:not([data-theme])'], INK['a/dark']!.css],
      [['[data-brand="b"]'], INK['b/light']!.css],
      [['[data-brand="b"][data-theme="dark"]'], INK['b/dark']!.css],
      [['@media (prefers-color-scheme: dark)', '[data-brand="b"]:not([data-theme])'], INK['b/dark']!.css],
    ]);
  });

  it('writes one-condition appearances before two-condition ones, ties in APPEARANCES order', async () => {
    const light = blocks(file(await webTokenOutput.generate(fourAppearanceSet(), config()), 'tokens.css'));
    expect(light.map((b) => b.decls.get(INK_VAR))).toEqual(
      ['a/light', 'a/dark', 'a/dark', 'a/high-contrast', 'a/high-contrast', 'a/dark-high-contrast', 'a/dark-high-contrast', 'a/dark-high-contrast', 'a/dark-high-contrast'].map(
        (k) => INK[k]!.css,
      ),
    );
    const darkDefault = makeSet(['a'], ['light', 'dark', 'high-contrast', 'dark-high-contrast'], p('a', 'dark'));
    const dark = blocks(file(await webTokenOutput.generate(darkDefault, config()), 'tokens.css'));
    expect(dark.map((b) => b.decls.get(INK_VAR))).toEqual(
      ['a/dark', 'a/light', 'a/light', 'a/dark-high-contrast', 'a/dark-high-contrast', 'a/high-contrast', 'a/high-contrast', 'a/high-contrast', 'a/high-contrast'].map(
        (k) => INK[k]!.css,
      ),
    );
  });

  it('pins the default block: values through cssValue, aliases resolved once, sorted by token name', async () => {
    const css = file(await webTokenOutput.generate(twoBrandSet(), config()), 'tokens.css');
    expect(css.startsWith(
      [
        ':root {',
        '  --fx-button-primary-background: #f5c542;',
        '  --fx-color-action-primary: #f5c542;',
        '  --fx-color-overlay-scrim: rgb(0 0 0 / 0.4);',
        '  --fx-color-text-default: #333333;',
        '  --fx-font-size-sm: 13px;',
        '  --fx-font-weight-bold: 700;',
        '  --fx-font-family-mono: "JetBrains Mono", monospace;',
        '  --fx-letter-spacing-label: 0.78px;',
        '  --fx-line-height-base: 1.5;',
        '  --fx-motion-duration-base: 200ms;',
        '  --fx-motion-easing-standard: cubic-bezier(0.16, 1, 0.3, 1);',
        '  --fx-radius-control: 4px;',
        '  --fx-shadow-raised: 0 2px 4px 0 rgb(0 0 0 / 0.2);',
        '  --fx-size-target-web: 24px;',
        '  --fx-space-inline-md: 12px;',
        '  --fx-typography-label: 700 13px/1.5 "JetBrains Mono", monospace;',
        '}',
        '[data-theme="dark"] {',
        '',
      ].join('\n'),
    )).toBe(true);
    expect(css).toContain('@media (prefers-color-scheme: dark) {\n  :root:not([data-theme]) {\n    --fx-button-primary-background: #f5c542;\n');
    expect(css.endsWith('  }\n}\n')).toBe(true);
  });

  it('returns byte-identical files on every call, whatever the order of the permutations', async () => {
    const first = await webTokenOutput.generate(twoBrandSet(), TAILWIND);
    expect(await webTokenOutput.generate(twoBrandSet(), TAILWIND)).toEqual(first);
    const shuffled: ResolvedSet = { ...twoBrandSet(), permutations: [...twoBrandSet().permutations].reverse() };
    expect(await webTokenOutput.generate(shuffled, TAILWIND)).toEqual(first);
  });

  it('writes tailwind.css as a fixed namespace reset, then @theme inline pointing at the registry variables', async () => {
    expect(file(await webTokenOutput.generate(twoBrandSet(), TAILWIND), 'tailwind.css')).toBe(
      [
        '@theme {',
        '  --color-*: initial;',
        '  --font-*: initial;',
        '  --text-*: initial;',
        '  --radius-*: initial;',
        '  --shadow-*: initial;',
        '  --ease-*: initial;',
        '}',
        '@theme inline {',
        '  --color-button-primary-background: var(--fx-button-primary-background);',
        '  --color-action-primary: var(--fx-color-action-primary);',
        '  --color-overlay-scrim: var(--fx-color-overlay-scrim);',
        '  --color-text-default: var(--fx-color-text-default);',
        '  --text-sm: var(--fx-font-size-sm);',
        '  --font-weight-bold: var(--fx-font-weight-bold);',
        '  --font-mono: var(--fx-font-family-mono);',
        '  --tracking-label: var(--fx-letter-spacing-label);',
        '  --leading-base: var(--fx-line-height-base);',
        '  --ease-standard: var(--fx-motion-easing-standard);',
        '  --radius-control: var(--fx-radius-control);',
        '  --shadow-raised: var(--fx-shadow-raised);',
        '  --spacing-inline-md: var(--fx-space-inline-md);',
        '}',
        '',
      ].join('\n'),
    );
  });

  it('declares one @theme inline variable per token whose tailwindName is not null', async () => {
    const set = twoBrandSet();
    const css = file(await webTokenOutput.generate(set, TAILWIND), 'tailwind.css');
    const inline = css.slice(css.indexOf('@theme inline {'));
    const declared = [...inline.matchAll(/^ {2}(--[a-z0-9-]+):/gm)].map((m) => m[1]).sort();
    const expected = [...set.permutations[0]!.tokens.values()]
      .filter((t) => t.tier !== 'primitive')
      .map((t) => tailwindName(t.name, t.type))
      .filter((n) => n !== null)
      .sort();
    expect(declared).toEqual(expected);
  });

  it('writes themes.json with the Tailwind map, or {} without Tailwind', async () => {
    const set = twoBrandSet();
    const base: Omit<ThemesManifest, 'tailwind'> = {
      v: 1,
      prefix: 'fx',
      brands: ['a', 'b'],
      appearances: ['light', 'dark'],
      default: A_LIGHT,
      projection: A_LIGHT,
    };
    const plain = file(await webTokenOutput.generate(set, config()), 'themes.json');
    expect(JSON.parse(plain)).toEqual({ ...base, tailwind: {} });
    expect(plain).toBe(`${JSON.stringify(JSON.parse(plain), null, 2)}\n`);
    const withTailwind = file(await webTokenOutput.generate(set, TAILWIND), 'themes.json');
    const tailwind = {
      '--color-action-primary': 'color.action.primary',
      '--color-button-primary-background': 'button.primary.background',
      '--color-overlay-scrim': 'color.overlay.scrim',
      '--color-text-default': 'color.text.default',
      '--ease-standard': 'motion.easing.standard',
      '--font-mono': 'font.family.mono',
      '--font-weight-bold': 'font-weight.bold',
      '--leading-base': 'line-height.base',
      '--radius-control': 'radius.control',
      '--shadow-raised': 'shadow.raised',
      '--spacing-inline-md': 'space.inline.md',
      '--text-sm': 'font-size.sm',
      '--tracking-label': 'letter-spacing.label',
    };
    expect(JSON.parse(withTailwind)).toEqual({ ...base, tailwind });
    // keys in code-point order, so the bytes don't depend on token order
    expect(Object.keys(JSON.parse(withTailwind).tailwind)).toEqual(Object.keys(tailwind));
  });

  it('reads outputOptions.web only: platforms.web.options never turns Tailwind on', async () => {
    const viaPlatform = config({ platforms: { web: { level: 'observe', options: { tailwind: true } } } });
    expect((await webTokenOutput.generate(twoBrandSet(), viaPlatform)).map((f) => f.path)).not.toContain('dist/css/tailwind.css');
    const noPlatform = config({ outputOptions: { web: { tailwind: true } } });
    expect(noPlatform.platforms.web).toBeUndefined();
    expect((await webTokenOutput.generate(twoBrandSet(), noPlatform)).map((f) => f.path)).toContain('dist/css/tailwind.css');
  });

  it('refuses invalid output options with a ConfigError naming the field', async () => {
    const bad = config({ outputOptions: { web: { tailwind: 'yes' } } });
    await expect(webTokenOutput.generate(twoBrandSet(), bad)).rejects.toThrow(ConfigError);
    await expect(webTokenOutput.generate(twoBrandSet(), bad)).rejects.toThrow(/^outputOptions\.web\.tailwind: /);
    await expect(webTokenOutput.generate(twoBrandSet(), config({ outputOptions: { web: { tw: true } } }))).rejects.toThrow(/^outputOptions\.web/);
  });

  it('writes empty blocks, and never throws, for a set with no UI tokens', async () => {
    const onlyPrimitives = (q: Permutation) => new Map([...tokensFor(q)].filter(([, t]) => t.tier === 'primitive'));
    const set = makeSet(['a'], ['light', 'dark'], A_LIGHT, onlyPrimitives);
    const files = await webTokenOutput.generate(set, TAILWIND);
    expect(file(files, 'tokens.css')).toBe(
      ':root {\n\n}\n[data-theme="dark"] {\n\n}\n@media (prefers-color-scheme: dark) {\n  :root:not([data-theme]) {\n\n  }\n}\n',
    );
    expect(file(files, 'tailwind.css')).toBe(
      '@theme {\n  --color-*: initial;\n  --font-*: initial;\n  --text-*: initial;\n  --radius-*: initial;\n  --shadow-*: initial;\n  --ease-*: initial;\n}\n@theme inline {\n\n}\n',
    );
    expect(JSON.parse(file(files, 'themes.json')).tailwind).toEqual({});
  });

  it('still writes tailwind.css, reset block included, when no UI token maps to Tailwind', async () => {
    const unmapped = (q: Permutation) =>
      new Map([...tokensFor(q)].filter(([n, t]) => t.tier === 'primitive' || n === 'size.target.web' || n === 'motion.duration.base'));
    const files = await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, unmapped), TAILWIND);
    expect(file(files, 'tailwind.css')).toBe(
      '@theme {\n  --color-*: initial;\n  --font-*: initial;\n  --text-*: initial;\n  --radius-*: initial;\n  --shadow-*: initial;\n  --ease-*: initial;\n}\n@theme inline {\n\n}\n',
    );
    expect(file(files, 'tokens.css')).toBe(':root {\n  --fx-motion-duration-base: 200ms;\n  --fx-size-target-web: 24px;\n}\n');
    expect(JSON.parse(file(files, 'themes.json')).tailwind).toEqual({});
  });

  it('refuses two tokens with the same Tailwind name', async () => {
    const withClash = (q: Permutation) => {
      const map = tokensFor(q);
      const clash: ResolvedToken = { name: 'color.button.primary.background', type: 'color', tier: 'semantic', value: { colorSpace: 'srgb', components: [0, 0, 0] } };
      map.set(clash.name, clash);
      return map;
    };
    const set = makeSet(['a'], ['light'], A_LIGHT, withClash);
    await expect(webTokenOutput.generate(set, config())).resolves.toHaveLength(2);
    await expect(webTokenOutput.generate(set, TAILWIND)).rejects.toThrow(HarnessError);
    await expect(webTokenOutput.generate(set, TAILWIND)).rejects.toThrow(/color-button-primary-background/);
  });

  it('names the token whose value has no CSS form', async () => {
    const withGradient = (q: Permutation) => {
      const map = tokensFor(q);
      map.set('gradient.fade', { name: 'gradient.fade', type: 'gradient' as ResolvedToken['type'], tier: 'semantic', value: [{ color: { colorSpace: 'srgb', components: [0, 0, 0] }, position: 0 }] });
      return map;
    };
    const set = makeSet(['a'], ['light'], A_LIGHT, withGradient);
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(EscapeError);
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(/gradient\.fade/);
  });

  it('refuses a set whose default permutation is missing', async () => {
    const set = twoBrandSet();
    set.permutations = set.permutations.filter((q) => !(q.input.brand === 'a' && q.input.appearance === 'light'));
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(/default permutation/);
  });
});
