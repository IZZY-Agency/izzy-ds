// Token sets, brands and config in this suite are test inputs (see token-sets.ts), not a real brand.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import {
  projectionOf,
  selectorsFor,
  TAILWIND_NAMESPACES,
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
const file = (files: GeneratedFile[], name: string) => text(files.find((f) => f.path === `tokens-dist/css/${name}`));

// The reset tailwind.css opens with: every Tailwind 4.3.3 theme namespace whose utilities set a constrained property,
// in theme.css order. --breakpoint and --container stay (responsive and container-query variants), and so do
// --drop-shadow, --blur (filter isn't constrained), --perspective, --aspect and the --default-font ones.
const RESET_LINES = [
  '  --font-*: initial;',
  '  --color-*: initial;',
  '  --spacing-*: initial;',
  '  --text-*: initial;',
  '  --font-weight-*: initial;',
  '  --tracking-*: initial;',
  '  --leading-*: initial;',
  '  --radius-*: initial;',
  '  --shadow-*: initial;',
  '  --inset-shadow-*: initial;',
  '  --text-shadow-*: initial;',
  '  --ease-*: initial;',
  '  --animate-*: initial;',
  '  --default-transition-*: initial;',
  '  --max-width-*: initial;',
];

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
  it('refuses a high-contrast default, naming the resolver default and the fix', () => {
    for (const def of ['high-contrast', 'dark-high-contrast']) {
      let message = '';
      try {
        selectorsFor(A_LIGHT, p('a', def));
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toContain(`the token resolver's default appearance (modifiers.appearance.default) is "${def}"`);
      expect(message).toContain('make "light" or "dark" the default');
    }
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
  it('is tokens-dist/css at a home and under the mounted home in a consumer', () => {
    expect(WEB_OUT).toBe('tokens-dist/css');
    expect(webDistDir({ role: 'both' })).toBe('tokens-dist/css');
    expect(webDistDir({ role: 'home' })).toBe('tokens-dist/css');
    expect(webDistDir({ role: 'consumer' })).toBe('.izzy-ds/home/tokens-dist/css');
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
    expect((await webTokenOutput.generate(twoBrandSet(), config())).map((f) => f.path)).toEqual(['tokens-dist/css/tokens.css', 'tokens-dist/css/themes.json']);
    expect((await webTokenOutput.generate(twoBrandSet(), TAILWIND)).map((f) => f.path)).toEqual([
      'tokens-dist/css/tokens.css',
      'tokens-dist/css/tailwind.css',
      'tokens-dist/css/themes.json',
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

  it('writes tailwind.css as the namespace reset, then @theme inline pointing at the registry variables', async () => {
    expect(file(await webTokenOutput.generate(twoBrandSet(), TAILWIND), 'tailwind.css')).toBe(
      [
        '@theme {',
        ...RESET_LINES,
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
        '@theme inline {',
        '  --default-transition-timing-function: var(--fx-motion-easing-standard);',
        '}',
        '',
      ].join('\n'),
    );
  });

  // Plan 4 Task 22 ruling: Plan 1's standard names define a default easing (motion.easing.standard) and no default
  // duration, so only the easing is Tailwind's transition default, and only when the set defines it as a UI token.
  it("maps motion.easing.standard to Tailwind's default transition easing, and leaves the duration unset", async () => {
    const css = file(await webTokenOutput.generate(twoBrandSet(), TAILWIND), 'tailwind.css');
    expect(css.endsWith('@theme inline {\n  --default-transition-timing-function: var(--fx-motion-easing-standard);\n}\n')).toBe(true);
    expect(css).not.toContain('--default-transition-duration:'); // the reset clears it (`--default-transition-*`), nothing sets it
    const without = (q: Permutation) => new Map([...tokensFor(q)].filter(([n]) => n !== 'motion.easing.standard'));
    expect(file(await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, without), TAILWIND), 'tailwind.css')).not.toContain('--default-transition-timing-function');
    const primitive = (q: Permutation) =>
      new Map([...tokensFor(q)].map(([n, t]): [string, ResolvedToken] => [n, n === 'motion.easing.standard' ? { ...t, tier: 'primitive' } : t]));
    expect(file(await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, primitive), TAILWIND), 'tailwind.css')).not.toContain('--default-transition-timing-function');
  });

  it('declares one @theme inline variable per token whose tailwindName is not null', async () => {
    const set = twoBrandSet();
    const css = file(await webTokenOutput.generate(set, TAILWIND), 'tailwind.css');
    const start = css.indexOf('@theme inline {');
    const inline = css.slice(start, css.indexOf('}', start)); // the Style Dictionary block, without the transition default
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
    expect((await webTokenOutput.generate(twoBrandSet(), viaPlatform)).map((f) => f.path)).not.toContain('tokens-dist/css/tailwind.css');
    const noPlatform = config({ outputOptions: { web: { tailwind: true } } });
    expect(noPlatform.platforms.web).toBeUndefined();
    expect((await webTokenOutput.generate(twoBrandSet(), noPlatform)).map((f) => f.path)).toContain('tokens-dist/css/tailwind.css');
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
      `@theme {\n${RESET_LINES.join('\n')}\n}\n@theme inline {\n\n}\n`,
    );
    expect(JSON.parse(file(files, 'themes.json')).tailwind).toEqual({});
  });

  it('still writes tailwind.css, reset block included, when no UI token maps to Tailwind', async () => {
    const unmapped = (q: Permutation) =>
      new Map([...tokensFor(q)].filter(([n, t]) => t.tier === 'primitive' || n === 'size.target.web' || n === 'motion.duration.base'));
    const files = await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, unmapped), TAILWIND);
    expect(file(files, 'tailwind.css')).toBe(
      `@theme {\n${RESET_LINES.join('\n')}\n}\n@theme inline {\n\n}\n`,
    );
    expect(file(files, 'tokens.css')).toBe(':root {\n  --fx-motion-duration-base: 200ms;\n  --fx-size-target-web: 24px;\n}\n');
    expect(JSON.parse(file(files, 'themes.json')).tailwind).toEqual({});
  });

  it("classifies every variable of Tailwind's theme.css, so a Tailwind bump with a new namespace fails here", () => {
    // The installed tailwindcss (a pinned devDependency) is the version the reset was derived from.
    const req = createRequire(import.meta.url);
    expect((req('tailwindcss/package.json') as { version: string }).version).toBe('4.3.3');
    const vars: string[] = [];
    postcss.parse(readFileSync(req.resolve('tailwindcss/theme.css'), 'utf8')).walkAtRules('theme', (rule) => {
      rule.each((node) => {
        if (node.type === 'decl' && node.prop.startsWith('--')) vars.push(node.prop);
      });
    });
    expect(vars.length).toBeGreaterThan(300);
    const names = TAILWIND_NAMESPACES.map((n) => n.namespace);
    // Each variable's namespace: the longest one it is, or starts with followed by "-" (--font-weight-thin is
    // --font-weight's, --text-xs--line-height is --text's).
    const owner = (v: string) => names.filter((n) => v === n || v.startsWith(`${n}-`)).sort((a, b) => b.length - a.length)[0];
    expect(vars.filter((v) => owner(v) === undefined)).toEqual([]);
    expect(names.filter((n) => !vars.some((v) => owner(v) === n))).toEqual([]);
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

  it('names the token whose value is malformed', async () => {
    const withBad = (q: Permutation) => {
      const map = tokensFor(q);
      map.set('size.bad', { name: 'size.bad', type: 'dimension', tier: 'semantic', value: { value: 1, unit: 'em' } });
      return map;
    };
    const set = makeSet(['a'], ['light'], A_LIGHT, withBad);
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(EscapeError);
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(/size\.bad/);
  });

  it('gives an alias of a composite byte-identical CSS to its target', async () => {
    const withAliases = (q: Permutation) => {
      const map = tokensFor(q);
      const alias = (name: string, type: ResolvedToken['type'], target: string): ResolvedToken => ({ name, type, tier: 'semantic', value: map.get(target)!.value, aliasOf: target });
      map.set('typography.button', alias('typography.button', 'typography', 'typography.label'));
      map.set('shadow.card', alias('shadow.card', 'shadow', 'shadow.raised'));
      return map;
    };
    const decls = blocks(file(await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, withAliases), config()), 'tokens.css'))[0]!.decls;
    expect(decls.get('--fx-typography-button')).toBe('700 13px/1.5 "JetBrains Mono", monospace');
    expect(decls.get('--fx-typography-button')).toBe(decls.get('--fx-typography-label'));
    expect(decls.get('--fx-shadow-card')).toBe('0 2px 4px 0 rgb(0 0 0 / 0.2)');
    expect(decls.get('--fx-shadow-card')).toBe(decls.get('--fx-shadow-raised'));
  });

  // Test inputs: one primitive of every DTCG type (both strokeStyle forms), plus UI tokens for the three CSS forms
  // that have no single CSS property value: a gradient's stop list, a dash array, and a dash-array border.
  const black = { colorSpace: 'srgb', components: [0, 0, 0] };
  const white = { colorSpace: 'srgb', components: [1, 1, 1] };
  const dashes = { dashArray: [{ value: 2, unit: 'px' }, { value: 4, unit: 'px' }], lineCap: 'round' };
  const EVERY_TYPE: [string, ResolvedToken['type'], unknown][] = [
    ['color', 'color', black],
    ['dimension', 'dimension', { value: 8, unit: 'px' }],
    ['font-family', 'fontFamily', ['Inter', 'sans-serif']],
    ['font-weight', 'fontWeight', 'bold'],
    ['duration', 'duration', { value: 150, unit: 'ms' }],
    ['cubic-bezier', 'cubicBezier', [0, 0, 1, 1]],
    ['number', 'number', 2],
    ['stroke-name', 'strokeStyle', 'dotted'],
    ['stroke-dashes', 'strokeStyle', dashes],
    ['border', 'border', { color: black, width: { value: 1, unit: 'px' }, style: dashes }],
    ['transition', 'transition', { duration: { value: 200, unit: 'ms' }, delay: { value: 0, unit: 'ms' }, timingFunction: [0.16, 1, 0.3, 1] }],
    ['shadow', 'shadow', [{ color: black, offsetX: { value: 0, unit: 'px' }, offsetY: { value: 1, unit: 'px' }, blur: { value: 2, unit: 'px' }, spread: { value: 0, unit: 'px' }, inset: true }]],
    ['gradient', 'gradient', [{ color: black, position: 0 }, { color: white, position: 1 }]],
    ['typography', 'typography', { fontFamily: 'Inter', fontSize: { value: 1, unit: 'rem' }, fontWeight: 400, letterSpacing: { value: 0, unit: 'px' }, lineHeight: 1.4 }],
  ];
  const withEveryType = (q: Permutation) => {
    const map = tokensFor(q);
    for (const [leaf, type, value] of EVERY_TYPE) map.set(`base.${leaf}`, { name: `base.${leaf}`, type, tier: 'primitive', value });
    map.set('gradient.brand', { name: 'gradient.brand', type: 'gradient', tier: 'semantic', value: [{ color: black, position: 0 }, { color: white, position: 1 }] });
    map.set('stroke.dash', { name: 'stroke.dash', type: 'strokeStyle', tier: 'semantic', value: dashes, aliasOf: 'base.stroke-dashes' });
    map.set('border.dashed', { name: 'border.dashed', type: 'border', tier: 'semantic', value: { color: black, width: { value: 1, unit: 'px' }, style: dashes } });
    return map;
  };

  it('writes a primitive of every DTCG type without throwing, and keeps primitives out of the output', async () => {
    const set = makeSet(['a', 'b'], ['light', 'dark'], A_LIGHT, withEveryType);
    const files = await webTokenOutput.generate(set, TAILWIND);
    for (const f of files) expect(text(f)).not.toContain('base-');
    const ui = [...set.permutations[0]!.tokens.values()].filter((t) => t.tier !== 'primitive');
    for (const block of blocks(file(files, 'tokens.css'))) {
      expect([...block.decls.keys()].sort()).toEqual(ui.map((t) => platformNames(t.name, t.type, 'fx').web).sort());
    }
  });

  it('writes a gradient stop list, a dash array, and a dash-array border as dashed', async () => {
    const decls = blocks(file(await webTokenOutput.generate(makeSet(['a'], ['light'], A_LIGHT, withEveryType), config()), 'tokens.css'))[0]!.decls;
    expect(decls.get('--fx-gradient-brand')).toBe('#000000 0%, #ffffff 100%');
    expect(decls.get('--fx-stroke-dash')).toBe('2px 4px');
    expect(decls.get('--fx-border-dashed')).toBe('1px dashed #000000');
  });

  // Without the two-condition appearance, a page that meets both conditions at once falls back per brand: the default
  // brand to one single-condition block, another brand to the other (block order differs by brand).
  it('refuses dark and high-contrast without dark-high-contrast, naming it and saying it can alias either side', async () => {
    const set = makeSet(['a', 'b'], ['light', 'dark', 'high-contrast'], A_LIGHT);
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(
      'the token resolver defines "dark" and "high-contrast" but not "dark-high-contrast": a browser can ask for both at once, ' +
        'so define "dark-high-contrast" too (its tokens can alias either side)',
    );
  });

  it('refuses light and dark-high-contrast without high-contrast under a dark default', async () => {
    const set = makeSet(['a'], ['light', 'dark', 'dark-high-contrast'], p('a', 'dark'));
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(
      'the token resolver defines "light" and "dark-high-contrast" but not "high-contrast": a browser can ask for both at once, ' +
        'so define "high-contrast" too (its tokens can alias either side)',
    );
  });

  it('generates any set that defines all four appearances, or only one of the two single-condition ones', async () => {
    await expect(webTokenOutput.generate(fourAppearanceSet(), config())).resolves.toHaveLength(2);
    const four = makeSet(['a', 'b'], ['light', 'dark', 'high-contrast', 'dark-high-contrast'], p('b', 'dark'));
    await expect(webTokenOutput.generate(four, config())).resolves.toHaveLength(2);
    await expect(webTokenOutput.generate(makeSet(['a'], ['light', 'high-contrast', 'dark-high-contrast'], A_LIGHT), config())).resolves.toHaveLength(2);
    await expect(webTokenOutput.generate(makeSet(['a'], ['dark', 'high-contrast'], p('a', 'dark')), config())).resolves.toHaveLength(2);
  });

  it('refuses a set whose default permutation is missing', async () => {
    const set = twoBrandSet();
    set.permutations = set.permutations.filter((q) => !(q.input.brand === 'a' && q.input.appearance === 'light'));
    await expect(webTokenOutput.generate(set, config())).rejects.toThrow(/default permutation/);
  });
});
