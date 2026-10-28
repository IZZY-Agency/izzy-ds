// Every value in this suite is a test input, not a real brand.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { appearanceAttributes } from '../../../src/adapters/web/tokens/appearance.js';
import { cssValue } from '../../../src/adapters/web/tokens/values.js';
import { EscapeError } from '../../../src/core/escape.js';
import { APPEARANCES } from '../../../src/tokens/resolver.js';

const srgb = (components: (number | 'none')[], alpha?: number) => ({ colorSpace: 'srgb', components, ...(alpha === undefined ? {} : { alpha }) });
const px = (value: number) => ({ value, unit: 'px' });

describe('cssValue: color', () => {
  it('writes an opaque sRGB colour as hex', () => {
    expect(cssValue('color', srgb([0.9608, 0.7725, 0.2588]))).toBe('#f5c542');
    expect(cssValue('color', srgb([0.9608, 0.7725, 0.2588], 1))).toBe('#f5c542');
  });
  it('writes a translucent sRGB colour as rgb() with integer channels', () => {
    expect(cssValue('color', srgb([0.9608, 0.7725, 0.2588], 0.2))).toBe('rgb(245 197 66 / 0.2)');
  });
  it('rounds alpha to 4 decimals and trims trailing zeros (the 8-bit grid Plan 1 hands over)', () => {
    expect(cssValue('color', srgb([0, 0, 0], 51 / 255))).toBe('rgb(0 0 0 / 0.2)');
    expect(cssValue('color', srgb([0, 0, 0], 128 / 255))).toBe('rgb(0 0 0 / 0.502)');
    expect(cssValue('color', srgb([128 / 255, 1, 0], 0.5))).toBe('rgb(128 255 0 / 0.5)');
  });
  it('writes oklch as oklch(L C H / a), with no alpha part at alpha 1', () => {
    expect(cssValue('color', { colorSpace: 'oklch', components: [0.7, 0.15, 30], alpha: 0.5 })).toBe('oklch(0.7 0.15 30 / 0.5)');
    expect(cssValue('color', { colorSpace: 'oklch', components: [0.7, 0.15, 30] })).toBe('oklch(0.7 0.15 30)');
    expect(cssValue('color', { colorSpace: 'oklch', components: [0.7, 0, 'none'] })).toBe('oklch(0.7 0 none)');
  });
  it('writes the other DTCG colour spaces with their CSS Color 4 function', () => {
    expect(cssValue('color', { colorSpace: 'display-p3', components: [1, 0.5, 0], alpha: 0.25 })).toBe('color(display-p3 1 0.5 0 / 0.25)');
    expect(cssValue('color', { colorSpace: 'hsl', components: [210, 50, 40] })).toBe('hsl(210 50% 40%)');
    expect(cssValue('color', { colorSpace: 'lab', components: [50, -20, 30] })).toBe('lab(50 -20 30)');
  });
  it('refuses a colour it cannot write', () => {
    expect(() => cssValue('color', '#ffffff')).toThrow(EscapeError);
    expect(() => cssValue('color', { colorSpace: 'cmyk', components: [0, 0, 0] })).toThrow(EscapeError);
    expect(() => cssValue('color', { colorSpace: 'srgb', components: [0, 0] })).toThrow(EscapeError);
    expect(() => cssValue('color', srgb([0, Number.NaN, 0]))).toThrow(EscapeError);
    expect(() => cssValue('color', srgb([0, 0, 0], 2))).toThrow(EscapeError);
  });
});

