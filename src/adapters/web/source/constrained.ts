// The closed-token-set contract for CSS (Plan 4 Task 3): which properties take only registry tokens, and the
// literals each group still allows. Shared by the registry stylelint rules, the strict-value config and the importer.
import { asciiLower } from './css-tokens.js';

// 'border-width' follows the brief's pattern for the border.width.* tokens (the brief's table had no row for them).
export type Group = 'color' | 'space' | 'size' | 'radius' | 'typography' | 'shadow' | 'motion' | 'border-width';

const SIDES = '(top|right|bottom|left|block|inline|block-start|block-end|inline-start|inline-end)';

// Anchored property patterns per group (after lower-casing and stripping a vendor prefix).
const GROUP_PATTERNS: [Group, RegExp][] = [
  ['border-width', new RegExp(`^(border(-${SIDES})?-width|outline-width)$`)],
  ['radius', /^(border-radius|border-(top|bottom|start|end)-(left|right|start|end)-radius)$/],
  [
    'color',
    new RegExp(
      '^(color|background|background-color|outline|outline-color|text-decoration|text-decoration-color|caret-color|' +
        `accent-color|column-rule|column-rule-color|fill|stroke|border(-${SIDES})?(-color)?)$`,
    ),
  ],
  ['space', new RegExp(`^((margin|padding|scroll-margin|scroll-padding)(-${SIDES})?|gap|row-gap|column-gap)$`)],
  ['size', /^((min|max)-)?(inline-size|block-size|width|height)$/],
  ['typography', /^(font|font-family|font-size|font-weight|line-height|letter-spacing)$/],
  ['shadow', /^(box-shadow|text-shadow)$/],
  ['motion', /^(transition|animation)(-.+)?$/],
];

const VENDOR_PREFIX = /^-(webkit|moz|ms|o)-/;

export function groupOf(property: string): Group | null {
  const p = asciiLower(property.trim()).replace(VENDOR_PREFIX, '');
  if (p.startsWith('--')) return null;
  for (const [group, re] of GROUP_PATTERNS) if (re.test(p)) return group;
  return null;
}

/**
 * Each group's properties as a stylelint `/regex/i` string (vendor prefixes allowed), in groupOf's match order: the
 * same properties groupOf assigns to the group, for rule options keyed by property.
 */
export function groupPropertyPatterns(): [Group, string][] {
  return GROUP_PATTERNS.map(([group, re]) => [group, `/^(-(webkit|moz|ms|o)-)?(?:${re.source.slice(1, -1)})$/i`]);
}

// Shorthands that carry a colour part and a width part: both are constrained.
const COLOR_AND_WIDTH = new RegExp(`^(border(-${SIDES})?|outline)$`);

/** Every group a property's value is checked against (`border`/`outline` shorthands: colour and border-width). */
export function groupsOf(property: string): Group[] {
  const group = groupOf(property);
  if (group === null) return [];
  const p = asciiLower(property.trim()).replace(VENDOR_PREFIX, '');
  return group === 'color' && COLOR_AND_WIDTH.test(p) ? ['color', 'border-width'] : [group];
}

// Single-valued longhands for scale-unlimited/declaration-strict-value, which (without shorthand expansion) checks
// a declaration's whole value. Shorthands that mix literals and parts (border, background, margin, transition, font,
// ...) are left to the registry rule, which looks inside the value.
const STRICT_BODIES = [
  'color',
  'background-color',
  `border-${SIDES}-color`,
  'outline-color',
  'text-decoration-color',
  'caret-color',
  'accent-color',
  'column-rule-color',
  'fill',
  'stroke',
  `(margin|padding|scroll-margin|scroll-padding)-${SIDES}`,
  `border-${SIDES}-width`,
  'outline-width',
  'row-gap',
  'column-gap',
  '(min-|max-)?(inline-size|block-size|width|height)',
  'border-(top|bottom|start|end)-(left|right|start|end)-radius',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
];

export const STRICT_VALUE_PROPERTIES: string[] = STRICT_BODIES.map((b) => `/^(-(webkit|moz|ms|o)-)?${b}$/`);

const WIDE = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'] as const;
const BORDER_STYLES = ['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset'];

export const ALLOWED: Record<Group, { keywords: readonly string[]; units: readonly string[] }> = {
  color: { keywords: ['currentcolor', 'transparent', 'none', ...BORDER_STYLES.filter((s) => s !== 'none'), ...WIDE], units: [] },
  space: { keywords: ['0', 'auto', ...WIDE], units: [] },
  size: {
    keywords: ['0', 'auto', 'none', 'fit-content', 'min-content', 'max-content', 'stretch', ...WIDE],
    units: ['%', 'ch', 'vi', 'vb', 'cqi', 'cqb', 'dvi', 'dvb', 'svi', 'svb', 'lvi', 'lvb'],
  },
  radius: { keywords: ['0', ...WIDE], units: ['%'] },
  typography: { keywords: ['normal', ...WIDE], units: [] },
  shadow: { keywords: ['none', ...WIDE], units: [] },
  'border-width': { keywords: ['0', 'thin', 'medium', 'thick', ...WIDE], units: [] },
  motion: { keywords: ['0s', 'none', 'all', ...WIDE], units: [] },
};
