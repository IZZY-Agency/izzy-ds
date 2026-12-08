import { realpathSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { indexRegistry, loadRegistry, type RegistryToken } from '../../../src/core/registry.js';
import { checkUse, type ValueScope } from '../../../src/adapters/web/source/value-check.js';

const fixtureRoot = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-css'));

// Test inputs: values judged against the web-css fixture's registry (prefix fx).
let index: Map<string, RegistryToken>;
let prefix: string;
beforeAll(async () => {
  const registry = await loadRegistry(fixtureRoot);
  index = indexRegistry(registry);
  prefix = registry.prefix;
});
const scope = (variables: Record<string, string[]> = {}): ValueScope => ({
  index,
  prefix,
  locals: new Map(),
  feeds: new Map(),
  variables: new Map(Object.entries(variables)),
});

describe('self-referencing preprocessor definitions', () => {
  it('are not raw: map-merge, map.merge, !default and list.append over the variable itself', () => {
    const ink = 'var(--fx-color-text-default)';
    const gap = 'var(--fx-space-inline-md)';
    expect(checkUse('color', 'map-get($theme-colors, "primary")', scope({ '$theme-colors': [`("primary": ${ink})`, `map-merge(("secondary": ${ink}), $theme-colors)`] }))).toEqual([]);
    expect(checkUse('color', 'map.get($c, b)', scope({ $c: [`(a: ${ink})`, `map.merge($c, (b: ${ink}))`] }))).toEqual([]);
    expect(checkUse('padding', '$g', scope({ $g: [gap, '$g !default'] }))).toEqual([]);
    expect(checkUse('margin', 'list.nth($l, 1)', scope({ $l: [`(${gap})`, `list.append($l, ${gap})`] }))).toEqual([]);
  });

  it('still fail when the rest of the definition is raw', () => {
    const out = checkUse('padding', 'map.get($g, x)', scope({ $g: ['(y: var(--fx-space-inline-md))', 'map.merge($g, (x: 13px))'] }));
    expect(out.map((v) => v.kind)).toEqual(['raw-variable']);
  });
});

describe('preprocessor math', () => {
  // Three cases: SCSS math.div, SCSS percentage() over math.div, and Less's percentage() and round().
  it('leaves unitless operands of math.*, percentage() and Less math functions alone', () => {
    expect(checkUse('padding', 'math.div(var(--fx-space-inline-md), 2)', scope())).toEqual([]);
    expect(checkUse('width', 'percentage(math.div(1, 3))', scope())).toEqual([]);
    expect(checkUse('width', 'percentage(0.5)', scope())).toEqual([]);
    expect(checkUse('padding', 'round(var(--fx-space-inline-md) * 2)', scope())).toEqual([]);
  });

  it('judges a variable used as a math operand in that math context', () => {
    expect(checkUse('width', 'percentage(math.div(1, $grid-columns))', scope({ '$grid-columns': ['12 !default'] }))).toEqual([]);
    expect(checkUse('padding', 'calc(var(--fx-space-inline-md) * $factor)', scope({ $factor: ['2'] }))).toEqual([]);
    expect(checkUse('width', 'percentage(math.div(1, $n))', scope({ $n: ['13px'] })).map((v) => v.kind)).toEqual(['raw-variable']);
  });

  it('still flags a raw length inside them', () => {
    expect(checkUse('padding', 'math.div(13px, 2)', scope()).map((v) => [v.kind, v.text])).toEqual([['raw-value', '13px']]);
  });
});
