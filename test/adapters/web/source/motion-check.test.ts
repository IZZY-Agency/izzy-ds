// Every property, value and selector below is a test input written for these tests (unslop plan Task 3).
import { describe, expect, it } from 'vitest';
import postcss from 'postcss';
import { createRequire } from 'node:module';
import { leastOf, logCost } from '../../../helpers/cpu.js';
import { applyMixed, checkMotion, checkMotionBlock, guardOfChain, guardOfVariants, hoverContext, LAYOUT_PROPERTIES, OPEN_GUARD, preprocessorMixed, splitImportant, stylesheetMotion, validSelector, variantKind, type MotionContext } from '../../../../src/adapters/web/source/motion-check.js';

const PLAIN: MotionContext = { hover: false, keyframes: false };
// a declaration block, for checkMotionBlock: [property, value, important?]
const block = (...decls: [string, string, boolean?][]) => decls.map(([property, value, important]) => ({ property, value, ...(important ? { important } : {}) }));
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
    // PR #16 round 5, row 10: the longhand's duration is written in the same block
    expect(checkMotionBlock(block(['transition-property', 'opacity, all'], ['transition-duration', '1s']), PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition-property', 'opacity, all'), at: 1, quoted: 0 },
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
    // PR #16 round 5, row 10: a longhand alone leaves its duration to another place
    expect(checkMotion('transition-property', 'width', PLAIN)).toEqual([]);
    expect(checkMotionBlock(block(['transition-property', 'width'], ['transition-duration', '200ms']), PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('width'), at: 1, quoted: 0 },
    ]);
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
      expect(checkMotion('transition', keyword, PLAIN), keyword).toEqual([]); // all for 0s, or unknown
    }
    for (const keyword of ['inherit', 'revert-layer']) expect(checkMotion('transition-property', keyword, PLAIN), keyword).toEqual([]);
    // PR #16 round 2, row 7: initial, unset and revert are the initial `all`; PR #16 round 5, row 10: with a duration
    // written beside it
    for (const keyword of ['initial', 'unset', 'revert']) {
      expect(checkMotion('transition-property', keyword, PLAIN), keyword).toEqual([]);
      expect(checkMotionBlock(block(['transition-property', keyword], ['transition-duration', '1s']), PLAIN), keyword).toEqual([
        { rule: 'web/transition-all', message: explicit('transition-property', keyword), at: 1, quoted: 0 },
      ]);
    }
  });

  it('reads escaped identifiers as the browser does', () => {
    expect(checkMotion('transition', 'w\\69 dth 200ms', PLAIN).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
    expect(checkMotion('transition', '\\61 ll 1s', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']);
  });
});

describe('checkMotion: review fixes (unslop plan Task 3 review)', () => {
  it('item 1: a function other than an easing or math function makes its single transition decide nothing', () => {
    for (const value of ['map.get($t, fade)', "unquote('opacity 200ms')", 'e("opacity 200ms")', 'map-get((f: opacity 1s), f)', 'env(--t)', 'attr(data-t type(<time>))', 'theme(--duration) ease']) {
      expect(checkMotion('transition', value, PLAIN), value).toEqual([]);
    }
    expect(checkMotion('transition', 'opacity 200ms, map.get($t, fade)', PLAIN)).toEqual([]);
    expect(checkMotion('transition', 'map.get($t, fade), width 1s', PLAIN).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
    // easing and math functions are never the name, so a transition with only those still names no property; PR #16
    // round 5, row 11: a literal math duration is one the source can't tell, so the transition decides nothing, and one
    // holding a var() is a run-time duration (the convention)
    for (const value of ['calc(200ms * 2) ease', 'min(1s, 2s) steps(2)', 'clamp(1s, 2s, 3s) cubic-bezier(0, 0, 1, 1)']) {
      expect(checkMotion('transition', value, PLAIN), value).toEqual([]);
    }
    expect(checkMotion('transition', 'calc(var(--d) * 2) ease', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']);
  });

  it('item 2: a zero or omitted duration animates nothing, so it never fails', () => {
    for (const value of ['0s', '0ms', 'all', 'ease', 'all 0s', 'width 0s', 'width', 'all 0s 200ms', 'width 0ms ease 1s', 'allow-discrete']) {
      expect(checkMotion('transition', value, PLAIN), value).toEqual([]);
    }
    expect(checkMotion('transition', 'all 200ms 0s', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']);
    expect(checkMotion('transition', 'width 0s, height 1s', PLAIN)).toEqual([{ rule: 'web/animated-layout-property', message: layout('height') }]);
    expect(checkMotion('transition', 'ALL 1S', PLAIN).map((v) => v.rule)).toEqual(['web/transition-all']); // units compared lower-cased
    // PR #16 round 5, row 10: the longhand names properties only; with no duration in the block, its transition is
    // another place's
    expect(checkMotion('transition-property', 'all', PLAIN)).toEqual([]);
  });

  it('item 3: a trailing !important is not part of the value', () => {
    expect(checkMotion('transition', '200ms ease !important', PLAIN)).toEqual([{ rule: 'web/transition-all', message: implicit('transition', '200ms ease') }]);
    expect(checkMotion('transition', 'width 1s ! IMPORTANT', PLAIN).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
  });

  it('item 4: a token holding a template hole is unknown: a name or a non-zero duration', () => {
    const hole = 'izzy-ds-hole';
    expect(checkMotion('transition', `all ${hole}ms`, PLAIN, hole)).toEqual([{ rule: 'web/transition-all', message: explicit('transition', 'all …ms') }]);
    expect(checkMotion('transition', `width ${hole}ms`, PLAIN, hole).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
    expect(checkMotion('transition', `${hole}ms`, PLAIN, hole)).toEqual([]);
    expect(checkMotion('transition', `opacity ${hole}ms`, PLAIN, hole)).toEqual([]);
    expect(checkMotion('transition', `all ${hole}`, PLAIN, hole).map((v) => v.rule)).toEqual(['web/transition-all']);
  });

  it('item 6: a mirrored scale-up fails; a calc() factor decides nothing', () => {
    expect(checkMotion('transform', 'scale(-1.05)', HOVER)).toEqual([{ rule: 'web/hover-scale', message: hoverScale('transform', 'scale(-1.05)') }]);
    expect(checkMotion('scale', '-1.2 1', HOVER).map((v) => v.rule)).toEqual(['web/hover-scale']);
    expect(checkMotion('transform', 'scale(-1)', HOVER)).toEqual([]);
    expect(checkMotion('transform', 'scaleX(-1)', HOVER)).toEqual([]);
    expect(checkMotion('transform', 'scale(calc(1 + 0.05))', HOVER)).toEqual([]);
    expect(checkMotion('scale', 'calc(1.05)', HOVER)).toEqual([]);
  });

  it('item 6: hoverContext counts an even number of :not()s as hover, and reads an @scope prelude', () => {
    expect(hoverContext(['.a:not(:not(:hover))'])).toBe(true);
    expect(hoverContext(['.a:not(:not(:not(:hover)))'])).toBe(false);
    expect(hoverContext(['@scope (.card:hover)', ':scope'])).toBe(true);
    expect(hoverContext(['@scope (.card) to (.content:hover)', ':scope'])).toBe(false); // the limit excludes, as :not() does
    expect(hoverContext(['@scope (.card)', ':scope'])).toBe(false);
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

// PR #16 row 5: a block's effective transition, the shorthand merged with the longhands after it, in source order.
describe('checkMotionBlock: the effective transition of a declaration block', () => {

  it("fails a shorthand's layout property once a later transition-duration gives it a duration, on that declaration", () => {
    expect(checkMotionBlock(block(['transition', 'width'], ['transition-duration', 'var(--izzy-motion-duration-fast)']), PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('width'), at: 1, quoted: 0 },
    ]);
    expect(checkMotionBlock(block(['transition', 'all'], ['transition-duration', '200ms']), PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition', 'all'), at: 1, quoted: 0 },
    ]);
  });

  it('reads a later transition-property over the shorthand: its names replace the implicit all', () => {
    expect(checkMotionBlock(block(['transition', '200ms'], ['transition-property', 'width']), PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('width'), at: 1, quoted: 1 },
    ]);
    expect(checkMotionBlock(block(['transition', '200ms'], ['transition-property', 'opacity']), PLAIN)).toEqual([]);
  });

  it('passes a block whose effective duration is zero, and an earlier declaration a later one replaces', () => {
    expect(checkMotionBlock(block(['transition', 'all 200ms'], ['transition-duration', '0s']), PLAIN)).toEqual([]);
    expect(checkMotionBlock(block(['transition-property', 'width'], ['transition-duration', '0s']), PLAIN)).toEqual([]);
    expect(checkMotionBlock(block(['transition', 'all 200ms'], ['transition', 'opacity 200ms']), PLAIN)).toEqual([]);
    expect(checkMotionBlock(block(['transition', 'opacity 200ms', true], ['transition', 'all 200ms']), PLAIN)).toEqual([]); // !important wins
  });

  it('repeats the duration list to the length of the property list, as the browser does', () => {
    expect(checkMotionBlock(block(['transition-property', 'opacity, width'], ['transition-duration', '200ms, 0s']), PLAIN)).toEqual([]);
    expect(checkMotionBlock(block(['transition-property', 'opacity, width'], ['transition-duration', '0s, 200ms']), PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('width'), at: 1, quoted: 0 },
    ]);
  });

  // PR #16 round 2, row 11 (R5c): one duration for two properties applies to both
  it('repeats a single duration over every property of the list', () => {
    expect(checkMotionBlock(block(['transition-property', 'opacity, width'], ['transition-duration', '200ms']), PLAIN)).toEqual([
      { rule: 'web/animated-layout-property', message: layout('width'), at: 1, quoted: 0 },
    ]);
  });

  // PR #16 round 2, row 7: transition-duration and transition-property aren't inherited, and no user-agent sheet sets
  // them, so initial, unset and revert are their initial values (0s, all); inherit and revert-layer take another place's
  // value, which PR #16 round 5 (row 10) no longer assumes non-zero
  it("reads initial, unset and revert durations as 0s, and inherit as one the block can't tell", () => {
    for (const kw of ['initial', 'unset', 'revert', 'inherit', 'revert-layer']) {
      expect(checkMotionBlock(block(['transition', 'width'], ['transition-duration', kw]), PLAIN), kw).toEqual([]);
    }
  });

  it('reads transition-property: initial as all, and inherit as unknown', () => {
    expect(checkMotionBlock(block(['transition-property', 'initial'], ['transition-duration', '200ms']), PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition-property', 'initial'), at: 1, quoted: 0 },
    ]);
    expect(checkMotionBlock(block(['transition-property', 'inherit'], ['transition-duration', '200ms']), PLAIN)).toEqual([]);
  });

  it('maps a whole shorthand set to a CSS-wide keyword onto every longhand', () => {
    expect(checkMotionBlock(block(['transition', 'initial']), PLAIN)).toEqual([]); // all, for 0s
    expect(checkMotionBlock(block(['transition', 'unset'], ['transition-duration', '200ms']), PLAIN)).toEqual([
      { rule: 'web/transition-all', message: explicit('transition', 'unset'), at: 1, quoted: 0 },
    ]);
    expect(checkMotionBlock(block(['transition', 'inherit'], ['transition-duration', '200ms']), PLAIN)).toEqual([]);
  });

  it('leaves a block that sets only a duration to the rendered stage: its property comes from the cascade', () => {
    expect(checkMotionBlock(block(['transition-duration', '300ms']), PLAIN)).toEqual([]);
  });

  it('keeps the per-declaration rules on their own declarations', () => {
    expect(checkMotionBlock(block(['color', 'red'], ['scale', '1.05']), HOVER)).toEqual([
      { rule: 'web/hover-scale', message: hoverScale('scale', '1.05'), at: 1, quoted: 1 },
    ]);
  });
});

// PR #16 round 4: `@variant <name>` is hover for Tailwind's built-in hover variants, by name: a custom, package or
// compound variant is defined in a second place, which only the rendered stage sees.
describe('hoverContext: @variant', () => {
  it('reads hover, group-hover and peer-hover as hover, with a /name modifier, never as negation', () => {
    for (const v of ['hover', 'group-hover', 'peer-hover', 'group-hover/not', 'peer-hover/menu-1']) expect(hoverContext(['.card', `@variant ${v}`]), v).toBe(true);
  });

  it('reads every other variant as no hover', () => {
    for (const v of ['focus', 'pointer', 'hocus', 'group-pointer', 'has-hover', 'not-hover', 'group-not-hover', 'can-hover', 'card-hover', 'any-hover', 'Hover']) {
      expect(hoverContext(['.card', `@variant ${v}`]), v).toBe(false);
    }
    expect(hoverContext(['.card:hover'])).toBe(true);
  });
});

describe('applyMixed', () => {
  const node = (...nodes: { type: string; prop?: string; name?: string }[]) => ({ nodes });
  it('is a block with an @apply and a hand-written transition, scale or transform declaration', () => {
    for (const prop of ['transition', 'transition-duration', '-webkit-transition', 'scale', '--tw-scale-x', 'transform', 'Transform']) {
      expect(applyMixed(node({ type: 'atrule', name: 'apply' }, { type: 'decl', prop })), prop).toBe(true);
    }
    expect(applyMixed(node({ type: 'decl', prop: 'transition' }, { type: 'atrule', name: '\\61pply' }))).toBe(true);
  });

  it('is not one without an @apply, or with other declarations only', () => {
    expect(applyMixed(node({ type: 'decl', prop: 'transition' }))).toBe(false);
    expect(applyMixed(node({ type: 'atrule', name: 'apply' }, { type: 'decl', prop: 'color' }, { type: 'decl', prop: 'translate' }))).toBe(false);
    expect(applyMixed(node({ type: 'atrule', name: 'media' }, { type: 'decl', prop: 'transition' }))).toBe(false);
    expect(applyMixed(undefined)).toBe(false);
  });
});

// PR #16 row 8: tests that kill the review's surviving mutants.
describe('checkMotion: the review mutants', () => {
  it('decides nothing for another function beside a duration: map.get($t, p) 200ms', () => {
    expect(checkMotion('transition', 'map.get($t,p) 200ms', PLAIN)).toEqual([]);
  });

  it('reads a preprocessor variable beside all as a possible duration: all $d fails', () => {
    expect(checkMotion('transition', 'all $d', PLAIN)).toEqual([{ rule: 'web/transition-all', message: explicit('transition', 'all $d') }]);
  });

  it('reads a vendor-prefixed transition and transform as the standard ones', () => {
    expect(checkMotion('-webkit-transition', 'all 200ms', PLAIN)).toEqual([{ rule: 'web/transition-all', message: explicit('-webkit-transition', 'all 200ms') }]);
    expect(checkMotion('-webkit-transform', 'scale(1.05)', HOVER)).toEqual([{ rule: 'web/hover-scale', message: hoverScale('-webkit-transform', 'scale(1.05)') }]);
  });

  it('divides a percentage by 100: 95% is a scale-down', () => {
    expect(checkMotion('--tw-scale-x', '95%', HOVER)).toEqual([]);
  });
});

describe('LAYOUT_PROPERTIES', () => {
  it('holds exactly the sizes, insets, margins, paddings and the font size', () => {
    const sides = ['top', 'right', 'bottom', 'left', 'block', 'inline', 'block-start', 'block-end', 'inline-start', 'inline-end'];
    expect([...LAYOUT_PROPERTIES].sort()).toEqual([
      'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
      'inline-size', 'block-size', 'min-inline-size', 'max-inline-size', 'min-block-size', 'max-block-size',
      'top', 'right', 'bottom', 'left',
      'inset', 'inset-block', 'inset-inline', 'inset-block-start', 'inset-block-end', 'inset-inline-start', 'inset-inline-end',
      'margin', ...sides.map((s) => `margin-${s}`),
      'padding', ...sides.map((s) => `padding-${s}`),
      'font-size', 'font',
    ].sort());
  });

  // A transition is judged per longhand, so a listed property without one would never be reported.
  it('reports each of them, transitioned and in a keyframe', () => {
    for (const name of LAYOUT_PROPERTIES) {
      const violation = { rule: 'web/animated-layout-property', message: layout(name) };
      expect(checkMotion('transition', `${name} 200ms`, PLAIN), name).toEqual([violation]);
      expect(checkMotion(name, 'inherit', KEYFRAMES), name).toEqual([violation]);
    }
  });
});

// Issue #128. Test inputs throughout.
describe('font-size', () => {
  const rules = (...decls: [string, string, boolean?][]) => checkMotionBlock(block(...decls), PLAIN).map((v) => [v.rule, v.message]);
  const found = (name: string) => [['web/animated-layout-property', layout(name)]];

  it('fails a transition of font-size, in the shorthand and in the longhands', () => {
    expect(rules(['transition', 'font-size 200ms ease'])).toEqual(found('font-size'));
    expect(rules(['transition-property', 'color, font-size'], ['transition-duration', '200ms'])).toEqual(found('font-size'));
    expect(rules(['transition', 'font-size 0s'])).toEqual([]);
  });

  it('fails font-size inside @keyframes only', () => {
    expect(checkMotion('font-size', '2rem', KEYFRAMES)).toEqual([{ rule: 'web/animated-layout-property', message: layout('font-size') }]);
    expect(checkMotion('font-size', '2rem !important', KEYFRAMES)).toEqual([]);
    expect(checkMotion('font-size', '2rem', PLAIN)).toEqual([]);
  });

  it('fails its shorthand font, as margin is failed for its sides', () => {
    expect(rules(['transition', 'font 200ms'])).toEqual(found('font'));
    expect(checkMotion('font', '700 2rem/1.2 sans-serif', KEYFRAMES)).toEqual([{ rule: 'web/animated-layout-property', message: layout('font') }]);
    expect(checkMotion('font', '700 2rem/1.2 sans-serif', PLAIN)).toEqual([]);
  });

  it('is judged by its last occurrence, through font and all too', () => {
    expect(rules(['transition', 'font 1s, font-size 0s'])).toEqual([]);
    expect(rules(['transition', 'font-size 1s, font 0s'])).toEqual([]);
    expect(rules(['transition', 'font-size 1s, all 0s'])).toEqual([]);
    expect(rules(['transition', 'all 0s, font-size 1s'])).toEqual(found('font-size'));
    expect(rules(['transition', 'font-size 1s, width 0s'])).toEqual(found('font-size'));
    expect(rules(['transition', 'width 1s, font-size 0s'])).toEqual(found('width'));
    expect(rules(['transition', 'all 200ms']).map(([rule]) => rule)).toEqual(['web/transition-all']);
  });
});

// PR #16 round 5: what one block proves (Codex rows 8 and 10-14, the confirm's 4 and its preprocessor ruling). Test
// inputs throughout.
describe('round 5: one block, as written', () => {
  const rules = (...decls: [string, string, boolean?][]) => checkMotionBlock(block(...decls), PLAIN).map((v) => [v.rule, v.at]);
  const hoverRules = (...decls: [string, string, boolean?][]) => checkMotionBlock(block(...decls), HOVER).map((v) => [v.rule, v.at]);

  it('row 10: a shorthand without a duration is 0s; longhands without one leave it to another place', () => {
    expect(rules(['transition-property', 'width'])).toEqual([]);
    expect(rules(['transition', 'width'])).toEqual([]);
    expect(rules(['transition', 'all'])).toEqual([]);
    expect(rules(['transition-property', 'width'], ['transition-duration', '200ms'])).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 11: a literal math duration is unknown; one holding a var() or a preprocessor reference is run time', () => {
    expect(rules(['transition', 'all calc(0s)'])).toEqual([]);
    expect(rules(['transition', 'all min(1s, 2s)'])).toEqual([]);
    expect(rules(['transition-property', 'width'], ['transition-duration', 'calc(100ms * 2)'])).toEqual([]);
    expect(rules(['transition', 'all calc(var(--d) * 2)'])).toEqual([['web/transition-all', 0]]);
    expect(rules(['transition', 'width calc($d * 2)'])).toEqual([['web/animated-layout-property', 0]]);
    expect(rules(['transition', 'all 200ms'])).toEqual([['web/transition-all', 0]]);
  });

  it('row 12: each property is judged by its last occurrence, on its own or through all', () => {
    expect(rules(['transition', 'width 1s, width 0s'])).toEqual([]);
    expect(rules(['transition', 'width 0s, width 1s'])).toEqual([['web/animated-layout-property', 0]]);
    expect(rules(['transition', 'all 1s, width 0s'])).toEqual([['web/transition-all', 0]]);
    expect(rules(['transition', 'width 1s, all 0s'])).toEqual([]);
    expect(rules(['transition', 'all 1s, all 0s'])).toEqual([]);
    // a later item that decides nothing may be the last occurrence: unless it surely animates, it is skipped
    expect(rules(['transition', 'width 1s, var(--t)'])).toEqual([]);
    expect(rules(['transition-property', 'width, var(--p)'], ['transition-duration', '1s'])).toEqual([['web/animated-layout-property', 1]]);
  });

  it('row 13: scale and transform are merged per block, the winner judged where it is written', () => {
    expect(hoverRules(['scale', '1.1'], ['scale', '1'])).toEqual([]);
    expect(hoverRules(['transform', 'scale(1.1)'], ['transform', 'none'])).toEqual([]);
    expect(hoverRules(['scale', '1'], ['scale', '1.1'])).toEqual([['web/hover-scale', 1]]);
    expect(hoverRules(['scale', '1.1', true], ['scale', '1'])).toEqual([['web/hover-scale', 0]]);
    expect(hoverRules(['scale', '1.1'], ['transform', 'none'])).toEqual([['web/hover-scale', 0]]); // two properties
  });

  it('row 14: all resets the transition, scale and transform at its place; inherit or a var() leaves them unknown', () => {
    expect(rules(['transition', 'all 1s'], ['all', 'initial'])).toEqual([]);
    expect(rules(['all', 'initial'], ['transition', 'all 1s'])).toEqual([['web/transition-all', 1]]);
    expect(rules(['transition', 'all 1s'], ['all', 'inherit'])).toEqual([]);
    expect(rules(['transition', 'width 1s'], ['all', 'var(--reset)'])).toEqual([]);
    expect(hoverRules(['scale', '1.1'], ['all', 'unset'])).toEqual([]);
    expect(hoverRules(['scale', '1.1'], ['all', 'inherit'])).toEqual([]);
    expect(hoverRules(['all', 'revert'], ['scale', '1.1'])).toEqual([['web/hover-scale', 1]]);
  });
});

describe('round 5, row 8: a hover context needs a hover entry, and nothing that can negate it', () => {
  it('reads built-in hover variants beside condition variants, and a literal :hover beside media', () => {
    expect(hoverContext(['.a:hover'])).toBe(true);
    expect(hoverContext(['@variant md', '.a:hover'])).toBe(true);
    expect(hoverContext(['.a', '@variant dark', '@variant group-hover'])).toBe(true);
    expect(hoverContext(['@media (width >= 40rem)', '.a:hover'])).toBe(true);
  });

  it('reads :hover inside :not() anywhere in the chain, a negating or unknown variant, and interpolation as no hover', () => {
    expect(hoverContext(['.a:hover', '@variant not-hover'])).toBe(false);
    expect(hoverContext(['.a:hover', '&:not(:hover)'])).toBe(false);
    expect(hoverContext(['.a:hover:not(:hover)'])).toBe(false);
    expect(hoverContext(['.a:hover', '@variant focus'])).toBe(false);
    expect(hoverContext(['.a:hover', '@variant pointer'])).toBe(false);
    expect(hoverContext(['.a:hover', '&:#{$s}'])).toBe(false);
    expect(hoverContext(['@{sel}:hover'])).toBe(false);
  });

  it('sorts variants: hover, a built-in condition, or anything else; an arbitrary variant read literally', () => {
    for (const v of ['hover', 'group-hover', 'peer-hover/menu', '[&:hover]', '[&.x:hover]']) expect(variantKind(v), v).toBe('hover');
    // PR #16 round 6, row 12: an arbitrary selector with a combinator styles another box
    expect(variantKind('[&_.x:hover]')).toBe('other');
    for (const v of ['md', 'max-md', 'min-lg', 'min-[40rem]', 'max-[40rem]', '@sm', '@max-sm', '@min-[20rem]', 'dark', 'motion-safe', 'motion-reduce', 'ltr', 'rtl', 'print', 'portrait', 'landscape', 'contrast-more', 'contrast-less', 'forced-colors', '[&.active]', '[@supports(display:grid)]']) {
      expect(variantKind(v), v).toBe('condition');
    }
    for (const v of ['not-hover', 'group-not-hover', 'focus', 'has-hover', 'pointer', 'hocus', 'group-pointer', 'tablet']) expect(variantKind(v), v).toBe('other');
    // PR #16 round 6, row 12: a compound on `&` with :hover inside :not() is a reachable state that negates hover
    expect(variantKind('[&:not(:hover)]')).toBe('negated');
    expect(variantKind('tablet', new Set(['tablet']))).toBe('condition'); // a theme's own breakpoint
  });
});

describe("round 5: preprocessorMixed (the confirm's 1 and 11)", () => {
  const node = (...nodes: { type: string; name?: string; params?: string; selector?: string; mixin?: boolean; variable?: boolean; nodes?: unknown[] }[]) => ({ nodes });
  it('is a block holding an @include, @content, control flow, a Less mixin or detached call, or a nested motion property', () => {
    for (const name of ['include', 'content', 'if', 'else', 'each', 'for', 'while']) expect(preprocessorMixed(node({ type: 'atrule', name })), name).toBe(true);
    expect(preprocessorMixed(node({ type: 'atrule', name: 'instant', params: '()', mixin: true }))).toBe(true);
    expect(preprocessorMixed(node({ type: 'atrule', name: 'detached', params: '()' }))).toBe(true);
    expect(preprocessorMixed(node({ type: 'rule', selector: 'transition:' }))).toBe(true);
  });

  it('is not one with @extend, @media, a Less variable ruleset or a nested selector', () => {
    expect(preprocessorMixed(node({ type: 'atrule', name: 'extend', params: '.b' }))).toBe(false);
    expect(preprocessorMixed(node({ type: 'atrule', name: 'media', params: '(width >= 1px)', nodes: [] }))).toBe(false);
    expect(preprocessorMixed(node({ type: 'atrule', name: 'r', params: '', variable: true, nodes: [{}] }))).toBe(false);
    expect(preprocessorMixed(node({ type: 'rule', selector: '&:hover' }))).toBe(false);
  });
});

// PR #16 round 6 (Codex rows 3 and 4; the confirm's 11, 12, 14, 15, 17, 18 and 19). Test inputs throughout.
describe('round 6: one block, as written', () => {
  const rules = (...decls: [string, string, boolean?][]) => checkMotionBlock(block(...decls), PLAIN).map((v) => [v.rule, v.at]);

  it('row 4: a later shorthand is an occurrence of each longhand; a logical or physical counterpart skips', () => {
    expect(rules(['transition', 'margin-left 1s, margin 0s'])).toEqual([]);
    expect(rules(['transition', 'margin 1s, margin-left 0s'])).toEqual([['web/animated-layout-property', 0]]);
    expect(rules(['transition', 'margin-left 1s, margin-inline-start 0s'])).toEqual([]);
    expect(rules(['transition', 'margin-left 1s, margin-inline 0s'])).toEqual([]);
    expect(rules(['transition', 'margin-left 1s, padding 0s'])).toEqual([['web/animated-layout-property', 0]]);
    expect(rules(['transition', 'width 1s, inline-size 0s'])).toEqual([]);
    expect(rules(['transition', 'top 1s, inset 0s'])).toEqual([]);
  });

  it('row 3: an all reset is a motion declaration beside an @apply', () => {
    expect(applyMixed({ nodes: [{ type: 'atrule', name: 'apply' }, { type: 'decl', prop: 'all' }] })).toBe(true);
  });

  it('row 19: Tailwind\'s calc(<n>% * -1) is a mirrored factor: a scale-up above 1, else none', () => {
    expect(checkMotion('--tw-scale-x', 'calc(105% * -1)', HOVER).map((v) => v.rule)).toEqual(['web/hover-scale']);
    expect(checkMotion('--tw-scale-x', 'calc(95% * -1)', HOVER)).toEqual([]);
    expect(checkMotion('--tw-scale-x', 'calc(105% * -2)', HOVER)).toEqual([]); // any other math stays unknown
  });

  it('row 15: a trailing !important is read by one scan, however long the value', async () => {
    expect(splitImportant('width 1s ! IMPORTANT ')).toEqual({ value: 'width 1s', important: true });
    expect(splitImportant('width 1s !impor')).toEqual({ value: 'width 1s !impor', important: false });
    const long = `red${' '.repeat(160_000)}!${' '.repeat(160_000)}x`;
    // in this thread's CPU time, the least of five (round 15, row 7: test/helpers/cpu.ts)
    const m = await leastOf(() => splitImportant(long).important, 5);
    logCost('motion: a trailing !important after 320 KB', m);
    expect(m.value).toBe(false);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 1 ms, this Mac's median 0.5: under the 20 ms floor
    // (test/helpers/cpu.ts)
    expect(m.cpu).toBeLessThan(20);
  });
});

describe('round 6: the guard', () => {
  it("row 17: `&` inside :not() negates the parent's hover; @at-root replaces the selectors, keeping the at-rules", () => {
    expect(hoverContext(['.btn:hover', ':not(&)'])).toBe(false);
    expect(hoverContext(['.btn:hover', '&:not(&)'])).toBe(false);
    expect(hoverContext(['.a', '@at-root .b:hover'], 'scss')).toBe(true);
    expect(hoverContext(['.a:hover', '@at-root .b'], 'scss')).toBe(false);
    expect(hoverContext(['@media (width > 1px)', '.a:not(:hover)', '@at-root .b:hover'], 'scss')).toBe(true);
    expect(guardOfChain(['.a:hover', '@at-root (without: media)'], 'scss').judged).toBe(false);
  });

  it('row 18: declarations inside @starting-style are never judged', () => {
    expect(guardOfChain(['.a:hover', '@starting-style']).judged).toBe(false);
  });

  it("row 14: pure media variants, supports-* and not-<condition> are conditions; not-hover isn't", () => {
    for (const v of ['pointer-fine', 'pointer-coarse', 'pointer-none', 'any-pointer-fine', 'any-pointer-coarse', 'any-pointer-none', 'noscript', 'inverted-colors', 'supports-grid', 'supports-[display:grid]', 'not-md', 'not-dark', 'not-pointer-fine']) {
      expect(variantKind(v), v).toBe('condition');
    }
    for (const v of ['not-hover', 'not-group-hover', 'not-focus', 'not-[&:hover]', 'wide']) expect(variantKind(v), v).toBe('other');
  });

  it('row 12: an arbitrary variant is a condition only as an at-rule or a compound on `&`; child and pseudo-element variants are other', () => {
    for (const v of ['[@media(hover:hover)]', '[@supports(display:grid)]', '[@container_(width>1px)]', '[&.active]', '[&[data-x]]']) expect(variantKind(v), v).toBe('condition');
    for (const v of ['[&>li]', '[&_*]', '[.dark_&]', '[&::before]', '[&+&]', '*', '**', 'before', 'after', 'placeholder', 'file', 'marker', 'selection', 'first-letter', 'first-line', 'backdrop']) {
      expect(variantKind(v), v).toBe('other');
    }
  });

  it("row 11: a block's children must each be one that can't add to it", () => {
    const node = (...nodes: { type: string; name?: string; prop?: string; selector?: string; isNested?: boolean; variable?: boolean }[]) => ({ nodes });
    for (const name of ['media', 'supports', 'container', 'layer', 'scope', 'starting-style', 'variant', 'extend', 'at-root', 'debug', 'warn', 'error']) {
      expect(preprocessorMixed(node({ type: 'atrule', name })), name).toBe(false);
    }
    for (const name of ['import', 'include', 'custom', 'font-face']) expect(preprocessorMixed(node({ type: 'atrule', name })), name).toBe(true);
    expect(preprocessorMixed(node({ type: 'decl', prop: 'transition', isNested: true }))).toBe(true);
    expect(preprocessorMixed(node({ type: 'decl', prop: 'transition-#{$k}' }))).toBe(true);
    expect(preprocessorMixed(node({ type: 'decl', prop: 'transition-@{k}' }))).toBe(true);
    expect(preprocessorMixed(node({ type: 'decl', prop: '$speed' }), )).toBe(false);
  });
});

// PR #16 round 7 (Codex rows 2 and 5; the confirm's 4, 8, 9, 10, 12 and 13; the confirm's mutants R5, R9 and R10). Test
// inputs throughout; each skipped case names the rendered rule that reads it instead.
describe('round 7: one block, as written', () => {
  // The least of five runs of `run`, in ms of this thread's CPU time, after one warm-up run (PR #16 round 14, row 5).
  // CPU time, unlike wall time, never counts the time other test files held a shared runner's cores, and the warm-up
  // leaves out the first run's compiling; a single pass of the 22,000-entry list before round 7 took 16 s. These tests
  // logged no cost before round 15's row 14, so each bound is its 200 ms or this Mac's median times 2.6 (CI's estimate,
  // test/helpers/cpu.ts) times 2.5, rounded up to a multiple of 10, whichever is more.
  const best = (run: () => void) => {
    const cpu = () => {
      const { user, system } = process.threadCpuUsage();
      return (user + system) / 1000;
    };
    run();
    return Math.min(...[0, 1, 2, 3, 4].map(() => {
      const start = cpu();
      run();
      return cpu() - start;
    }));
  };

  it('row 2: a transition list of 22,000 entries (198 KB) is judged in one pass, in linear CPU time', () => {
    const decls: postcss.Declaration[] = [];
    postcss.parse(`.a{transition:${'width 0s,'.repeat(22_000)}width 0s}`).walkDecls((d) => void decls.push(d));
    let found: unknown[] = [];
    const cpu = best(() => (found = stylesheetMotion(decls)));
    logCost('motion: a transition list of 22,000 entries', { cpu });
    // this Mac's median 39 ms: 39 × 2.6 × 2.5 is 254, rounded up to 260
    expect(cpu).toBeLessThan(260);
    expect(found).toEqual([]);
  });

  it('row 13: a layout property is judged per physical longhand in every writing mode and direction', () => {
    const rules = (value: string) => checkMotionBlock(block(['transition', value]), PLAIN).map((v) => [v.rule, v.message]);
    // the other sides keep 1s in every writing mode
    expect(rules('padding 1s, padding-inline-start 0s')).toEqual([['web/animated-layout-property', layout('padding')]]);
    expect(rules('margin 1s, margin-block 0s')).toEqual([['web/animated-layout-property', layout('margin')]]);
    expect(rules('inset 1s, inset-inline 0s')).toEqual([['web/animated-layout-property', layout('inset')]]);
    expect(rules('margin 1s, margin-left 0s')).toEqual([['web/animated-layout-property', layout('margin')]]);
    // margin-left is margin-inline-start in horizontal-tb ltr: rendered web/animated-layout-property
    expect(rules('margin-left 1s, margin-inline-start 0s')).toEqual([]);
    expect(rules('width 1s, inline-size 0s')).toEqual([]);
    // the confirm's R10: inset-block-start is top in horizontal-tb
    expect(rules('top 1s, inset-block-start 0s')).toEqual([]);
    expect(rules('inline-size 1s, height 0s')).toEqual([]);
    expect(rules('margin-block-start 1s, margin-top 0s, margin-right 0s, margin-left 0s')).toEqual([]);
    // block-start is top, right or left, never bottom
    expect(rules('margin-block-start 1s, margin-left 0s')).toEqual([]);
    expect(rules('margin-block-start 1s, margin-bottom 0s')).toEqual([['web/animated-layout-property', layout('margin-block-start')]]);
  });

  it('row 5: a negated hover is skipped by every motion rule, never merely flagged', () => {
    expect(guardOfChain(['.a:not(:hover)']).judged).toBe(false);
    expect(guardOfChain(['.a:hover', '&:not(:hover)']).judged).toBe(false);
    expect(guardOfChain(['.a', '&:#{$s}']).judged).toBe(false);
    expect(guardOfVariants(OPEN_GUARD, ['hover', '[&:not(:hover)]']).judged).toBe(false);
    expect(guardOfVariants(OPEN_GUARD, ['[&:not(:hover)]', 'hover']).judged).toBe(false);
    expect(guardOfVariants(OPEN_GUARD, ['hover'])).toEqual({ judged: true, hovered: true, keyframes: false });
    expect(Object.keys(guardOfChain(['.a:hover']))).not.toContain('negated');
    // @at-root drops the selectors' negation with the selectors
    expect(guardOfChain(['.a:not(:hover)', '@at-root .b'], 'scss').judged).toBe(true);
  });

  it("row 11: :before, :after, :first-line and :first-letter are pseudo-elements, so a variant holding one isn't on `&`", () => {
    for (const v of ['[&:before]', '[&:after]', '[&:first-line]', '[&:first-letter]', '[&:BEFORE]', '[&.x:after]', '[&:hover:before]']) expect(variantKind(v), v).toBe('other');
    for (const v of ['[&:first-child]', '[&:focus-visible]', '[&.before]']) expect(variantKind(v), v).toBe('condition');
  });

  it('row 12: only [@media…], [@supports…] and [@container…] are conditions', () => {
    for (const v of ['[@starting-style]', '[@scope_(.a)]', '[@layer_x]', '[@mediax]']) expect(variantKind(v), v).toBe('other');
    for (const v of ['[@media(hover:hover)]', '[@supports(display:grid)]', '[@container_(width>1px)]', '[@MEDIA_print]']) expect(variantKind(v), v).toBe('condition');
  });

  it('row 15: hoverIn counts the open :not()s in one pass, and variantKind reads a not- chain without recursing', () => {
    const hovers = best(() => hoverContext([`${':not('.repeat(20_000)}${':hover'.repeat(20_000)}${')'.repeat(20_000)}`]));
    logCost('motion: hoverContext, 20,000 open :not()s around :hover', { cpu: hovers });
    // this Mac's median 17.5 ms: 17.5 × 2.6 × 2.5 is 114, under the 200 ms it keeps (the `best` comment above)
    expect(hovers).toBeLessThan(200);
    const nestings = best(() => hoverContext(['.a:hover', `${':not('.repeat(30_000)}${'&'.repeat(30_000)}${')'.repeat(30_000)}`]));
    logCost('motion: hoverContext, 30,000 open :not()s around &', { cpu: nestings });
    // this Mac's median 24.4 ms: 24.4 × 2.6 × 2.5 is 159, under the 200 ms it keeps (the `best` comment above)
    expect(nestings).toBeLessThan(200);
    // a :not() closed before the hover no longer counts
    expect(hoverContext(['.a:not(.b):hover'])).toBe(true);
    expect(hoverContext([':not(:not(.b)):hover'])).toBe(true);
    expect(variantKind('[&:not(.x):hover]')).toBe('hover');
    expect(variantKind(`${'not-'.repeat(40_000)}md`)).toBe('condition');
    expect(variantKind(`${'not-'.repeat(40_000)}hover`)).toBe('other');
    expect(variantKind(`${'not-'.repeat(40_000)}[&.a]`)).toBe('other');
  });

  it("the confirm's R5 and R9: a comment child leaves a block judged; a bare @at-root drops the enclosing selectors", () => {
    expect(preprocessorMixed({ nodes: [{ type: 'comment' }, { type: 'decl', prop: 'transition' }] })).toBe(false);
    const decls: postcss.Declaration[] = [];
    postcss.parse('.a { /* c */ transition: width 1s }\n').walkDecls((d) => void decls.push(d));
    expect(stylesheetMotion(decls).map((f) => f.violation.rule)).toEqual(['web/animated-layout-property']);
    expect(hoverContext(['.a:hover', '@at-root', '.b'], 'scss')).toBe(false);
    expect(hoverContext(['.a', '@at-root', '.b:hover'], 'scss')).toBe(true);
  });
});

// PR #16 round 8 (Codex rows 7 and 9; the confirm's mutants X1 and X2). Test inputs throughout; each skipped case names the
// rendered rule that reads it instead.
describe('round 8: one block, as written', () => {
  it('row 9: a keyframe declaration with !important is ignored, as CSS Animations ignores it', () => {
    // CSS Animations: no animation at all
    expect(checkMotionBlock(block(['width', '10px', true]), KEYFRAMES)).toEqual([]);
    expect(checkMotionBlock(block(['width', '10px !important']), KEYFRAMES)).toEqual([]);
    expect(checkMotionBlock(block(['width', '10px']), KEYFRAMES).map((v) => v.rule)).toEqual(['web/animated-layout-property']);
  });

  it('row 7: an arbitrary variant is read as a selector: strings and attribute values are never syntax', () => {
    expect(variantKind("[&[data-x=':before']]")).toBe('condition');
    expect(variantKind("[&[data-x='(']_>_span]")).toBe('other');
    expect(variantKind("[&[data-x='\\:hover']]")).toBe('condition');
    expect(variantKind('[&[data-x="a]b"]:hover]')).toBe('hover');
    // PR #16 round 9, row 5 (it was 'condition'): a string outside an attribute selector or :lang() is no selector
    expect(variantKind("[&:is('a,b')]")).toBe('other');
    // an attribute selector's operator `~=` and its case flag's space are no combinators
    expect(variantKind('[&[data-x~=y]]')).toBe('condition');
    expect(variantKind('[&[data-x=y_i]]')).toBe('condition');
    expect(variantKind('[&[data-x~=y]:hover]')).toBe('hover');
    expect(variantKind('[&_[data-x=y]]')).toBe('other');
  });

  it("the confirm's X1 and X2: vertical-rl's block sides and horizontal-tb rtl's inline sides are each a writing mode", () => {
    const rules = (value: string) => checkMotionBlock(block(['transition', value]), PLAIN).map((v) => v.rule);
    // vertical-rl: block-start is right
    expect(rules('right 1s, inset-block-start 0s')).toEqual([]);
    // horizontal-tb rtl: inline-start is right
    expect(rules('margin-right 1s, margin-inline-start 0s')).toEqual([]);
    // block-end is right in vertical-lr
    expect(rules('margin-right 1s, margin-block-end 0s')).toEqual([]);
    expect(rules('margin-right 1s, margin-bottom 0s')).toEqual(['web/animated-layout-property']);
  });
});

// PR #16 round 8 follow-up: a selector that isn't valid CSS, which a browser drops with its rule. Test inputs throughout.
describe('round 8 follow-up: a selector that is not valid CSS is never judged', () => {
  it('validSelector reads attribute selectors, strings, comments, escapes, pseudo names and brackets', () => {
    // an unquoted attribute value must be an identifier
    for (const selector of ['&[data-x=a:after]', '&[data-x=1a]', '&[data-x=-1]', '&[data-x=]', '&[=a]', '&[data-x=a ix]', '&[data-x==a]']) expect(validSelector(selector), selector).toBe(false);
    for (const selector of ["&[data-x='a:after']", '&[data-x=a]', '&[data-x]', '&[ data-x = a i ]', '&[data-x~=a]', '&[data-x|=a]', '&[*|x]', '&[|x]', '&[data-x="a]b"]', '&[data-x=--a]', '&[data-x=\\31 a]']) expect(validSelector(selector), selector).toBe(true);
    // PR #16 round 10, row 14 (it was valid): a named namespace prefix, which Chromium 143 drops undeclared
    expect(validSelector('&[ns|x|=a]')).toBe(false);
    // unbalanced brackets and parentheses, unclosed strings and comments, an escape at the end
    for (const selector of ['&[data-x', '&:is(.a', '&:hover)', '&]', ".a[data-x='a]", '.a /* c', '.a\\', '.a { b', '.m(@a; @b)']) expect(validSelector(selector), selector).toBe(false);
    // a pseudo-class or pseudo-element needs a name; a string only inside parentheses
    for (const selector of ['&:', '&::', '&: hover', "&'a'"]) expect(validSelector(selector), selector).toBe(false);
    for (const selector of ['&:nth-child(2n+1)', '.hover\\:scale-105:hover', '.a /* c */ .b']) expect(validSelector(selector), selector).toBe(true);
    // PR #16 round 10, row 14 (it was valid in any stylesheet): a suffix after `&` is SCSS and Less concatenation; in plain
    // CSS a name may not follow `&` (css-nesting-1), so the selector is dropped
    expect(validSelector('&-x:hover', false, 'preprocessor')).toBe(true);
    expect(validSelector('&-x:hover')).toBe(false);
    // PR #16 round 9, row 5 (both were valid): a string token in a selector, an unknown pseudo-element, and a combinator
    // after a pseudo-element are outside the strict subset
    for (const selector of ["&:is('a,b')", '::v-deep .a']) expect(validSelector(selector), selector).toBe(false);
  });

  it('an arbitrary variant whose selector is not valid CSS gives no state, so no motion rule judges its class', () => {
    expect(variantKind('[&[data-x=a:after]]')).toBe('other');
    expect(variantKind('[&[data-x=a:after]:hover]')).toBe('other');
    expect(variantKind("[&[data-x='a:after']:hover]")).toBe('hover');
    expect(variantKind('[&[data-x=a]:hover]')).toBe('hover');
    expect(variantKind('[&:is(.a]')).toBe('other');
    expect(guardOfVariants(OPEN_GUARD, ['[&[data-x=a:after]]', 'hover']).judged).toBe(false);
  });

  it("a block whose selector is not valid CSS gives no hover context, and neither it nor a block nested in it is judged", () => {
    expect(hoverContext(['.a[data-x=a:after]:hover'])).toBe(false);
    expect(guardOfChain(['.a[data-x=a:after]:hover']).judged).toBe(false);
    expect(guardOfChain(['.a[data-x=a:after]', '&:hover']).judged).toBe(false);
    expect(hoverContext([".a[data-x='a:after']:hover"])).toBe(true);
    expect(hoverContext(['.a[data-x=a]:hover'])).toBe(true);
    const rules = (css: string) => {
      const decls: postcss.Declaration[] = [];
      postcss.parse(css).walkDecls((d) => void decls.push(d));
      return stylesheetMotion(decls).map((f) => f.violation.rule);
    };
    expect(rules('.a[data-x=a:after]:hover { scale: 1.05 }')).toEqual([]);
    expect(rules('.a[data-x=a:after] { transition: all 1s }')).toEqual([]);
    expect(rules(".a[data-x='a:after']:hover { scale: 1.05 }")).toEqual(['web/hover-scale']);
    expect(rules(".a[data-x='a:after'] { transition: all 1s }")).toEqual(['web/transition-all']);
  });
});

// PR #16 round 9, rows 5 and 6 (Codex): a selector is valid only when it parses under a strict Selectors Level 4 subset;
// anything outside it gives no hover context, and no motion rule judges its block. Test inputs throughout.
describe('round 9: a selector is judged only when it parses under a strict Selectors 4 subset', () => {
  const rules = (css: string) => {
    const decls: postcss.Declaration[] = [];
    postcss.parse(css).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';

  it("row 5: Codex's selectors outside the subset give none", () => {
    for (const selector of ['.a..b:hover', '.a > > .b:hover', ":is('a,b'):hover"]) {
      expect(validSelector(selector), selector).toBe(false);
      expect(rules(`${selector} ${BOTH}`), selector).toEqual([]);
    }
  });

  it('row 5: lists, combinators and the functional pseudo-classes of the subset give one each', () => {
    for (const selector of ['.a:is(.b, .c):hover', '.a:not(:focus):hover', 'li:nth-child(2n+1 of .x):hover']) {
      expect(validSelector(selector), selector).toBe(true);
      expect(rules(`${selector} { scale: 1.05 }`), selector).toEqual(['web/hover-scale']);
    }
  });

  it('row 5: the subset: lists, compounds, the four combinators and pseudo names it knows', () => {
    const valid = [
      '*', 'div', '*|*', '|a', '*.a', '.a.b', '#id.a', 'a#b', '[x]', '.a, .b', '.a > .b', '.a + .b', '.a ~ .b', '.a .b',
      '.a>.b', '.a\n.b', '.a,\n.b', ':root', ':HOVER', 'a:hover', '::before', '.a::after', '.a:before', '.a:hover::before', '&',
      '&:hover', '& > .a', '.a &', '&.b', 'div&', '& &', ':focus-visible', ':placeholder-shown', ':popover-open',
    ];
    for (const selector of valid) expect(validSelector(selector), JSON.stringify(selector)).toBe(true);
    // PR #16 round 10, row 14 (each was valid): a named namespace prefix; a name after `&` in plain CSS, which SCSS and Less
    // read as a suffix
    for (const selector of ['ns|div', '&-x', '&__x--y']) expect(validSelector(selector), selector).toBe(false);
    for (const selector of ['&-x', '&__x--y']) expect(validSelector(selector, false, 'preprocessor'), selector).toBe(true);
    const invalid = [
      '', ' ', '.a,', ', .a', '.a,,.b', '.a >', '.a > ', '.a >,.b', '> .a', '.a > ~ .b', '.a || .b', '.1a', '#1a', '.-1', '.', '#',
      'a|', 'div*', 'divspan*', '.a*', "'a'", '.a"b"', '.a:unknown', '.a::unknown', ':-webkit-autofill', '::-webkit-scrollbar',
      '::v-deep .a', ':global(.a)', '.a:extend(.b)', '%placeholder', '.m()', '&1', '.a::before .b', '.a::before:hover',
      '.a::before.b', ':hover()', '.a:hover)', '.a(', '@media', '.a{',
    ];
    for (const selector of invalid) expect(validSelector(selector), JSON.stringify(selector)).toBe(false);
  });

  it('row 5: functional pseudo-classes take their documented arguments, read iteratively', () => {
    const valid = [
      ':is(.a, .b)', ':is( .a )', ':where(:hover)', ':not(.a, .b > .c)', ':has(> img)', ':has(+ .a, ~ .b, .c)', ':has(.a .b)',
      ':nth-child(odd)', ':nth-child(EVEN)', ':nth-child(3)', ':nth-child(+3)', ':nth-child(-n + 3)', ':nth-child(n)',
      ':nth-child( 2n+1 )', ':nth-child(2n- 1)', ':nth-child(2n -1)', ':nth-last-of-type(2n)', ':nth-of-type(-2n+1)',
      ':nth-child(2n+1 of .x, .y)', ':nth-last-child(odd of :hover)', ':dir(rtl)', ':lang(en)', ':host',
      ':host(.a)', ':host(.a:hover)', ':is(:not(:is(.a)))', `${':is('.repeat(3000)}.a${')'.repeat(3000)}`,
    ];
    for (const selector of valid) expect(validSelector(selector), selector.slice(0, 60)).toBe(true);
    // PR #16 round 10, row 14 (it was valid): `:lang()` takes one identifier; Chromium 143 drops a list or a string
    expect(validSelector(':lang(en, "de-*")')).toBe(false);
    const invalid = [
      ':is()', ':is(.a,)', ':is(,.a)', ':is(> .a)', ':is(::before)', ':not(:before)', ':has()', ':has(:has(.a))', ':has(> )',
      ':nth-child(2 n)', ':nth-child(+ 2)', ':nth-child(2n+)', ':nth-child(n of)', ':nth-child(n of )', ':nth-child(2n+1of .x)',
      ':nth-child(of .x)', ':nth-of-type(2n of .x)', ':nth-child()', ':nth-child(1.5)', ':dir()', ':dir(ltr rtl)', ':dir("ltr")',
      ':lang()', ':lang(en,)', ':lang(1)', ':host()', ':host(.a .b)', ':host(.a, .b)', ':host(::before)', ':is(.a',
      `${':is('.repeat(3000)}.a${')'.repeat(2999)}`,
    ];
    for (const selector of invalid) expect(validSelector(selector), selector.slice(0, 60)).toBe(false);
  });

  it('row 5: a leading combinator only in a nested rule (a relative selector) or :has()', () => {
    for (const selector of ['> .a', '+ .a', '~ .a:hover', '> .a, + .b']) expect(validSelector(selector, true), selector).toBe(true);
    for (const selector of ['.a >', '> > .a', '>']) expect(validSelector(selector, true), selector).toBe(false);
    expect(hoverContext(['.a', '> .b:hover'])).toBe(true);
    expect(guardOfChain(['> .b:hover']).judged).toBe(false);
    expect(rules('.a { > .b:hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
    expect(rules('> .b:hover { scale: 1.05 }')).toEqual([]);
  });

  it('row 6: a comment may sit between any two tokens; it is removed before validating, strings kept intact', () => {
    expect(validSelector('[data-x/**/="x"]:hover')).toBe(true);
    expect(rules(`[data-x/**/="x"]:hover ${BOTH}`)).toEqual(['web/animated-layout-property', 'web/hover-scale']);
    for (const selector of ['.a/**/.b', '.a /* , */ .b', ':is(/**/.a/**/,/**/.b/**/)', 'a/**/:hover', '[/**/data-x/**/=/**/"x"/**/]', '.a/**/>/**/.b', ':nth-child(2n/**/+1)', '[data-x="/*"]:hover', '[data-x="*/"]']) {
      expect(validSelector(selector), selector).toBe(true);
    }
    // two names a comment keeps apart are two tokens, so `div/**/span` is no type selector; an unclosed comment is no selector
    for (const selector of ['div/**/span', '.a/**/b', '.a /* c', '\\/**/a']) expect(validSelector(selector), selector).toBe(false);
    // a name may end in an escaped character, or in a hex escape's own whitespace (`\31 ` is `1`): a comment there still
    // keeps it apart from the next name
    for (const selector of ['.a\\./**/b', '.\\31 /**/a']) expect(validSelector(selector), selector).toBe(false);
    for (const selector of ['.a\\./**/.b', '.\\31 /**/.a', '.\\31  /**/a']) expect(validSelector(selector), selector).toBe(true);
  });
});

// PR #16 round 10, rows 2, 9, 10 and 11 (Codex): selectors are read on CSS tokens (css-tokens.ts). Test inputs throughout.
describe('round 10: selectors read on CSS tokens', () => {
  const require = createRequire(import.meta.url);
  const SYNTAXES = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof SYNTAXES, css: string) => {
    const decls: postcss.Declaration[] = [];
    (SYNTAXES[syntax].parse(css) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];

  it('row 2: escapes before comments are read in one linear pass: 200 KB well under the row-0 bound', async () => {
    const input = (n: number) => `.${'\\'.repeat(n)}${'/**/'.repeat(n)}:hover`;
    for (const n of [10_000, 20_000]) expect(validSelector(input(n)), String(n)).toBe(true);
    // the 200 KB one in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
    const m = await leastOf(() => validSelector(input(40_000)));
    logCost('motion: escapes before comments, 200 KB', m);
    expect(m.value).toBe(true);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 5 ms, this Mac's median 2: under the 20 ms floor
    // (test/helpers/cpu.ts)
    expect(m.cpu).toBeLessThan(20);
  });

  it('row 9: An+B is read on tokens, its identifiers decoded: `\\6e` is `n`', () => {
    for (const syntax of ['css', 'scss', 'less'] as const) {
      expect(rules(syntax, `li:nth-child(\\6e):hover ${BOTH}`), syntax).toEqual(both);
      expect(rules(syntax, `li:nth-child(n):hover ${BOTH}`), syntax).toEqual(both);
    }
    for (const selector of ['li:nth-child(\\6e)', 'li:nth-child(-\\6e +3)', 'li:nth-child(2\\6e)', 'li:nth-child(\\6f dd)', 'li:nth-child(+\\6e-1)']) expect(validSelector(selector), selector).toBe(true);
  });

  it('row 10: a comment produces no token but keeps the tokens beside it apart', () => {
    for (const syntax of ['css', 'scss', 'less'] as const) {
      // `:is` then `(`: no functional pseudo-class (it gave both)
      expect(rules(syntax, `:is/**/(.a):hover ${BOTH}`), syntax).toEqual([]);
      // `n` then `-1`: valid An+B (it gave none)
      expect(rules(syntax, `:nth-child(n/**/-1):hover ${BOTH}`), syntax).toEqual(both);
    }
    expect(validSelector(':is/**/(.a)')).toBe(false);
    expect(validSelector(':nth-child(n/**/-1)')).toBe(true);
    // round 9's comment inside an attribute selector still holds
    expect(rules('css', `[data-x/**/="x"]:hover ${BOTH}`)).toEqual(both);
  });

  it("row 11: @scope's parentheses are matched on tokens, so a comment's `)` closes nothing", () => {
    for (const syntax of ['css', 'scss', 'less'] as const) {
      expect(rules(syntax, `@scope (.a/*)*/) { .b:hover ${BOTH} }`), syntax).toEqual(both);
      expect(rules(syntax, `@scope (.a[data-x=")"]) { .b:hover ${BOTH} }`), syntax).toEqual(both);
    }
  });
});

// PR #16 round 10, rows 12, 14 and 17 (the confirm review of 89311a9). Test inputs throughout.
describe('round 10: keyframe selectors, what every browser accepts, and @scope bodies', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];

  it('row 12: a rule in @keyframes is read by the keyframe selector grammar', () => {
    const layout = ['web/animated-layout-property'];
    for (const syntax of ['css', 'scss', 'less'] as const) {
      for (const selector of ['50%', '0%', '0%, 100%', '12.5%', 'entry 0%', 'from', 'to', 'from, 50%, to']) {
        expect(rules(syntax, `@keyframes k { ${selector} { width: 10px } }`), `${syntax} ${selector}`).toEqual(layout);
      }
      expect(rules(syntax, '@-webkit-keyframes k { 50% { width: 10px } }'), syntax).toEqual(layout);
      // a style selector, a percentage past 100%, a bare range name: none is a keyframe selector
      for (const selector of ['.a', '150%', 'entry', '50']) expect(rules(syntax, `@keyframes k { ${selector} { width: 10px } }`), `${syntax} ${selector}`).toEqual([]);
    }
  });

  it("row 14: selectors every current browser drops give none in plain CSS (Chromium 143, probed); SCSS keeps `&-x`", () => {
    for (const selector of ['.a:not/**/(:hover)', '#/**/x:hover', '[a~/**/=b]:hover', '[a|/**/=b]:hover', ':nth-child/**/(2n):hover', 'svg|rect:hover', 'ns|*:hover', '[ns|a]:hover', ':lang("en"):hover', ':lang(en, fr):hover', '[a="b" s]:hover']) {
      expect(rules('css', `${selector} ${BOTH}`), selector).toEqual([]);
    }
    for (const selector of ['&-x:hover', '&x:hover', '&_x:hover', '&*:hover', '&|a:hover']) expect(rules('css', `.p { ${selector} ${BOTH} }`), selector).toEqual([]);
    expect(rules('scss', `.p { &-x:hover ${BOTH} }`)).toEqual(both);
    expect(rules('less', `.p { &-x:hover ${BOTH} }`)).toEqual(both);
    for (const selector of [':lang(en):hover', '[a="b" i]:hover', '[a=b I]:hover', '*|*:hover', '|a:hover', '[*|a]:hover', 'a:/**/hover', './**/a:hover']) {
      expect(rules('css', `${selector} ${BOTH}`), selector).toEqual(both);
    }
    // hoverIn reads the same tokens: `:not/**/(` is no :not( (and the selector is dropped)
    expect(hoverContext([':not/**/(:hover)'])).toBe(false);
    expect(hoverContext([':not(:hover)'])).toBe(false);
    expect(hoverContext(['.x\\:hover'])).toBe(false);
  });

  it("row 17's X10: an @scope block's rules are relative selectors, so one may start with a combinator", () => {
    expect(rules('css', `@scope (.card) { > .b:hover ${BOTH} }`)).toEqual(both);
    expect(rules('css', `@scope { > .b:hover ${BOTH} }`)).toEqual(both);
  });
});

// PR #16 round 11, rows 1, 2, 7 and 8 (Codex xhigh on c41c338): names compared ASCII case-insensitively, and every grammar
// read whole. What Chromium 143 does with each was probed. Test inputs throughout.
describe('round 11: names folded ASCII-only, grammars read whole', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const SYNTAXES = ['css', 'scss', 'less'] as const;
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];
  const layout = ['web/animated-layout-property'];

  it('row 1: a pseudo-class name folds ASCII letters only: `:lin` and U+212A KELVIN SIGN is no `:link`', () => {
    for (const syntax of SYNTAXES) {
      expect(rules(syntax, `a:lin\u212A:hover ${BOTH}`), syntax).toEqual([]);
      expect(rules(syntax, `a:LINK:hover ${BOTH}`), syntax).toEqual(both);
      expect(rules(syntax, `a:l\\69nk:hover ${BOTH}`), syntax).toEqual(both);
    }
    expect(validSelector('a:lin\u212A')).toBe(false);
    // a property name, a vendor prefix: the same folding (`margin-bloc` and KELVIN is no layout property)
    expect(rules('css', `.a { transition: margin-bloc\u212A 1s }`)).toEqual([]);
    expect(rules('css', `.a { transition: margin-BLOCK 1s }`)).toEqual(layout);
    expect(rules('css', `@keyframes k { 50% { margin-bloc\u212A: 0 } }`)).toEqual([]);
    expect(rules('css', `@keyframes k { 50% { MARGIN-BLOCK: 0 } }`)).toEqual(layout);
  });

  it('row 2: a declaration holding a malformed var() decides nothing; a well-formed one is read as before', () => {
    for (const value of ['all var(--x/**/foo)', 'all var(--x foo)', 'all var(1)', 'all var(--a, var(1))']) {
      expect(rules('css', `.a { transition: ${value} }`), value).toEqual([]);
    }
    for (const value of ['all var(--x)', 'all var( --x )', 'all var(--x,)', 'all v\\61r(--x)']) {
      expect(rules('css', `.a { transition: ${value} }`), value).toEqual(['web/transition-all']);
    }
    expect(rules('css', '.a:hover { scale: 1.05 var(1) }')).toEqual([]);
    expect(rules('css', '@keyframes k { 50% { width: var(--x foo) } }')).toEqual([]);
    expect(rules('css', '@keyframes k { 50% { width: var(--x) } }')).toEqual(layout);
  });

  it('row 7: a timeline range name takes any percentage; a bare percentage stays within 0% to 100%', () => {
    for (const syntax of SYNTAXES) {
      for (const selector of ['entry 150%', 'entry -50%', 'ENTRY 50%', 'en\\74ry 10%', 'entry/**/50%', '50%, entry 200%']) {
        expect(rules(syntax, `@keyframes k { ${selector} { width: 10px } }`), `${syntax} ${selector}`).toEqual(layout);
      }
      for (const selector of ['150%', '-50%', 'entry 50%, 150%', 'entry 50% x', 'entry']) {
        expect(rules(syntax, `@keyframes k { ${selector} { width: 10px } }`), `${syntax} ${selector}`).toEqual([]);
      }
    }
  });

  it("row 8: an @scope prelude is read whole; one Chromium drops leaves every rule in it unjudged", () => {
    for (const syntax of SYNTAXES) {
      // `t\6f (.c)`: the escape takes the space, so `to(` is a function token, as in `(.a)to(.c)`
      for (const prelude of ['(.a) to junk', '(.a) to (:made-up)', '(:made-up)', '(> .a)', '(.a) t\\6f (.c)', '(.a)to(.c)', '(.a) to (.c), (.d)', '(.a) to ()', '() to (.c)', '(.a) to (.c) to (.d)', '(.a) junk']) {
        expect(rules(syntax, `@scope ${prelude} { .b:hover ${BOTH} }`), `${syntax} ${prelude}`).toEqual([]);
      }
      for (const prelude of ['(.a) to (.c)', '(.a) TO (.c)', '(.a) To (.c)', '(.a) \\74o (.c)', '(.a) t\\6f  (.c)', '(.a) to (> .c)', '', 'to (.c)', '(.a)', '(.a, .b) to (.c, .d)', '(.a) /**/ to /**/ (.c)']) {
        expect(rules(syntax, `@scope ${prelude} { .b:hover ${BOTH} }`), `${syntax} ${prelude}`).toEqual(both);
      }
    }
  });
});

// PR #16 round 11 follow-up (the coordinator's ruling on round 11's open item 1): a browser drops an at-rule it doesn't know, its
// block and all, so a rule is judged only at the top level or inside the grouping at-rules it keeps. Chromium 143 was
// probed for each. Test inputs throughout.
describe('round 11 follow-up: rules are judged only where a browser applies them', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const SYNTAXES = ['css', 'scss', 'less'] as const;
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];
  const layout = ['web/animated-layout-property'];

  it('an unknown or vendor at-rule, and one a browser never applies a rule in, leaves everything in it unjudged', () => {
    for (const syntax of SYNTAXES) {
      for (const at of ['@foo', '@-webkit-foo', '@document url-prefix()', '@-moz-document url-prefix()', '@nest', '@layer a, b', '@layer a b']) {
        expect(rules(syntax, `${at} { .a:hover ${BOTH} }`), `${syntax} ${at}`).toEqual([]);
      }
      // a forged `@Keyframes` (U+212A KELVIN SIGN), and vendor forms Chromium drops
      for (const at of ['@\u212Aeyframes k', '@-moz-keyframes k', '@-o-keyframes k', '@foo-keyframes k']) {
        expect(rules(syntax, `${at} { 50% { width: 10px } }`), `${syntax} ${at}`).toEqual([]);
      }
      // the before-change style only (css-transitions-2): a transition declared there never runs
      expect(rules(syntax, '@starting-style { .a { transition: all 1s } }'), syntax).toEqual([]);
      // nested under one too, whatever encloses it
      expect(rules(syntax, `@foo { @media all { .a:hover ${BOTH} } }`), syntax).toEqual([]);
      expect(rules(syntax, `.p { @foo { &:hover ${BOTH} } }`), syntax).toEqual([]);
    }
    expect(rules('css', '@page { transition: all 1s }')).toEqual([]);
    expect(rules('css', '@font-face { transition: all 1s }')).toEqual([]);
    expect(guardOfChain(['@foo', '.a:hover']).judged).toBe(false);
  });

  it('the grouping at-rules a browser keeps, named as it decodes and folds them, leave their rules judged', () => {
    for (const syntax of SYNTAXES) {
      // an escaped `@m\\65 dia` only where the compiler keeps it: Less mangles it (round 14, row 3, which changes this line)
      for (const at of ['@layer x', '@layer', '@layer a.b', '@container (min-width: 1px)', '@media all', '@MEDIA all', ...(syntax === 'less' ? [] : ['@m\\65 dia all']), '@supports (display: grid) { @media all', '@scope (.p)']) {
        const close = at.includes('{') ? ' }' : '';
        expect(rules(syntax, `${at} { .a:hover ${BOTH} }${close}`), `${syntax} ${at}`).toEqual(both);
      }
      // (an at-keyword that starts with an escape, `@\\6b eyframes`, is one postcss can't parse: no stylesheet holds it)
      for (const at of ['@keyframes k', '@KEYFRAMES k', '@-webkit-keyframes k']) {
        expect(rules(syntax, `${at} { 50% { width: 10px } }`), `${syntax} ${at}`).toEqual(layout);
      }
    }
  });

  it("a preprocessor's own at-rules keep their reading; one it passes through unknown is unknown to the browser", () => {
    // a mixin definition and @at-root are read where they stand; a control-flow branch, an @include content block and a
    // Less detached ruleset are placed by another place (round 12, row 7, which reverses this test's earlier both)
    expect(rules('scss', `@mixin m { .a:hover ${BOTH} }`)).toEqual(both);
    for (const css of [`@if $x { .a:hover ${BOTH} }`, `@each $i in a { .a:hover ${BOTH} }`, `@include m { .a:hover ${BOTH} }`]) {
      expect(rules('scss', css), css).toEqual([]);
    }
    expect(rules('scss', `.p { @at-root .b:hover ${BOTH} }`)).toEqual(both);
    expect(rules('less', `@detached: { .a:hover ${BOTH} }`)).toEqual([]);
    // the same names in plain CSS are a browser's unknown at-rules
    for (const css of [`@mixin m { .a:hover ${BOTH} }`, `@if $x { .a:hover ${BOTH} }`]) expect(rules('css', css), css).toEqual([]);
    // Tailwind's own, which Tailwind compiles, in a Tailwind source
    expect(rules('css', '@utility grow { &:hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
    expect(rules('css', '.a { @variant hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
    expect(rules('css', '@theme { @keyframes k { 50% { width: 10px } } }')).toEqual(layout);
  });
});

// PR #16 round 12, rows 3 to 6 (Codex xhigh on c41c338..72275a5), and the lines its ruling puts out of scope. Test inputs
// throughout.
describe('round 12: our own allow-list, escapes, and malformed CSS out of scope', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];
  const layout = ['web/animated-layout-property'];
  const all = ['web/transition-all'];

  it("row 3: @at-root is SCSS's alone: in plain CSS and in Less, which passes it through, it is an unknown at-rule", () => {
    expect(rules('css', `@at-root { .a:hover ${BOTH} }`)).toEqual([]); // it gave both
    expect(rules('css', `.p { @at-root .b:hover ${BOTH} }`)).toEqual([]);
    expect(rules('less', `@at-root { .a:hover ${BOTH} }`)).toEqual([]);
    expect(rules('scss', `@at-root { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('scss', `.p { @at-root .b:hover ${BOTH} }`)).toEqual(both);
    // and SCSS's other at-rules, which Less passes through as written too (less 4, probed)
    for (const css of [`@if x { .a:hover ${BOTH} }`, `@mixin m { .a:hover ${BOTH} }`, `@include m { .a:hover ${BOTH} }`]) {
      expect(rules('less', css), css).toEqual([]);
    }
    expect(rules('scss', `@mixin m { .a:hover ${BOTH} }`)).toEqual(both); // SCSS's own definition (row 7 skips the other two)
  });

  it('row 7: a block whose emission or placement another place decides is skipped; a definition is still judged', () => {
    // Sass emits nothing: the mixin's @if is false (the confirm review of c41c338, verified with Sass)
    expect(rules('scss', '$on: false; @mixin when-on { @if $on { @content; } } .a { @include when-on { transition: all 1s; } }')).toEqual([]);
    // Sass emits `.a:hover:not(:hover)`: the mixin places the content under a negation
    expect(rules('scss', '@mixin idle { &:not(:hover) { @content; } } .a:hover { @include idle { scale: 1.05; } }')).toEqual([]);
    expect(rules('scss', '.a { @include media-breakpoint-up(md) { transition: all 1s; } }')).toEqual([]); // a ruled skip
    for (const css of [`@if $x { .a:hover ${BOTH} } @else if $y { .b:hover ${BOTH} } @else { .c:hover ${BOTH} }`, `@each $i in a, b { .a:hover ${BOTH} }`, `@for $i from 1 through 2 { .a:hover ${BOTH} }`, `@while $i > 0 { .a:hover ${BOTH} }`]) {
      expect(rules('scss', css), css).toEqual([]);
    }
    // Less: a detached ruleset is emitted where it is called; a guarded body is outside the strict subset already
    expect(rules('less', '@detached: { transition: all 1s; }')).toEqual([]);
    expect(rules('less', '.m() when (@a = 1) { transition: all 1s; }')).toEqual([]);
    expect(rules('less', '.a when (@mode = dark) { transition: all 1s; }')).toEqual([]);
    // still judged at the definition (round 4): a SCSS @mixin, a Less mixin written as a class
    expect(rules('scss', `@mixin m { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('less', '.m { transition: all 1s; }')).toEqual(all);
  });

  it("row 8: the confirm review's surviving mutants: keyframe ranges, keyframe lists, An+B, @scope roots", () => {
    // Y2: only a timeline range name takes a percentage; Y3: keyframe selectors are a comma list
    for (const selector of ['normal 0%', 'foo 50%', '50% 50%', 'from to']) expect(rules('css', `@keyframes k { ${selector} { width: 10px } }`), selector).toEqual([]);
    expect(rules('css', '@keyframes k { 50%, 60% { width: 10px } }')).toEqual(layout);
    // Y5: `An-` and `n-` take a signless integer
    for (const nth of ['2n- -1', 'n- +1']) expect(rules('css', `li:nth-child(${nth}):hover ${BOTH}`), nth).toEqual([]);
    for (const nth of ['2n- 1', 'n- 1']) expect(rules('css', `li:nth-child(${nth}):hover ${BOTH}`), nth).toEqual(both);
    // Y15: an @scope root is no relative selector
    for (const prelude of ['(> .a)', '(+ .a)', '(~ .a)']) expect(rules('css', `@scope ${prelude} { .b:hover ${BOTH} }`), prelude).toEqual([]);
  });

  it('row 4: an @layer name is read on tokens, where a comment produces none: `a/**/.b` is `a.b`', () => {
    expect(rules('css', `@layer a/**/.b { .a:hover ${BOTH} }`)).toEqual(both); // it gave none
    expect(rules('css', `@layer a.b/**/ { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('css', `@layer a .b { .a:hover ${BOTH} }`)).toEqual([]); // whitespace stays: two names
  });

  it('row 5: an escaped at-keyword is decoded from the whole raw at-rule wherever a block reads one', () => {
    // postcss splits `@m\65 dia` into the name `m` and the params `\65 dia all`: read whole, it is a nested @media, which
    // adds no declaration to the block (it gave none: the block read as mixed)
    expect(rules('css', '.a { transition: all 1s; @m\\65 dia all { .b { color: red } } }')).toEqual(all);
    expect(rules('css', '.a { transition: all 1s; @media all { .b { color: red } } }')).toEqual(all);
    // an escaped @apply is an @apply: the block is mixed, as with a plain one
    expect(rules('css', '.a { transition: all 1s; @a\\70 ply p-4; }')).toEqual([]);
    expect(rules('css', '.a { transition: all 1s; @apply p-4; }')).toEqual([]);
  });

  it('row 6: a declaration is important by its decoded tokens: `!\\69mportant`, `!IMPORTANT`, `! important`', () => {
    expect(rules('css', '.a { transition: all 1s !\\69mportant; transition: all 0s }')).toEqual(all); // it gave none
    expect(rules('css', '.a { transition: all 1s !IMPORTANT; transition: all 0s }')).toEqual(all);
    expect(rules('css', '.a { transition: all 1s ! important; transition: all 0s }')).toEqual(all);
    expect(rules('css', '.a { transition: all 1s; transition: all 0s }')).toEqual([]);
    expect(splitImportant('all 1s !\\69mportant')).toEqual({ value: 'all 1s', important: true });
    expect(splitImportant('all 1s ! /**/ IMPORTANT ')).toEqual({ value: 'all 1s', important: true });
    expect(splitImportant('all 1s !imp\\6frtant')).toEqual({ value: 'all 1s', important: true });
    expect(splitImportant('all 1s important')).toEqual({ value: 'all 1s important', important: false });
    expect(splitImportant('all 1s !x important')).toEqual({ value: 'all 1s !x important', important: false }); // no `!` right before it
    expect(splitImportant('all 1s !important x')).toEqual({ value: 'all 1s !important x', important: false });
  });

  // Out of scope (the user's ruling, round 12): the motion checks read valid CSS. Each line below is malformed CSS a browser
  // drops, so a finding on it may not apply; stylelint's own validity rule names it. Pinned at today's reading, so that
  // a change to it is a conscious one.
  it('out of scope: malformed var() fallbacks and names (F3: declaration-property-value-no-unknown)', () => {
    for (const value of ['all var(--,1s)', 'all var(--x,!)', 'all var(--x,;)']) expect(rules('css', `.a { transition: ${value} }`), value).toEqual(all);
  });
  it('out of scope: a CSS-wide keyword as a layer name (F6a: at-rule-prelude-no-invalid)', () => {
    expect(rules('css', `@layer initial { .a:hover ${BOTH} }`)).toEqual(both);
  });
  it('out of scope: a pseudo-element in a scope boundary (F7: at-rule-prelude-no-invalid)', () => {
    expect(rules('css', `@scope (.a) to (.c::before) { .b:hover ${BOTH} }`)).toEqual(both);
  });
  it('out of scope: an invalid condition, a declaration in a top-level grouping rule (F9: at-rule-prelude-no-invalid, no-invalid-position-declaration)', () => {
    expect(rules('css', `@supports garbage { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('css', '@media all { transition: all 1s }')).toEqual(all);
  });
  it('out of scope: a keyframes rule with no name, a rule nested in a keyframe (F10: at-rule-prelude-no-invalid, selector-no-invalid)', () => {
    expect(rules('css', '@keyframes { from { width: 10px } }')).toEqual(layout);
    expect(rules('css', '@keyframes k { from { to { width: 10px } } }')).toEqual(layout);
  });
  it('out of scope: a space-separated duration list, an invalid scale value (F11: declaration-property-value-no-unknown)', () => {
    expect(rules('css', '.a { transition-property: all; transition-duration: 1s 0s }')).toEqual(all);
    expect(rules('css', '.a:hover { scale: 1.05 garbage }')).toEqual(['web/hover-scale']);
  });
});

// PR #16 round 13, row 4 (Codex xhigh on 72275a5..2f8c163): a preprocessor's or Tailwind's directive is matched by its
// exact, decoded name, as each compiler matches it (sass, less and tailwindcss probed); a CSS at-rule ASCII
// case-insensitively. Test inputs throughout.
describe('round 13: directives by their exact name', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];

  it('row 4: Sass keeps `@AT-ROOT` and `@INCLUDE` as unknown at-rules, and reads an escaped `@\\61t-root`', () => {
    expect(rules('scss', `@AT-ROOT { .a:hover ${BOTH} }`)).toEqual([]); // it gave both
    expect(rules('scss', `@At-Root { .a:hover ${BOTH} }`)).toEqual([]);
    expect(rules('scss', `@at-root { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('scss', `@\\61t-root { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('scss', `@INCLUDE m { .a:hover ${BOTH} }`)).toEqual([]);
    expect(rules('scss', `@MIXIN m { .a:hover ${BOTH} }`)).toEqual([]);
    expect(rules('scss', `@mixin m { .a:hover ${BOTH} }`)).toEqual(both);
  });

  it('row 4: a CSS at-rule is still matched ASCII case-insensitively, in every dialect', () => {
    // (Less itself refuses `@MEDIA`, a compile error: malformed for Less, so out of scope, and read as CSS reads it)
    for (const syntax of ['css', 'scss', 'less'] as const) expect(rules(syntax, `@MEDIA all { .a:hover ${BOTH} }`), syntax).toEqual(both);
  });

  it("row 4: Tailwind's at-rules by their exact name too: `@UTILITY` and `@VARIANT` pass through Tailwind unknown", () => {
    expect(rules('css', '@UTILITY grow { &:hover { scale: 1.05 } }')).toEqual([]);
    expect(rules('css', '.a { @VARIANT hover { scale: 1.05 } }')).toEqual([]);
    expect(rules('css', '@utility grow { &:hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
    expect(rules('css', '.a { @variant hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
  });
});

// PR #16 round 14, rows 2 and 3 (the confirm review of 2f8c163, checked against lessc, sass and tailwindcss): a Less
// node is read by postcss-less's own flags before any name, and each compiler's directive by its own matching. Test
// inputs throughout.
describe('round 14: Less nodes by their flags, escaped at-keywords by each compiler', () => {
  const require = createRequire(import.meta.url);
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const BOTH = '{ transition: width 1s; scale: 1.05 }';
  const both = ['web/animated-layout-property', 'web/hover-scale'];

  it('row 2a: a Less mixin call is a second place whatever it is named: lessc brings its declarations in', () => {
    // `.media();` is an at-rule named `media` with postcss-less's `mixin: true`; lessc emits `transition-duration: 0s` into .a
    for (const call of ['.media();', '.layer();', '.scope();', '.supports();', '.container();', '.variant();', '.extend();', '.debug;', '.media;', '.other();', '@media();']) {
      const name = call.replace(/[.;@]|\(\)/g, '');
      expect(rules('less', `.${name}() { transition-duration: 0s } .a { transition: all 1s; ${call} }`), call).toEqual([]);
    }
  });

  it('row 2b: a Less detached ruleset is emitted where it is called, whatever it is named: never judged at its definition', () => {
    for (const name of ['media', 'scope', 'import', 'supports']) expect(rules('less', `@${name}: { .a:hover ${BOTH} }`), name).toEqual([]);
    expect(rules('less', '@keyframes: { from { width: 0 } }')).toEqual([]);
    // a real one is still a condition
    expect(rules('less', `@media (min-width: 1px) { .a:hover ${BOTH} }`)).toEqual(both);
  });

  it("row 3: an escaped at-keyword is read as each compiler reads it: unknown in Less, decoded in Sass and CSS, as written in Tailwind", () => {
    expect(rules('less', `@m\\65 dia (min-width: 1px) { .a:hover ${BOTH} }`)).toEqual([]); // lessc emits `@m \65 dia`
    expect(rules('less', '.a { transition: all 1s; @m\\65 dia (min-width: 1px) { .b { color: red } } }')).toEqual(['web/transition-all']);
    expect(rules('css', `@m\\65 dia (min-width: 1px) { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('scss', `@\\61t-root { .a:hover ${BOTH} }`)).toEqual(both);
    expect(rules('css', '@ut\\69lity grow { &:hover { scale: 1.05 } }')).toEqual([]); // Tailwind matches `@utility` as written
    expect(rules('css', '@utility grow { &:hover { scale: 1.05 } }')).toEqual(['web/hover-scale']);
  });
});

// PR #16 round 14, row 7 (Codex xhigh on 2f8c163..980ada3): `@at-root` is read as Sass resolves it, each case compiled
// with the installed sass and its CSS read as the control. Test inputs throughout.
describe('round 14, row 7: @at-root as Sass resolves it', () => {
  const require = createRequire(import.meta.url);
  const sass = require('sass') as { compileString: (source: string) => { css: string } };
  const scss = require('postcss-scss') as typeof postcss;
  const rules = (syntax: 'css' | 'scss', css: string) => {
    const decls: postcss.Declaration[] = [];
    (syntax === 'scss' ? scss : postcss).parse(css, { from: `a.${syntax}` }).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  const hover = ['web/hover-scale'];

  it("row 7: `&` in @at-root's selector keeps the parent's hover and negation; a selector without one starts from the root", () => {
    const cases: [string, string[]][] = [
      // Codex's four: the first gave hover-scale, the second none
      ['.a:not(:hover) { @at-root &:hover { scale: 1.05 } }', []],
      ['.a:hover { @at-root & { scale: 1.05 } }', hover],
      ['.a:not(:hover) { @at-root .b:hover { scale: 1.05 } }', hover],
      ['.a:hover { @at-root .b { scale: 1.05 } }', []],
      // a bare @at-root leaves it to each style rule in it
      ['.a:not(:hover) { @at-root { &:hover { scale: 1.05 } } }', []],
      ['.a:hover { @at-root { & { scale: 1.05 } } }', hover],
      ['.a:hover { @at-root { .b { scale: 1.05 } } }', []],
      ['.a:not(:hover) { @at-root { .b:hover { scale: 1.05 } } }', hover],
      ['.a:hover { @at-root { @media (min-width: 1px) { & { scale: 1.05 } } } }', hover],
      ['.a:hover { @at-root { .b { @at-root & { scale: 1.05 } } } }', []],
      // only its first style rule: one nested in that is nested as any rule is
      ['.a:hover { @at-root { & { .c { scale: 1.05 } } } }', hover],
      ['.a:not(:hover) { @at-root { & { .c:hover { scale: 1.05 } } } }', []],
      // `&` anywhere in the selector is the parent's chain; a string's `&` is none
      ['.a:hover { @at-root .b & { scale: 1.05 } }', hover],
      ['.a:hover { .c { @at-root & { scale: 1.05 } } }', hover],
      ['.a:hover { @at-root .b { & { scale: 1.05 } } }', []],
      ['.a:hover { @at-root :not(&) { scale: 1.05 } }', []],
      ['.a:hover { @at-root [data-x="&"] { scale: 1.05 } }', []],
    ];
    for (const [input, want] of cases) {
      const compiled = sass.compileString(input).css;
      expect(rules('scss', input), input).toEqual(want);
      expect(rules('css', compiled), `${input}, compiled: ${compiled}`).toEqual(want);
    }
  });
});

// PR #16 round 15 (Codex xhigh on 980ada3..52b2690, its 1 and 3; the round-14 verification, rows 6 and 10; the round-14
// confirm, its F2, F4 and F5): a block-less at-rule is read as a Less call in Less alone, a selector `@at-root` takes a
// bare one's place, and Tailwind's `@apply` is read after postcss-less's flags. Each SCSS case is compiled with the
// installed sass and its CSS read as the control; each Less one was compiled with the installed lessc. Test inputs
// throughout.
describe('round 15: dialects, @at-root nesting and @apply by their flags', () => {
  const require = createRequire(import.meta.url);
  const sass = require('sass') as { compileString: (source: string, options?: { logger?: unknown }) => { css: string }; Logger: { silent: unknown } };
  const PARSERS = { css: postcss, scss: require('postcss-scss'), less: require('postcss-less') } as const;
  const rules = (syntax: keyof typeof PARSERS, css: string) => {
    const decls: postcss.Declaration[] = [];
    (PARSERS[syntax].parse(css, { from: `a.${syntax}` }) as postcss.Root).walkDecls((d) => void decls.push(d));
    return stylesheetMotion(decls).map((f) => f.violation.rule);
  };
  // the source and what sass compiles it to give the same findings (`@debug` and `@warn` print nothing: a silent logger)
  const sassAgrees = (input: string, want: string[]) => {
    const compiled = sass.compileString(input, { logger: sass.Logger.silent }).css;
    expect(rules('scss', input), input).toEqual(want);
    expect(rules('css', compiled), `${input}, compiled: ${compiled}`).toEqual(want);
  };

  it("row 1: a Sass diagnostic written without a space is no Less call: the block's findings stay", () => {
    // each gave none at 52b2690: `@debug(1)` was read as a Less detached-ruleset call (`@r();`) in every dialect
    sassAgrees('.a { transition: all 1s; @debug(1); }', ['web/transition-all']);
    sassAgrees('.a { transition: all 1s; @debug("x"); }', ['web/transition-all']);
    sassAgrees('.a:hover { scale: 1.05; @warn("legacy"); }', ['web/hover-scale']);
    sassAgrees('.a { transition: all 1s; @warn("legacy"); }', ['web/transition-all']);
    sassAgrees('.a { transition: all 1s; @debug (1); }', ['web/transition-all']);
    // in plain CSS it is an unknown statement a browser drops, read by its name as before round 14 (BLOCK_AT_RULES)
    expect(rules('css', '.a { transition: all 1s; @debug("x"); }')).toEqual(['web/transition-all']);
    expect(rules('css', '.a { transition: all 1s; @warn(1); }')).toEqual(['web/transition-all']);
    // an unknown one still leaves the block to the rendered stage, in every dialect
    for (const syntax of ['css', 'scss', 'less'] as const) expect(rules(syntax, '.a { transition: all 1s; @foo(1); }'), syntax).toEqual([]);
    // in Less, a call is a call whatever its name (round 14, row 2): `@r();` and `@media();` call detached rulesets
    expect(rules('less', '@r: { transition-duration: 0s } .a { transition: all 1s; @r(); }')).toEqual([]);
    expect(rules('less', '@media: { transition-duration: 0s } .a { transition: all 1s; @media(); }')).toEqual([]);
    expect(rules('less', '.media() { transition-duration: 0s } .a { transition: all 1s; .media(); }')).toEqual([]);
    // postcss-less's mixin flag marks a Less call whatever the file is named (a stylelint `customSyntax` may give it a
    // `.css` file): only Less sources have it
    const decls: postcss.Declaration[] = [];
    (PARSERS.less.parse('.media() { transition-duration: 0s } .a { transition: all 1s; .media(); }', { from: 'a.css' }) as postcss.Root).walkDecls((d) => void decls.push(d));
    expect(stylesheetMotion(decls).map((f) => f.violation.rule)).toEqual([]);
  });

  it("row 3: a selector @at-root in a bare one takes the bare one's place, as sass nests it", () => {
    const hover = ['web/hover-scale'];
    // Codex's and the confirm's repros (sass: `.a:hover .b`, `.a:hover .c`); each gave none at 52b2690
    sassAgrees('.a:hover { @at-root { @at-root & { .b { scale: 1.05 } } } }', hover);
    sassAgrees('.a:hover { @at-root { @at-root & { .c { scale: 1.05 } } } }', hover);
    sassAgrees('.a { @at-root { @at-root .c:hover { .b { scale: 1.05 } } } }', hover);
    sassAgrees('.a { @at-root { @at-root &:hover { .b { scale: 1.05 } } } }', hover);
    sassAgrees('.a:hover { @at-root { @at-root .x & { .b { scale: 1.05 } } } }', hover);
    sassAgrees('.a:hover { @at-root { @media (min-width: 1px) { @at-root & { .b { scale: 1.05 } } } } }', hover);
    sassAgrees('.a:hover { @at-root { @at-root & { .b { @at-root & { scale: 1.05 } } } } }', hover);
    sassAgrees('.a:hover { @at-root { @at-root & { scale: 1.05 } } }', hover);
    // a selector without `&` starts from the root, and a negated parent stays negated
    sassAgrees('.a:hover { @at-root { @at-root .c { .b { scale: 1.05 } } } }', []);
    sassAgrees('.a:not(:hover) { @at-root { @at-root &:hover { .b { scale: 1.05 } } } }', []);
    // a bare @at-root in a bare one is still pending: its first style rule decides
    sassAgrees('.a:hover { @at-root { @at-root { .b { scale: 1.05 } } } }', []);
    sassAgrees('.a:hover { @at-root { @at-root { & .b { scale: 1.05 } } } }', hover);
    sassAgrees('.a:hover { @at-root { @at-root { & { .b { scale: 1.05 } } } } }', hover);
    // and a bare one in a selector one is pending again
    sassAgrees('.a:hover { @at-root { @at-root & { @at-root { .b { scale: 1.05 } } } } }', []);
    sassAgrees('.a:hover { @at-root { @at-root & { @at-root { & .b { scale: 1.05 } } } } }', hover);
    sassAgrees('.a:hover { @at-root { .x { @at-root & { .b { scale: 1.05 } } } } }', []);
  });

  it('row 10, a known limit: `@at-root (with: …)` and `(without: …)` stay unjudged, a safe miss', () => {
    // sass emits `.a:hover { scale: 1.05 }`; the at-rules it keeps decide where its rules stand, which the source stage
    // doesn't read (round 14's ruling), so it gives none: a missed finding, never a false one
    expect(sass.compileString('.a:hover { @at-root (without: media) { & { scale: 1.05 } } }').css.replace(/\s+/g, ' ')).toBe('.a:hover { scale: 1.05; }');
    expect(rules('scss', '.a:hover { @at-root (without: media) { & { scale: 1.05 } } }')).toEqual([]);
    expect(rules('scss', '.a:hover { @at-root (with: rule) { & { scale: 1.05 } } }')).toEqual([]);
  });

  it("row 6: postcss-less gives a mixin call no block, so it is never a block's ancestor (postcss-less 6.0.0)", () => {
    // every call form, a detached ruleset argument among them: the `mixin` at-rule has no nodes, so no guard reads it
    const calls = ['.m();', '.m;', '.m() !important;', '#ns > .m();', '#ns.m();', '.m({ transition: all 1s });', '.m({ transition: all 1s })', '.media();', '@media();'];
    for (const call of calls) {
      const atRules: postcss.AtRule[] = [];
      (PARSERS.less.parse(`.a { ${call} .c { transition: all 1s } }`) as postcss.Root).walkAtRules((a) => void atRules.push(a));
      for (const a of atRules) expect(a.nodes, call).toBeUndefined();
    }
  });

  it("row 12: a Less detached ruleset or mixin call named `apply` is no Tailwind @apply: it is read by its flags first", () => {
    // lessc emits `.a { transition: all 1s; }`; it gave none at 52b2690
    expect(rules('less', '.a { @apply: { color: red }; transition: all 1s; }')).toEqual(['web/transition-all']);
    // a mixin call named `apply` still brings another place in (preprocessorMixed)
    expect(rules('less', '.apply() { transition-duration: 0s } .a { .apply(); transition: all 1s; }')).toEqual([]);
    // Tailwind's @apply beside a hand-written transition is still skipped, in CSS, SCSS and Less
    for (const syntax of ['css', 'scss', 'less'] as const) expect(rules(syntax, '.a { @apply duration-0; transition: all 1s; }'), syntax).toEqual([]);
    expect(applyMixed({ nodes: [{ type: 'atrule', name: 'apply', variable: true }, { type: 'decl', prop: 'transition' }] })).toBe(false);
    expect(applyMixed({ nodes: [{ type: 'atrule', name: 'apply', mixin: true }, { type: 'decl', prop: 'transition' }] })).toBe(false);
  });
});
