import { describe, expect, it } from 'vitest';
import { indexRegistry, type Registry, type RegistryToken } from '../../../src/core/registry.js';
import { checkCustomProperty, checkUse, rawKind, type ValueScope } from '../../../src/adapters/web/source/value-check.js';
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
const scope = (locals: [string, string][] = [], feeds: string[] = []): ValueScope => ({
  index: indexRegistry(registry),
  locals: new Map(locals),
  feeds: new Set(feeds),
});
const kinds = (v: { kind: string; text?: string }[]) => v.map((x) => [x.kind, x.text]);

describe('checkUse', () => {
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
  });
  it('exposes regex strings and allowed literals', () => {
    for (const s of STRICT_VALUE_PROPERTIES) expect(s).toMatch(/^\/.*\/$/);
    expect(ALLOWED.size.units).toContain('ch');
    expect(ALLOWED.color.keywords).toContain('currentcolor');
    expect(ALLOWED.motion.keywords).toContain('0s');
    for (const g of Object.values(ALLOWED)) expect(g.keywords).toContain('revert-layer');
  });
});
