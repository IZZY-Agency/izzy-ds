import { describe, expect, it } from 'vitest';
import { indexRegistry, type Registry, type RegistryToken } from '../../../src/core/registry.js';
import { checkCustomProperty, checkPreprocessorVariable, checkUse, rawKind, type ValueScope } from '../../../src/adapters/web/source/value-check.js';
import { ALLOWED, groupOf, STRICT_VALUE_PROPERTIES } from '../../../src/adapters/web/source/constrained.js';

// Test inputs: a minimal registry with prefix `izzy` and the alias `--bg`.
const tok = (name: string, type: RegistryToken['type'], aliases: string[] = []): RegistryToken => ({
  name,
  type,
  tier: 'semantic',
  names: { web: `--izzy-${name.replace(/\./g, '-')}`, ios: name, android: name },
  aliases,
});
const registry: Registry = {
  version: 1,
  prefix: 'izzy',
  tokens: [
    tok('color.text.default', 'color'),
    tok('color.surface.page', 'color', ['--bg']),
    tok('space.inline.md', 'dimension'),
    tok('motion.duration.color', 'duration'),
    tok('motion.easing.standard', 'cubicBezier'),
    tok('border.width.default', 'dimension'),
    tok('color.border.control', 'color'),
  ],
  generated: { web: [], ios: [], android: [] },
};
// `feeds`: names that feed a constrained property whose group isn't known (FeedKey 'unknown')
const scope = (locals: [string, string | readonly string[]][] = [], feeds: string[] = []): ValueScope => ({
  index: indexRegistry(registry),
  prefix: registry.prefix,
  locals: new Map(locals),
  feeds: new Map(feeds.map((f) => [f, new Set(['unknown'] as const)])),
});
const kinds = (v: { kind: string; text?: string }[]) => v.map((x) => [x.kind, x.text]);

