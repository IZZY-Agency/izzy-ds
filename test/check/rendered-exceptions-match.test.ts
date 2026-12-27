// Matching a rendered exception's configuration selector against a finding's configuration (issue #160, review
// finding 2): the selector's five fields are compared with the five named RenderConfig fields, never through a joined
// string. Every spec, exception and finding here is a test input.
import { describe, expect, it } from 'vitest';
import type { RenderedException, Spec } from '../../src/core/seams.js';
import type { Finding, RenderConfig } from '../../src/core/types.js';
import { covers } from '../../src/check/rendered-exceptions.js';

const spec = { name: 'Button', file: 'specs/components/Button.md' } as Spec; // test input: covers reads name only

const exception = (configurations: RenderedException['configurations']): RenderedException => ({
  platform: 'web', rule: 'web/axe/color-contrast', states: ['disabled'], configurations, elements: 'all',
  reason: 'test input: why', evidence: ['https://example.com/test-input'],
});

const finding = (config: RenderConfig): Finding => ({
  rule: 'web/axe/color-contrast', scope: 'web', stage: 'rendered', message: 'test input',
  render: { component: 'Button', state: 'disabled', config, element: 'button' },
});

const base: RenderConfig = { brand: 'default', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };

describe('rendered exception configuration selector', () => {
  it('a comma in the actual last field never matches a literal selector field', () => {
    expect(covers(spec, exception(['*,*,*,*,en']), finding({ ...base, locale: 'en,GB' }))).toBe(false);
  });

  it('a comma in the actual first field never shifts the later fields', () => {
    // joined, 'd,light,ltr,ltr,default,en' would read brand d, appearance light, direction ltr: every field shifts one place
    const shifted = finding({ ...base, brand: 'd,light', appearance: 'ltr' });
    expect(covers(spec, exception(['d,light,ltr,*,*']), shifted)).toBe(false);
    expect(covers(spec, exception(['d,light,ltr,default,en']), finding({ ...base, brand: 'd' }))).toBe(true);
  });

  it('a wildcard covers a field whose value holds a comma', () => {
    expect(covers(spec, exception(['*,light,ltr,default,en']), finding({ ...base, brand: 'a,b' }))).toBe(true);
    expect(covers(spec, exception(['default,light,ltr,default,*']), finding({ ...base, locale: 'en,GB' }))).toBe(true);
  });

  it('literal fields compare case-sensitively', () => {
    expect(covers(spec, exception(['default,Light,ltr,default,en']), finding(base))).toBe(false);
    expect(covers(spec, exception(['default,light,ltr,default,en']), finding(base))).toBe(true);
  });

  it('all covers every configuration', () => {
    expect(covers(spec, exception('all'), finding({ ...base, locale: 'en,GB' }))).toBe(true);
  });
});

// issue #270: `elements: all` for a rule at the usual widths does not widen to what axe finds only at 320 px, nor the reverse
describe('an exception for web/axe/<rule> and a finding of web/axe-320/<rule>', () => {
  it('are two rules: neither covers the other', () => {
    const narrow: Finding = { ...finding(base), rule: 'web/axe-320/color-contrast' };
    const forNarrow: RenderedException = { ...exception('all'), rule: 'web/axe-320/color-contrast' };
    expect(covers(spec, exception('all'), narrow)).toBe(false);
    expect(covers(spec, forNarrow, finding(base))).toBe(false);
    expect(covers(spec, forNarrow, narrow)).toBe(true);
  });
});

// review finding 17: every field of a finding the core checks before it suppresses
describe('what a rendered exception covers', () => {
  const f = finding(base);
  it.each([
    ['another component', { ...f, render: { ...f.render!, component: 'Card' } }],
    ['another platform', { ...f, scope: 'ios' as const }],
    ['another rule', { ...f, rule: 'web/axe/link-name' }],
    ['an unlisted state', { ...f, render: { ...f.render!, state: 'hover' } }],
    ['the spec stage', { ...f, stage: 'spec' as const }],
    ['no render', { ...f, render: undefined }],
  ])('not a finding of %s', (_what, other) => {
    expect(covers(spec, exception('all'), f)).toBe(true);
    expect(covers(spec, exception('all'), other as Finding)).toBe(false);
  });

  it('a listed element never covers a finding without one (a screenshot)', () => {
    const e = { ...exception('all'), elements: ['button'] };
    expect(covers(spec, e, f)).toBe(true);
    expect(covers(spec, e, { ...f, render: { ...f.render!, element: undefined } } as Finding)).toBe(false);
  });
});
