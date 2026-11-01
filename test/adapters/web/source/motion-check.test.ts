// Every property, value and selector below is a test input written for these tests (unslop plan Task 3).
import { describe, expect, it } from 'vitest';
import { checkMotion, hoverContext, LAYOUT_PROPERTIES, type MotionContext } from '../../../../src/adapters/web/source/motion-check.js';

const PLAIN: MotionContext = { hover: false, keyframes: false };
const HOVER: MotionContext = { hover: true, keyframes: false };
const KEYFRAMES: MotionContext = { hover: false, keyframes: true };

const explicit = (property: string, value: string) =>
  `"${property}: ${value}" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)`;
const implicit = (property: string, value: string) =>
  `"${property}: ${value}" names no property, so it transitions all of them; name the properties instead`;
const layout = (property: string) => `animating "${property}" re-runs layout on every frame; animate transform or opacity instead`;
const hoverScale = (property: string, value: string) =>
  `scaling up on hover ("${property}: ${value}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`;

describe('checkMotion: transitions', () => {
  it('fails an explicit all, in the longhand and in the shorthand', () => {
    expect(checkMotion('transition-property', 'opacity, all', PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition-property', 'opacity, all') },
    ]);
    expect(checkMotion('transition', 'all 200ms ease', PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition', 'all 200ms ease') },
    ]);
  });

  it('fails a shorthand that names no property: that is all', () => {
    expect(checkMotion('transition', '200ms ease', PLAIN)).toEqual([
      { rule: 'web/transition-all', message: implicit('transition', '200ms ease') },
    ]);
    expect(checkMotion('transition', 'opacity 200ms, 300ms', PLAIN)).toEqual([
      { rule: 'web/transition-all', message: implicit('transition', 'opacity 200ms, 300ms') },
    ]);
  });

  it('passes none, named properties, a var() and allow-discrete', () => {
    expect(checkMotion('transition', 'none', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'opacity 200ms, transform 200ms', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'var(--motion-fade)', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'opacity 200ms allow-discrete', PLAIN)).toEqual([]);
  });

  it('fails a transitioned layout property; grid-template-rows is not one', () => {
    expect(checkMotion('transition-property', 'width', PLAIN)).toEqual([{ rule: 'web/animated-layout-property', message: layout('width') }]);
    expect(checkMotion('transition', 'margin-inline-start 200ms', PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('margin-inline-start') },
    ]);
    expect(checkMotion('transition', 'grid-template-rows 200ms', PLAIN)).toEqual([]);
  });

  it('reads none of the timing words as the property: times, easings, steps(), cubic-bezier(), linear(), behaviours', () => {
    expect(checkMotion('transition', 'opacity 200ms steps(4, end) 50ms', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'cubic-bezier(0.2, 0, 0, 1) 200ms opacity', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'linear(0, 1) 1s normal', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']);
    for (const easing of ['ease', 'linear', 'ease-in', 'ease-out', 'ease-in-out', 'step-start', 'step-end']) {
      expect(checkMotion('transition', `200ms ${easing}`, PLAIN).map((v) => v.rule), easing).toEqual(['web/transition-all']);
    }
  });

  it('decides nothing for a var() where the property name stands, or for a whole-value CSS-wide keyword', () => {
    expect(checkMotion('transition', '200ms var(--ease)', PLAIN)).toEqual([]);
    expect(checkMotion('transition-property', 'var(--props)', PLAIN)).toEqual([]);
    for (const keyword of ['initial', 'inherit', 'unset', 'revert', 'revert-layer']) {
      expect(checkMotion('transition', keyword, PLAIN), keyword).toEqual([]);
      expect(checkMotion('transition-property', keyword, PLAIN), keyword).toEqual([]);
    }
  });

  it('reads escaped identifiers as the browser does', () => {
    expect(checkMotion('transition', 'w\\69 dth 200ms', PLAIN).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
    expect(checkMotion('transition-property', '\\61 ll', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']);
  });
});

describe('checkMotion: keyframes', () => {
  it('fails a layout property inside @keyframes only', () => {
    expect(checkMotion('left', '10px', KEYFRAMES)).toEqual([{ rule: 'web/animated-layout-property', message: layout('left') }]);
    expect(checkMotion('left', '10px', PLAIN)).toEqual([]);
    expect(checkMotion('transform', 'translateX(4px)', KEYFRAMES)).toEqual([]);
  });
});

describe('checkMotion: hover scale-up', () => {
  it('fails a scale-up under hover, whatever writes it', () => {
    for (const [property, value] of [
      ['transform', 'translateY(-1px) scale(1.05)'],
      ['scale', '1.02'],
      ['scale', '105%'],
      ['--tw-scale-x', '105%'],
      ['transform', 'scale3d(1, 1.1, 1)'],
    ] as const) {
      expect(checkMotion(property, value, HOVER), `${property}: ${value}`).toEqual([{ rule: 'web/hover-scale', message: hoverScale(property, value) }]);
    }
  });

  it('passes a scale-down, a var(), a translate, and any scale outside hover', () => {
    expect(checkMotion('transform', 'scale(0.98)', HOVER)).toEqual([]);
    expect(checkMotion('scale', 'var(--press)', HOVER)).toEqual([]);
    expect(checkMotion('transform', 'translateY(-1px)', HOVER)).toEqual([]);
    expect(checkMotion('scale', '1.05', PLAIN)).toEqual([]);
  });
});

describe('hoverContext', () => {
  it('is true when a selector in the chain holds :hover', () => {
    expect(hoverContext(['.a:hover'])).toBe(true);
    expect(hoverContext(['.card', '&:hover'])).toBe(true);
    expect(hoverContext(['@media (hover: hover)', '.a:hover .icon'])).toBe(true);
    expect(hoverContext(['&:is(:where(.group):hover *)'])).toBe(true);
  });

  it('is false for a :hover inside :not(), and for :active', () => {
    expect(hoverContext(['.a:not(:hover)'])).toBe(false);
    expect(hoverContext(['.a:active'])).toBe(false);
  });

  it('reads no :hover in an escaped class name, a string, or a media query', () => {
    expect(hoverContext(['.x\\:hover'])).toBe(false);
    expect(hoverContext(['[data-state=":hover"]'])).toBe(false);
    expect(hoverContext(['@media (any-hover:hover)', '.a'])).toBe(false);
    expect(hoverContext([])).toBe(false);
  });
});

describe('LAYOUT_PROPERTIES', () => {
  it('holds exactly the sizes, insets, margins and paddings', () => {
    const sides = ['top', 'right', 'bottom', 'left', 'block', 'inline', 'block-start', 'block-end', 'inline-start', 'inline-end'];
    expect([...LAYOUT_PROPERTIES].sort()).toEqual([
      'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
      'inline-size', 'block-size', 'min-inline-size', 'max-inline-size', 'min-block-size', 'max-block-size',
      'top', 'right', 'bottom', 'left',
      'inset', 'inset-block', 'inset-inline', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end',
      'margin', ...sides.map((s) => `margin-${s}`),
      'padding', ...sides.map((s) => `padding-${s}`),
    ].sort());
  });
});
