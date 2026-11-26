// Hardening row 1: CSS names match ASCII case-insensitively, never by Unicode case folding. `toLowerCase()` folds U+212A
// KELVIN SIGN to `k`, so a name forged with it would read as the real one where a browser would drop the declaration.
// Chromium (probed in this PR's red/chromium-kelvin-probe.json): `blocK-size: 13px` computes 0px (dropped),
// `background-color: blacK` is transparent (dropped), `oKlch(...)` is no function, and `@Keyframes` is no
// rule; `BLOCK-SIZE`, `BLACK` and `CALC()` in capitals work. Every input below is a test input.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { indexRegistry, type Registry } from '../../../src/core/registry.js';
import { groupOf, groupsOf } from '../../../src/adapters/web/source/constrained.js';
import { leadingFunction, selectedClasses } from '../../../src/adapters/web/source/css-ident.js';
import { checkUse, type ValueScope } from '../../../src/adapters/web/source/value-check.js';

const KELVIN = 'K';
// test input: an empty registry with prefix `izzy`
const registry: Registry = { version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } };
const scope: ValueScope = { index: indexRegistry(registry), prefix: 'izzy', locals: new Map(), feeds: new Map() };
const kinds = (property: string, value: string) => checkUse(property, value, scope).map((v) => v.kind);

describe('CSS names fold ASCII only', () => {
  it('a property with a Kelvin sign is no constrained property', () => {
    expect(groupOf(`bloc${KELVIN}-size`)).toBeNull();
    expect(groupsOf(`bloc${KELVIN}-size`)).toEqual([]);
    expect(groupOf('BLOCK-SIZE')).toBe('size');
    expect(groupOf(' Block-Size ')).toBe('size');
  });
  it('a keyword with a Kelvin sign is no named colour; capitals still are', () => {
    expect(kinds('background-color', 'black')).toEqual(['raw-value']);
    expect(kinds('background-color', 'BLACK')).toEqual(['raw-value']);
    expect(kinds('background-color', `blac${KELVIN}`)).toEqual(kinds('background-color', 'blacz'));
    expect(kinds('background-color', `blac${KELVIN}`)).not.toEqual(['raw-value']);
  });
  it('a function with a Kelvin sign is no colour function; capitals still are', () => {
    expect(kinds('background-color', 'oklch(0.5 0.1 20)')).toEqual(['raw-value']);
    expect(kinds('background-color', 'OKLCH(0.5 0.1 20)')).toEqual(['raw-value']);
    expect(kinds('background-color', `o${KELVIN}lch(0.5 0.1 20)`)).toEqual(kinds('background-color', 'ozlch(0.5 0.1 20)'));
    expect(kinds('background-color', `o${KELVIN}lch(0.5 0.1 20)`)).not.toEqual(['raw-value']);
  });
  it('the leading function and the pseudo-class names fold ASCII only', () => {
    expect(leadingFunction('OKLCH(1 2 3)')).toBe('oklch');
    expect(leadingFunction(`o${KELVIN}lch(1 2 3)`)).toBe(`o${KELVIN}lch`);
    // `:IS()` and `:IS(.a)` select the class; a Kelvin sign in `:nth-child ... of` is no `of` (no k in `of`: the name's own letters)
    expect(selectedClasses(':IS(.a)')).toEqual(['a']);
    expect(selectedClasses(':nth-child(2 OF .a)')).toEqual(['a']);
  });
});

// Every CSS name in these files is compared through asciiLower; toLowerCase() stays only where the text is no CSS name,
// and a line that keeps it says so (a comment on the line above or the line itself).
describe('no toLowerCase() on a CSS name', () => {
  const FILES = ['value-check', 'constrained', 'tailwind-judge', 'css-ident', 'preprocessor', 'stylelint-run', 'tailwind-compile', 'tailwind-entry', 'tailwind'];
  it.each(FILES)('%s.ts', (file) => {
    const lines = readFileSync(new URL(`../../../src/adapters/web/source/${file}.ts`, import.meta.url), 'utf8').split('\n');
    const bad = lines.flatMap((line, i) => (line.includes('toLowerCase(') && !/no CSS name/.test(`${lines[i - 1] ?? ''}${line}`) ? [`${i + 1}: ${line.trim()}`] : []));
    expect(bad).toEqual([]);
  });
});
