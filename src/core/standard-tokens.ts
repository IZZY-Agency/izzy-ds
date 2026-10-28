// The kit's standard semantic token vocabulary (Plan 0 Task 7). A vocabulary, not a cage: projects may add names.
import type { DtcgType } from './names.js';
import type { Platform } from './types.js';

export interface StandardToken {
  name: string;
  type: DtcgType;
  required: boolean;
  platform?: Platform; // set only on size.target.<p>: required only when <p> is in outputs
  purpose: string;
}
export interface StandardGroup {
  prefix: string;
  type: DtcgType;
  // How a member is named: '-' for a hyphenated sibling (`typography.body-lg`: `typography.body` is itself a token,
  // and a name can't be both a token and a group), '.' for a child (`space.inline.md`).
  separator: '.' | '-';
  purpose: string;
}

export const STANDARD_TOKENS: readonly StandardToken[] = [
  { name: 'color.text.default', type: 'color', required: true, purpose: 'Default text colour on pages and surfaces' },
  { name: 'color.text.on-action', type: 'color', required: true, purpose: 'Text and icons on a `color.action.primary` fill' },
  { name: 'color.surface.page', type: 'color', required: true, purpose: 'Background of the page itself' },
  { name: 'color.action.primary', type: 'color', required: true, purpose: 'Fill of the main call to action' },
  { name: 'color.border.control', type: 'color', required: true, purpose: 'Border of form controls such as text fields and checkboxes' },
  { name: 'color.focus.ring', type: 'color', required: true, purpose: 'Colour of the keyboard focus indicator' },
  { name: 'color.status.error', type: 'color', required: true, purpose: 'Error text and invalid-field indicators' },
  { name: 'typography.body', type: 'typography', required: true, purpose: 'Running text' },
  { name: 'radius.control', type: 'dimension', required: true, purpose: 'Corner radius of buttons, fields and other controls' },
  { name: 'size.target.web', type: 'dimension', required: true, platform: 'web', purpose: 'Minimum pointer target on web: 24 × 24 CSS px (WCAG 2.2 SC 2.5.8)' },
  { name: 'size.target.ios', type: 'dimension', required: true, platform: 'ios', purpose: 'Minimum tap target on iOS: 44 × 44 pt (Apple Human Interface Guidelines)' },
  { name: 'size.target.android', type: 'dimension', required: true, platform: 'android', purpose: 'Minimum touch target on Android: 48 × 48 dp (Material Design)' },
  { name: 'color.text.muted', type: 'color', required: false, purpose: 'Secondary text: captions, hints, metadata' },
  { name: 'color.surface.raised', type: 'color', required: false, purpose: 'Surfaces above the page: menus, popovers, dialogs' },
  { name: 'typography.display', type: 'typography', required: false, purpose: 'Largest text, such as a hero heading' },
  { name: 'typography.headline', type: 'typography', required: false, purpose: 'Page and section headings' },
  { name: 'typography.title', type: 'typography', required: false, purpose: 'Titles of cards, dialogs and list items' },
  { name: 'typography.label', type: 'typography', required: false, purpose: 'Text of buttons, tabs and form labels' },
  { name: 'typography.eyebrow', type: 'typography', required: false, purpose: 'Short overline text above a heading' },
  { name: 'motion.easing.standard', type: 'cubicBezier', required: false, purpose: 'Default easing curve for transitions' },
  { name: 'color.text.body', type: 'color', required: false, purpose: 'Paragraph text, when it differs from `color.text.default`' },
  { name: 'color.text.link', type: 'color', required: false, purpose: 'Inline link text' },
  { name: 'color.surface.default', type: 'color', required: false, purpose: 'Background of cards and panels on the page' },
  { name: 'color.action.secondary', type: 'color', required: false, purpose: 'Fill of secondary actions' },
  { name: 'color.action.tertiary', type: 'color', required: false, purpose: 'Fill or text of low-emphasis actions' },
  { name: 'color.border.divider', type: 'color', required: false, purpose: 'Lines that separate content' },
  { name: 'color.border.default', type: 'color', required: false, purpose: 'Borders of cards and other surfaces' },
  { name: 'color.status.success', type: 'color', required: false, purpose: 'Success messages and confirmations' },
  { name: 'radius.none', type: 'dimension', required: false, purpose: 'No corner rounding' },
  { name: 'radius.xs', type: 'dimension', required: false, purpose: 'Smallest step of the corner-radius scale' },
  { name: 'radius.sm', type: 'dimension', required: false, purpose: 'Small step of the corner-radius scale' },
  { name: 'radius.md', type: 'dimension', required: false, purpose: 'Medium step of the corner-radius scale' },
  { name: 'radius.lg', type: 'dimension', required: false, purpose: 'Large step of the corner-radius scale' },
  { name: 'radius.xl', type: 'dimension', required: false, purpose: 'Largest step of the corner-radius scale' },
  { name: 'radius.surface', type: 'dimension', required: false, purpose: 'Corner radius of cards, sheets and dialogs' },
  { name: 'space.page.gutter', type: 'dimension', required: false, purpose: 'Horizontal space between the screen edge and page content' },
  { name: 'size.control.height', type: 'dimension', required: false, purpose: 'Height of buttons and single-line fields' },
  { name: 'size.nav.height', type: 'dimension', required: false, purpose: 'Height of the navigation bar' },
  { name: 'focus.ring.width', type: 'dimension', required: false, purpose: 'Thickness of the focus indicator' },
  { name: 'focus.ring.offset', type: 'dimension', required: false, purpose: 'Gap between an element and its focus indicator' },
];

