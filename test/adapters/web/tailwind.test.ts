import { describe, expect, it } from 'vitest';
import { parseArbitrary, themeCandidates } from '../../../src/adapters/web/source/tailwind.js';

// Test inputs: Tailwind class names.
describe('parseArbitrary', () => {
  it.each([
    ['hover:p-[13px]', { utility: 'p', property: 'padding', value: '13px' }],
    ['bg-[#777]', { utility: 'bg', property: 'background-color', value: '#777' }],
    ['text-[13px]', { utility: 'text', property: 'font-size', value: '13px' }],
    ['text-[#777]', { utility: 'text', property: 'color', value: '#777' }],
    ['bg-(--izzy-color-surface-page)', { utility: 'bg', property: 'background-color', value: 'var(--izzy-color-surface-page)' }],
    ['[padding:13px]', { utility: 'padding', property: 'padding', value: '13px' }],
    ['md:[padding:13px_7px]', { utility: 'padding', property: 'padding', value: '13px 7px' }],
    ['grid-cols-[1fr_2fr]', { utility: 'grid-cols', property: null, value: '1fr 2fr' }],
    ['!-m-[3px]', { utility: 'm', property: 'margin', value: '3px' }],
    ['bg-[#777]/50', { utility: 'bg', property: 'background-color', value: '#777' }],
    ['border-[3px]', { utility: 'border', property: 'border-width', value: '3px' }],
    ['border-[#777]', { utility: 'border', property: 'border-color', value: '#777' }],
    ['font-[600]', { utility: 'font', property: 'font-weight', value: '600' }],
    ['font-[Georgia]', { utility: 'font', property: 'font-family', value: 'Georgia' }],
    ['min-w-[320px]', { utility: 'min-w', property: 'min-width', value: '320px' }],
    ['gap-x-[3px]', { utility: 'gap-x', property: 'column-gap', value: '3px' }],
    ['rounded-t-[3px]', { utility: 'rounded-t', property: 'border-radius', value: '3px' }],
    ['duration-[200ms]', { utility: 'duration', property: 'transition-duration', value: '200ms' }],
    ['ease-[cubic-bezier(0.1,0.2,0.3,0.4)]', { utility: 'ease', property: 'transition-timing-function', value: 'cubic-bezier(0.1,0.2,0.3,0.4)' }],
    ['text-[length:var(--x)]', { utility: 'text', property: 'font-size', value: 'var(--x)' }],
    // an arbitrary property declaring a custom property is a definition, judged as one (PR #13 row 7)
    ['[--gap:13px]', { utility: '--gap', property: '--gap', value: '13px' }],
    ['[--myGap_2:13px]', { utility: '--myGap_2', property: '--myGap_2', value: '13px' }],
  ])('%s', (cls, expected) => {
    expect(parseArbitrary(cls)).toEqual(expected);
  });

  it.each(['p-4', 'flex', 'hover:underline', 'bg-surface-raised', ''])('is null for %s', (cls) => {
    expect(parseArbitrary(cls)).toBeNull();
  });
});

describe('themeCandidates', () => {
  it('maps a utility to the theme variables it could read', () => {
    expect(themeCandidates('md:bg-surface-raised')).toEqual(['--color-surface-raised']);
    expect(themeCandidates('p-inline-md')).toEqual(['--spacing-inline-md']);
    expect(themeCandidates('text-body')).toEqual(['--color-body', '--text-body']);
    expect(themeCandidates('rounded-md')).toEqual(['--radius-md']);
    expect(themeCandidates('font-display')).toEqual(['--font-display', '--font-weight-display']);
  });

  it('gives nothing for arbitrary values, bare utilities and unknown ones', () => {
    expect(themeCandidates('p-[13px]')).toEqual([]);
    expect(themeCandidates('flex')).toEqual([]);
    expect(themeCandidates('grid-cols-3')).toEqual([]);
  });
});