describe('cssValue: scalar types', () => {
  it('writes a dimension with its unit, and 0 bare', () => {
    expect(cssValue('dimension', px(16))).toBe('16px');
    expect(cssValue('dimension', { value: 1.5, unit: 'rem' })).toBe('1.5rem');
    expect(cssValue('dimension', px(0))).toBe('0');
    expect(cssValue('dimension', px(-0))).toBe('0');
    expect(cssValue('dimension', px(-2))).toBe('-2px');
  });
  it('refuses a dimension that is not px or rem', () => {
    expect(() => cssValue('dimension', { value: 1, unit: 'em' })).toThrow(EscapeError);
    expect(() => cssValue('dimension', '16px')).toThrow(EscapeError);
    expect(() => cssValue('dimension', { value: Number.POSITIVE_INFINITY, unit: 'px' })).toThrow(EscapeError);
  });
  it('writes a font family list: generic families bare, every other name a CSS string', () => {
    expect(cssValue('fontFamily', ['Space Grotesk', 'system-ui', 'sans-serif'])).toBe('"Space Grotesk", system-ui, sans-serif');
    expect(cssValue('fontFamily', 'Inter')).toBe('"Inter"');
    expect(cssValue('fontFamily', ['a"b', 'monospace'])).toBe('"a\\"b", monospace');
    expect(cssValue('fontFamily', ['x</style>'])).toBe('"x\\3c /style>"');
  });
  it('refuses a font family it cannot write', () => {
    expect(() => cssValue('fontFamily', [])).toThrow(EscapeError);
    expect(() => cssValue('fontFamily', [''])).toThrow(EscapeError);
    expect(() => cssValue('fontFamily', ['a\u0000b'])).toThrow(EscapeError);
    expect(() => cssValue('fontFamily', [1])).toThrow(EscapeError);
  });
  it('writes a font weight as a number, DTCG names included', () => {
    expect(cssValue('fontWeight', 700)).toBe('700');
    expect(cssValue('fontWeight', 'semi-bold')).toBe('600');
    expect(() => cssValue('fontWeight', 'Bold')).toThrow(EscapeError);
    expect(() => cssValue('fontWeight', 0)).toThrow(EscapeError);
  });
  it('writes a duration with its unit, 0 included', () => {
    expect(cssValue('duration', { value: 200, unit: 'ms' })).toBe('200ms');
    expect(cssValue('duration', { value: 0, unit: 'ms' })).toBe('0ms');
    expect(() => cssValue('duration', { value: 1, unit: 'min' })).toThrow(EscapeError);
  });
  it('writes a cubic Bézier and a number', () => {
    expect(cssValue('cubicBezier', [0.16, 1, 0.3, 1])).toBe('cubic-bezier(0.16, 1, 0.3, 1)');
    expect(() => cssValue('cubicBezier', [0.16, 1, 0.3])).toThrow(EscapeError);
    expect(cssValue('number', 1.5)).toBe('1.5');
    expect(() => cssValue('number', '1.5')).toThrow(EscapeError);
  });
  it('writes a stroke style name as is', () => {
    expect(cssValue('strokeStyle', 'dashed')).toBe('dashed');
    expect(() => cssValue('strokeStyle', 'wavy')).toThrow(EscapeError);
  });
  it('writes a dash-array stroke style as its lengths, space-joined, for SVG stroke-dasharray', () => {
    expect(cssValue('strokeStyle', { dashArray: [px(2), px(4)], lineCap: 'round' })).toBe('2px 4px');
    expect(cssValue('strokeStyle', { dashArray: [px(0), { value: 0.5, unit: 'rem' }], lineCap: 'butt' })).toBe('0 0.5rem');
    expect(() => cssValue('strokeStyle', { dashArray: [], lineCap: 'butt' })).toThrow(EscapeError);
  });
});