describe('checkUse', () => {
  // W1 Next.js run (L1): the message printed `<prefix>` literally.
  it("names the registry's prefix in a raw-value message", () => {
    expect(checkUse('padding', '13px', scope()).map((v) => v.message)).toEqual([
      'Raw value "13px" in "padding"; use a design token: var(--izzy-<token>) from the registry.',
    ]);
  });

  it.each([
    ['color', 'var(--izzy-color-text-default)'],
    ['background-color', 'var(--bg)'],
    ['margin-inline', 'calc(var(--izzy-space-inline-md) * -1)'],
    ['inline-size', '100%'],
    ['max-inline-size', '60ch'],
    ['border-radius', '50%'],
    ['transition', 'color var(--izzy-motion-duration-color) var(--izzy-motion-easing-standard)'],
    ['border', 'var(--izzy-border-width-default) solid var(--izzy-color-border-control)'],
    ['color', 'currentColor'],
    ['margin', '0 auto'],
    ['box-shadow', 'none'],
    ['font', 'inherit'],
    ['width', 'min(100%, 60ch)'],
    ['animation', 'spin 0s infinite'],
    ['transition', 'none'],
  ])('accepts %s: %s', (p, v) => {
    expect(checkUse(p, v, scope())).toEqual([]);
  });

  it('flags raw values with their text', () => {
    expect(kinds(checkUse('color', '#777', scope()))).toEqual([['raw-value', '#777']]);
    expect(kinds(checkUse('padding', 'calc(var(--izzy-space-inline-md) + 13px)', scope()))).toEqual([['raw-value', '13px']]);
    expect(kinds(checkUse('inline-size', '320px', scope()))).toEqual([['raw-value', '320px']]);
    expect(kinds(checkUse('transition', 'color .2s', scope()))).toEqual([['raw-value', '.2s']]);
    expect(checkUse('font-family', "'Inter'", scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('color', 'rgb(0 0 0 / .5)', scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('color', 'red', scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('transition-timing-function', 'ease-in', scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('box-shadow', '0 1px 2px var(--izzy-color-text-default)', scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('border-top-color', '#fff', scope()).map((v) => v.kind)).toEqual(['raw-value']);
    expect(checkUse('-webkit-margin-start', '4px', scope())).toEqual([]); // not a constrained property name
    expect(checkUse('margin-block-start', '4px', scope()).map((v) => v.kind)).toEqual(['raw-value']);
  });

  it('flags a raw fallback of a known token', () => {
    expect(kinds(checkUse('color', 'var(--izzy-color-text-default, #777)', scope()))).toEqual([['raw-fallback', '#777']]);
  });

  it('flags a var that is not a registry token', () => {
    const v = checkUse('color', 'var(--izzy-palette-amber-82)', scope());
    expect(v.map((x) => x.kind)).toEqual(['unknown-var']);
  });

  it('resolves file-local custom properties through to the registry', () => {
    expect(checkUse('padding', 'var(--gap)', scope([['--gap', 'var(--izzy-space-inline-md)']]))).toEqual([]);
    expect(checkUse('padding', 'var(--gap)', scope([['--gap', '13px']])).map((x) => x.kind)).toEqual(['unknown-var']);
    // a cycle terminates and is unknown
    expect(checkUse('padding', 'var(--a)', scope([['--a', 'var(--b)'], ['--b', 'var(--a)']])).map((x) => x.kind)).toEqual(['unknown-var']);
  });

  it('checks border and outline widths (Fix round 1)', () => {
    const raw = (p: string, v: string) => kinds(checkUse(p, v, scope()));
    expect(raw('border', '1px solid var(--izzy-color-border-control)')).toEqual([['raw-value', '1px']]);
    expect(raw('border-top', '2px dashed currentColor')).toEqual([['raw-value', '2px']]);
    expect(raw('border-inline-start', '1px solid transparent')).toEqual([['raw-value', '1px']]);
    expect(raw('border-block', '1px solid var(--izzy-color-border-control)')).toEqual([['raw-value', '1px']]);
    expect(raw('outline', '2px solid red')).toEqual([['raw-value', '2px'], ['raw-value', 'red']]);
    expect(raw('border-width', '1px')).toEqual([['raw-value', '1px']]);
    expect(raw('border-left-width', '3px')).toEqual([['raw-value', '3px']]);
    expect(raw('border-block-end-width', '3px')).toEqual([['raw-value', '3px']]);
    expect(raw('outline-width', '2px')).toEqual([['raw-value', '2px']]);
    expect(raw('border-width', 'calc(var(--izzy-border-width-default) + 1px)')).toEqual([['raw-value', '1px']]);
    for (const [p, v] of [
      ['border', '0'],
      ['border', 'none'],
      ['border', 'thin solid var(--izzy-color-border-control)'],
      ['border', 'medium dotted var(--izzy-color-border-control)'],
      ['border-width', 'thick'],
      ['border-width', '0 var(--izzy-border-width-default)'],
      ['border-top-width', 'var(--izzy-border-width-default)'],
      ['outline', 'var(--izzy-border-width-default) solid currentColor'],
      ['outline', 'none'],
      ['outline-width', 'medium'],
      ['border', 'var(--izzy-border-width-default) double var(--izzy-color-border-control)'],
      ['border', 'hidden'],
      ['border', 'inset'],
      ['outline', 'var(--izzy-border-width-default) outset transparent'],
    ] as const) {
      expect(checkUse(p, v, scope()), `${p}: ${v}`).toEqual([]);
    }
  });

  it('points a raw font value at a typography token', () => {
    const v = checkUse('font', 'italic 700 13px/1.5 Inter', scope());
    expect(v.length).toBeGreaterThan(0);
    for (const x of v) expect(x.message).toContain('use a typography token');
    expect(checkUse('font-size', '13px', scope())[0]!.message).not.toContain('typography token');
  });

  it('accepts a var() when any declaration of the local is accepted', () => {
    const s = scope([['--gap', ['13px', 'var(--izzy-space-inline-md)'] as never]]);
    expect(checkUse('padding', 'var(--gap)', s)).toEqual([]);
    const bad = scope([['--gap', ['13px', '9px'] as never]]);
    expect(checkUse('padding', 'var(--gap)', bad).map((x) => x.kind)).toEqual(['unknown-var']);
  });

  it('ignores properties outside the groups', () => {
    expect(checkUse('z-index', '10', scope())).toEqual([]);
    expect(checkUse('--x', '13px', scope())).toEqual([]);
  });
});

describe('checkCustomProperty', () => {
  it('flags a registry token redeclared in app CSS', () => {
    expect(kinds(checkCustomProperty('--izzy-color-text-default', '#fff', scope())).map((k) => k[0])).toEqual(['token-redeclared']);
    expect(checkCustomProperty('--bg', 'var(--izzy-color-surface-page)', scope()).map((v) => v.kind)).toEqual(['token-redeclared']);
  });
  it('flags a raw colour even when unused', () => {
    expect(checkCustomProperty('--brand', '#f00', scope()).map((v) => v.kind)).toEqual(['raw-custom-property']);
  });
  it('flags a raw non-colour only when it feeds a constrained property', () => {
    expect(checkCustomProperty('--gap', '13px', scope([], ['--gap'])).map((v) => v.kind)).toEqual(['raw-custom-property']);
    expect(checkCustomProperty('--max', '1200px', scope())).toEqual([]);
    expect(checkCustomProperty('--columns', '3', scope([], ['--columns']))).toEqual([]);
    expect(checkCustomProperty('--columns', '3', scope())).toEqual([]);
    expect(checkCustomProperty('--gap', 'var(--izzy-space-inline-md)', scope([], ['--gap']))).toEqual([]);
  });
});

describe('rawKind', () => {
  it.each([
    ['#777', 'color'],
    ['rgb(0 0 0)', 'color'],
    ['rebeccapurple', 'color'],
    ['13px', 'length'],
    ['0.5rem', 'length'],
    ['200ms', 'duration'],
    ['.2s', 'duration'],
    ["'Inter', sans-serif", 'font'],
    ['cubic-bezier(0.16, 1, 0.3, 1)', 'easing'],
    ['ease-in-out', 'easing'],
    ['0 1px 2px #000', 'shadow'],
    ['3', null],
    ['block', null],
    ['var(--x)', null],
  ])('%s -> %s', (v, k) => {
    expect(rawKind(v)).toBe(k);
  });
});

describe('constrained groups', () => {
  it('groups properties, lower-cased and without vendor prefix', () => {
    expect(groupOf('COLOR')).toBe('color');
    expect(groupOf('-webkit-box-shadow')).toBe('shadow');
    expect(groupOf('border-top-color')).toBe('color');
    expect(groupOf('border-start-start-radius')).toBe('radius');
    expect(groupOf('padding-inline-end')).toBe('space');
    expect(groupOf('min-block-size')).toBe('size');
    expect(groupOf('transition-delay')).toBe('motion');
    expect(groupOf('letter-spacing')).toBe('typography');
    expect(groupOf('z-index')).toBeNull();
    expect(groupOf('--izzy-x')).toBeNull();
    expect(groupOf('border-style')).toBeNull();
    expect(groupOf('border-width')).toBe('border-width');
    expect(groupOf('border-top-width')).toBe('border-width');
    expect(groupOf('outline-width')).toBe('border-width');
    expect(groupOf('border')).toBe('color'); // shorthand: also border-width, see checkUse
  });
  it('exposes regex strings and allowed literals', () => {
    for (const s of STRICT_VALUE_PROPERTIES) expect(s).toMatch(/^\/.*\/$/);
    expect(ALLOWED['border-width'].keywords).toEqual(expect.arrayContaining(['0', 'thin', 'medium', 'thick']));
    expect(ALLOWED.color.keywords).toEqual(expect.arrayContaining(['solid', 'dashed', 'hidden', 'inset']));
    expect(ALLOWED.size.units).toContain('ch');
    expect(ALLOWED.color.keywords).toContain('currentcolor');
    expect(ALLOWED.motion.keywords).toContain('0s');
    for (const g of Object.values(ALLOWED)) expect(g.keywords).toContain('revert-layer');
  });
});

describe('env() and attr() fallbacks (PR #13 row 13)', () => {
  it('judges the fallback arguments, recursively, and never the platform reference', () => {
    expect(kinds(checkUse('padding', 'env(nonexistent, 13px)', scope()))).toEqual([['raw-fallback', '13px']]);
    expect(kinds(checkUse('padding', 'env(safe-area-inset-top, env(safe-area-inset-left, 13px))', scope()))).toEqual([['raw-fallback', '13px']]);
    expect(kinds(checkUse('color', 'attr(data-tone type(<color>), #777)', scope()))).toEqual([['raw-fallback', '#777']]);
    expect(kinds(checkUse('padding', 'env(safe-area-inset-top, var(--izzy-palette-gap))', scope()))).toEqual([['unknown-var', 'var(--izzy-palette-gap)']]);
  });

  it('passes a platform reference alone, or with a token fallback', () => {
    expect(checkUse('padding', 'env(safe-area-inset-top)', scope())).toEqual([]);
    expect(checkUse('padding', 'env(safe-area-inset-top, var(--izzy-space-inline-md))', scope())).toEqual([]);
    expect(checkUse('padding', 'max(env(safe-area-inset-top, 0), var(--izzy-space-inline-md))', scope())).toEqual([]);
    expect(checkUse('color', 'attr(data-tone type(<color>), var(--izzy-color-text-default))', scope())).toEqual([]);
    expect(checkUse('color', 'attr(data-tone type(<color>))', scope())).toEqual([]);
  });
});

describe('definitions judged against the groups they feed (PR #13 row 14)', () => {
  const fed = (entries: [string, string[]][]): ValueScope => ({
    ...scope(),
    feeds: new Map(entries.map(([name, keys]) => [name, new Set(keys)])) as never,
  });

  it('flags a unitless number fed into font-weight, and passes a token', () => {
    const s = fed([['--weight', ['typography']]]);
    expect(kinds(checkCustomProperty('--weight', '950', s))).toEqual([['raw-custom-property', '950']]);
    expect(checkCustomProperty('--weight', 'var(--izzy-font-weight-body)', s)).toEqual([]);
  });

  it('judges each group the property feeds: 50% passes for a size and fails for a space', () => {
    expect(checkCustomProperty('--w', '50%', fed([['--w', ['size']]]))).toEqual([]);
    expect(kinds(checkCustomProperty('--w', '50%', fed([['--w', ['size', 'space']]])))).toEqual([['raw-custom-property', '50%']]);
  });

  it('passes a number that only ever stands as a math operand', () => {
    expect(checkCustomProperty('--n', '2', fed([['--n', ['space:math']]]))).toEqual([]);
    expect(kinds(checkCustomProperty('--n', '2', fed([['--n', ['space:math', 'space']]])))).toEqual([['raw-custom-property', '2']]);
  });

  it('judges a preprocessor variable definition the same way', () => {
    const s = fed([['$weight', ['typography']]]);
    expect(kinds(checkPreprocessorVariable('$weight', '950', s))).toEqual([['raw-preprocessor-variable', '950']]);
    expect(checkPreprocessorVariable('$weight', 'var(--izzy-font-weight-body)', s)).toEqual([]);
  });
});

// An escape decodes a name but never changes its token: `\23 f00` is an identifier named `#f00`, not a hash; a colour
// hash starts with a literal `#`, whatever its own escapes spell (PR #13 Codex).
describe('escaped identifiers stay identifiers', () => {
  it('reads `\\23 f00` as an identifier, so it is no colour', () => {
    expect(rawKind('\\23 f00')).toBeNull();
    expect(checkCustomProperty('--marker', '\\23 f00', scope([], ['--marker']))).toEqual([]);
    expect(checkUse('list-style-type', 'var(--marker)', scope([['--marker', '\\23 f00']]))).toEqual([]);
  });

  it('still reads `#\\66 00` as a colour hash', () => {
    expect(rawKind('#\\66 00')).toBe('color');
    expect(checkCustomProperty('--brand', '#\\66 00', scope()).map((v) => v.kind)).toEqual(['raw-custom-property']);
    expect(checkUse('color', '#\\66 00', scope()).map((v) => v.kind)).toEqual(['raw-value']);
  });
});