export const STANDARD_GROUPS: readonly StandardGroup[] = [
  { prefix: 'typography.display', type: 'typography', separator: '-', purpose: 'Size variants of `typography.display`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'typography.headline', type: 'typography', separator: '-', purpose: 'Size variants of `typography.headline`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'typography.title', type: 'typography', separator: '-', purpose: 'Size variants of `typography.title`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'typography.body', type: 'typography', separator: '-', purpose: 'Size variants of `typography.body`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'typography.label', type: 'typography', separator: '-', purpose: 'Size variants of `typography.label`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'typography.eyebrow', type: 'typography', separator: '-', purpose: 'Size variants of `typography.eyebrow`, such as `-lg`, `-md`, `-sm`' },
  { prefix: 'space.inline', type: 'dimension', separator: '.', purpose: 'Horizontal gaps between items in a row' },
  { prefix: 'space.stack', type: 'dimension', separator: '.', purpose: 'Vertical gaps between stacked items' },
  { prefix: 'space.inset', type: 'dimension', separator: '.', purpose: 'Padding inside a container' },
  { prefix: 'motion.duration', type: 'duration', separator: '.', purpose: 'Transition durations' },
];

export function standardMatch(
  name: string,
): { kind: 'token'; token: StandardToken } | { kind: 'group'; group: StandardGroup } | null {
  const token = STANDARD_TOKENS.find((t) => t.name === name);
  if (token) return { kind: 'token', token };
  // A member is the prefix, the group's separator, then exactly one segment: [a-z0-9]+ after '-', and after '.'
  // [a-z0-9]+ parts joined by single hyphens (no leading, trailing or doubled '-').
  const group = STANDARD_GROUPS.find((g) => {
    if (!name.startsWith(g.prefix + g.separator)) return false;
    const rest = name.slice(g.prefix.length + 1);
    return (g.separator === '-' ? /^[a-z0-9]+$/ : /^[a-z0-9]+(-[a-z0-9]+)*$/).test(rest);
  });
  return group ? { kind: 'group', group } : null;
}

export function requiredStandardTokens(outputs: Platform[]): StandardToken[] {
  return STANDARD_TOKENS.filter((t) => t.required && (t.platform === undefined || outputs.includes(t.platform)));
}