describe('cssValue: composites', () => {
  const typography = { fontFamily: ['JetBrains Mono', 'monospace'], fontSize: px(13), fontWeight: 700, letterSpacing: px(0.78), lineHeight: 1.5 };

  it('writes typography as the CSS font shorthand', () => {
    expect(cssValue('typography', typography)).toBe('700 13px/1.5 "JetBrains Mono", monospace');
  });
  it('never carries letterSpacing: the font shorthand has no place for it', () => {
    const { letterSpacing: _dropped, ...without } = typography;
    expect(cssValue('typography', without)).toBe(cssValue('typography', typography));
    expect(cssValue('typography', { ...typography, letterSpacing: px(4) })).toBe(cssValue('typography', typography));
  });
  it('refuses typography without a font size', () => {
    const { fontSize: _dropped, ...without } = typography;
    expect(() => cssValue('typography', without)).toThrow(EscapeError);
  });
  it('writes a shadow layer, inset first, and joins layers with commas', () => {
    const layer = { color: srgb([0, 0, 0], 0.2), offsetX: px(0), offsetY: px(2), blur: px(4), spread: px(0) };
    expect(cssValue('shadow', layer)).toBe('0 2px 4px 0 rgb(0 0 0 / 0.2)');
    expect(cssValue('shadow', [layer, { ...layer, inset: true, color: srgb([1, 1, 1]) }])).toBe('0 2px 4px 0 rgb(0 0 0 / 0.2), inset 0 2px 4px 0 #ffffff');
    expect(() => cssValue('shadow', [])).toThrow(EscapeError);
  });
  it('writes a border as width, style and colour', () => {
    expect(cssValue('border', { color: srgb([0, 0, 0]), width: px(1), style: 'solid' })).toBe('1px solid #000000');
  });
  it('writes a dash-array style inside a border as dashed, the nearest CSS border-style', () => {
    expect(cssValue('border', { color: srgb([0, 0, 0]), width: px(1), style: { dashArray: [px(2)], lineCap: 'butt' } })).toBe('1px dashed #000000');
  });
  it('writes a transition as duration, timing function and delay', () => {
    expect(cssValue('transition', { duration: { value: 200, unit: 'ms' }, delay: { value: 0, unit: 'ms' }, timingFunction: [0.16, 1, 0.3, 1] })).toBe(
      '200ms cubic-bezier(0.16, 1, 0.3, 1) 0ms',
    );
  });
  it('writes a gradient as its stop list, so the project supplies the gradient function and direction', () => {
    const stops = [{ color: srgb([0, 0, 0]), position: 0 }, { color: srgb([1, 1, 1]), position: 1 }];
    expect(cssValue('gradient', stops)).toBe('#000000 0%, #ffffff 100%');
    expect(cssValue('gradient', [{ color: srgb([0, 0, 0], 0.2), position: 0.07 }, { color: srgb([1, 1, 1]), position: 0.5 }])).toBe(
      'rgb(0 0 0 / 0.2) 7%, #ffffff 50%',
    );
  });
  it('clamps a gradient stop position to [0, 1], as DTCG Format §9.7 says', () => {
    expect(cssValue('gradient', [{ color: srgb([0, 0, 0]), position: -0.25 }, { color: srgb([1, 1, 1]), position: 1.5 }])).toBe('#000000 0%, #ffffff 100%');
    expect(() => cssValue('gradient', [])).toThrow(EscapeError);
  });
  it('refuses a type it does not know', () => {
    expect(() => cssValue('wobble' as never, 1)).toThrow(EscapeError);
  });
});

describe('appearanceAttributes', () => {
  it('sets data-theme always and data-contrast only for high contrast', () => {
    expect(appearanceAttributes('dark-high-contrast')).toEqual({ 'data-theme': 'dark', 'data-contrast': 'more' });
    expect(appearanceAttributes('high-contrast')).toEqual({ 'data-theme': 'light', 'data-contrast': 'more' });
    expect(appearanceAttributes('dark')).toEqual({ 'data-theme': 'dark' });
    expect(appearanceAttributes('light')).toEqual({ 'data-theme': 'light' });
  });
  it('knows exactly the appearances of the izzy-ds resolver profile', () => {
    for (const a of APPEARANCES) expect(() => appearanceAttributes(a)).not.toThrow();
    for (const a of ['sepia', 'constructor', '__proto__', '']) expect(() => appearanceAttributes(a)).toThrow(/not an appearance/);
  });
  it('is browser-safe: appearance.ts imports nothing', () => {
    const source = readFileSync(new URL('../../../src/adapters/web/tokens/appearance.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/^\s*(import|export)\b[^;]*\bfrom\s/m);
    expect(source).not.toMatch(/\bimport\s*\(/);
    expect(source).not.toMatch(/\brequire\s*\(/);
  });
  it('is the package export izzy-ds/web/appearance, built to dist/web/appearance.js', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown> };
    expect(pkg.exports['./web/appearance']).toBe('./dist/web/appearance.js');
    const tsdown = readFileSync(new URL('../../../tsdown.config.ts', import.meta.url), 'utf8');
    expect(tsdown).toContain("'src/adapters/web/tokens/appearance.ts'");
  });
});
