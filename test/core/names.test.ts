// Every token name below is a test input.
import { describe, expect, it } from 'vitest';
import { EscapeError } from '../../src/core/escape.js';
import {
  NameCollisionError,
  assertNoCollisions,
  checkDesignMdCollisions,
  designMdName,
  designMdSection,
  isValidTokenName,
  platformNames,
} from '../../src/core/names.js';
import {
  STANDARD_GROUPS,
  STANDARD_TOKENS,
  requiredStandardTokens,
  standardMatch,
} from '../../src/core/standard-tokens.js';

describe('isValidTokenName', () => {
  it('accepts and rejects', () => {
    expect(isValidTokenName('color.text.default')).toBe(true);
    expect(isValidTokenName('space.inline-md')).toBe(true);
    for (const bad of ['Color.x', 'color..x', 'color.', '1color', 'color.text_default']) {
      expect(isValidTokenName(bad)).toBe(false);
    }
  });
});

describe('platformNames', () => {
  it('maps the documented examples', () => {
    expect(platformNames('color.text.default', 'color', 'izzy')).toEqual({
      web: '--izzy-color-text-default', ios: 'Color.ds.textDefault', android: 'DsColor.textDefault',
    });
    expect(platformNames('space.inline.md', 'dimension', 'izzy')).toEqual({
      web: '--izzy-space-inline-md', ios: 'DS.Space.inlineMd', android: 'DsSpace.inlineMd',
    });
    expect(platformNames('typography.body', 'typography', 'izzy')).toEqual({
      web: '--izzy-typography-body', ios: 'Font.ds.body', android: 'DsTypography.body',
    });
    expect(platformNames('radius.2xl', 'dimension', 'izzy')).toEqual({
      web: '--izzy-radius-2xl', ios: 'DS.Radius.radius2xl', android: 'DsRadius.radius2xl',
    });
    expect(platformNames('radius.default', 'dimension', 'izzy')).toEqual({
      web: '--izzy-radius-default', ios: 'DS.Radius.default', android: 'DsRadius.default',
    });
  });
  it('camel-cases hyphenated groups', () => {
    expect(platformNames('letter-spacing.2xl', 'dimension', 'izzy')).toEqual({
      web: '--izzy-letter-spacing-2xl', ios: 'DS.LetterSpacing.letterSpacing2xl', android: 'DsLetterSpacing.letterSpacing2xl',
    });
  });
  it('throws when the type disagrees with the group', () => {
    expect(() => platformNames('color.text.default', 'dimension', 'izzy')).toThrow(/color\.text\.default.*dimension.*color/);
    expect(() => platformNames('typography.body', 'fontFamily', 'izzy')).toThrow();
  });
  it('throws for one segment or an invalid name', () => {
    expect(() => platformNames('brand', 'color', 'izzy')).toThrow();
    expect(() => platformNames('Color.x', 'color', 'izzy')).toThrow();
  });
  it('throws EscapeError for a non-identifier member', () => {
    expect(() => platformNames('space.-', 'dimension', 'izzy')).toThrow(EscapeError);
  });
  it('throws EscapeError for names Swift resolves specially', () => {
    for (const g of ['type', 'protocol', 'self']) {
      expect(() => platformNames(`${g}.x`, 'dimension', 'izzy')).toThrow(EscapeError);
    }
    expect(() => platformNames('space.self', 'dimension', 'izzy')).toThrow(EscapeError);
    expect(() => platformNames('color.init', 'color', 'izzy')).toThrow(EscapeError);
  });
});

describe('collisions', () => {
  it('assertNoCollisions throws the web collision first', () => {
    let err: unknown;
    try {
      assertNoCollisions(
        [{ name: 'color.text.default', type: 'color' }, { name: 'color.text-default', type: 'color' }],
        'izzy',
      );
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NameCollisionError);
    const e = err as NameCollisionError;
    expect(e.names).toEqual(['color.text.default', 'color.text-default']);
    expect(e.platform).toBe('web');
    expect(e.name).toBe('NameCollisionError');
  });
  it('detects an ios collision that web does not see', () => {
    let err: unknown;
    try {
      assertNoCollisions(
        [{ name: 'radius.radius2xl', type: 'dimension' }, { name: 'radius.2xl', type: 'dimension' }],
        'izzy',
      );
    } catch (e) {
      err = e;
    }
    expect((err as NameCollisionError).platform).toBe('ios');
  });
  it('reports design-md when only DESIGN.md collides', () => {
    let err: unknown;
    try {
      assertNoCollisions(
        [{ name: 'color.text-default', type: 'color' }, { name: 'foo.text.default', type: 'color' }],
        'izzy',
      );
    } catch (e) {
      err = e;
    }
    expect((err as NameCollisionError).platform).toBe('design-md');
    expect((err as NameCollisionError).names).toEqual(['color.text-default', 'foo.text.default']);
  });
  // No android-only pair exists: iOS and Android names are both functions of (UpperCamel group, camel member), so any
  // Android clash is also an iOS clash, and iOS is checked first.
  it('reports ios, not android, for a clash both share', () => {
    expect.assertions(1);
    try {
      assertNoCollisions(
        [{ name: 'radius.radius2xl', type: 'dimension' }, { name: 'radius.2xl', type: 'dimension' }],
        'izzy',
      );
    } catch (e) {
      expect((e as NameCollisionError).platform).toBe('ios');
    }
  });
  it('only compares tokens in the same DESIGN.md section', () => {
    expect(() =>
      checkDesignMdCollisions([{ name: 'color.text', type: 'color' }, { name: 'radius.text', type: 'dimension' }]),
    ).not.toThrow();
  });
  // DESIGN.md's components section is keyed `components.<component>.<prop>` (Plan 1 guards it), so two components
  // may share a property name.
  it('skips component-tier tokens', () => {
    expect(() =>
      checkDesignMdCollisions([
        { name: 'button.background', type: 'color', tier: 'component' },
        { name: 'card.background', type: 'color', tier: 'component' },
      ]),
    ).not.toThrow();
    expect(() =>
      checkDesignMdCollisions([
        { name: 'button.primary.background', type: 'color', tier: 'component' },
        { name: 'link.primary.background', type: 'color', tier: 'component' },
      ]),
    ).not.toThrow();
    expect(() =>
      assertNoCollisions(
        [
          { name: 'button.background', type: 'color', tier: 'component' },
          { name: 'card.background', type: 'color', tier: 'component' },
        ],
        'izzy',
      ),
    ).not.toThrow();
    // semantic tokens next to them are still compared
    expect(() =>
      checkDesignMdCollisions([
        { name: 'button.background', type: 'color', tier: 'component' },
        { name: 'color.text.default', type: 'color', tier: 'semantic' },
        { name: 'color.text-default', type: 'color', tier: 'semantic' },
      ]),
    ).toThrow(NameCollisionError);
  });
  it('checkDesignMdCollisions', () => {
    expect(designMdName('color.text.default')).toBe('text-default');
    expect(designMdName('color.text.default')).toBe(designMdName('color.text-default'));
    let err: unknown;
    try {
      checkDesignMdCollisions([{ name: 'color.text.default', type: 'color' }, { name: 'color.text-default', type: 'color' }]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NameCollisionError);
    expect((err as NameCollisionError).platform).toBe('design-md');
    expect(() =>
      checkDesignMdCollisions([
        { name: 'typography.label', type: 'typography' },
        { name: 'letter-spacing.label', type: 'dimension' },
      ]),
    ).not.toThrow();
  });
  it('designMdName throws for one segment', () => {
    expect(() => designMdName('brand')).toThrow();
  });
});

describe('designMdSection', () => {
  it('follows the documented order', () => {
    expect(designMdSection('button.primary.background', 'color', 'component')).toBe('components');
    expect(designMdSection('color.text.default', 'color', 'semantic')).toBe('colors');
    expect(designMdSection('typography.body', 'typography')).toBe('typography');
    expect(designMdSection('radius.control', 'dimension')).toBe('rounded');
    expect(designMdSection('space.inline.md', 'dimension')).toBe('spacing');
    expect(designMdSection('letter-spacing.label', 'dimension')).toBeNull();
  });
});

describe('standard tokens', () => {
  it('has the documented shape', () => {
    expect(STANDARD_TOKENS).toHaveLength(40);
    expect(STANDARD_GROUPS).toHaveLength(10);
    for (const n of [...STANDARD_TOKENS.map((t) => t.name), ...STANDARD_GROUPS.map((g) => g.prefix)]) {
      expect(isValidTokenName(n)).toBe(true);
    }
    const names = STANDARD_TOKENS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    const prefixes = STANDARD_GROUPS.map((g) => g.prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    for (const e of [...STANDARD_TOKENS, ...STANDARD_GROUPS]) expect(e.purpose.length).toBeGreaterThan(0);
    expect(STANDARD_TOKENS.filter((t) => t.required).map((t) => t.name).sort()).toEqual([
      'color.action.primary', 'color.border.control', 'color.focus.ring', 'color.status.error', 'color.surface.page',
      'color.text.default', 'color.text.on-action', 'radius.control', 'size.target.android', 'size.target.ios',
      'size.target.web', 'typography.body',
    ]);
    const withPlatform = STANDARD_TOKENS.filter((t) => t.platform !== undefined);
    expect(withPlatform.map((t) => t.name).sort()).toEqual(['size.target.android', 'size.target.ios', 'size.target.web']);
    for (const t of withPlatform) expect(t.name).toBe(`size.target.${t.platform}`);
  });
  it('pins the vocabulary tables', () => {
    expect(STANDARD_TOKENS.map((t) => [t.name, t.type, t.required, t.platform ?? null])).toEqual([
      ['color.text.default', 'color', true, null],
      ['color.text.on-action', 'color', true, null],
      ['color.surface.page', 'color', true, null],
      ['color.action.primary', 'color', true, null],
      ['color.border.control', 'color', true, null],
      ['color.focus.ring', 'color', true, null],
      ['color.status.error', 'color', true, null],
      ['typography.body', 'typography', true, null],
      ['radius.control', 'dimension', true, null],
      ['size.target.web', 'dimension', true, 'web'],
      ['size.target.ios', 'dimension', true, 'ios'],
      ['size.target.android', 'dimension', true, 'android'],
      ['color.text.muted', 'color', false, null],
      ['color.surface.raised', 'color', false, null],
      ['typography.display', 'typography', false, null],
      ['typography.headline', 'typography', false, null],
      ['typography.title', 'typography', false, null],
      ['typography.label', 'typography', false, null],
      ['typography.eyebrow', 'typography', false, null],
      ['motion.easing.standard', 'cubicBezier', false, null],
      ['color.text.body', 'color', false, null],
      ['color.text.link', 'color', false, null],
      ['color.surface.default', 'color', false, null],
      ['color.action.secondary', 'color', false, null],
      ['color.action.tertiary', 'color', false, null],
      ['color.border.divider', 'color', false, null],
      ['color.border.default', 'color', false, null],
      ['color.status.success', 'color', false, null],
      ['radius.none', 'dimension', false, null],
      ['radius.xs', 'dimension', false, null],
      ['radius.sm', 'dimension', false, null],
      ['radius.md', 'dimension', false, null],
      ['radius.lg', 'dimension', false, null],
      ['radius.xl', 'dimension', false, null],
      ['radius.surface', 'dimension', false, null],
      ['space.page.gutter', 'dimension', false, null],
      ['size.control.height', 'dimension', false, null],
      ['size.nav.height', 'dimension', false, null],
      ['focus.ring.width', 'dimension', false, null],
      ['focus.ring.offset', 'dimension', false, null],
    ]);
    expect(STANDARD_GROUPS.map((g) => [g.prefix, g.type, g.separator])).toEqual([
      ['typography.display', 'typography', '-'],
      ['typography.headline', 'typography', '-'],
      ['typography.title', 'typography', '-'],
      ['typography.body', 'typography', '-'],
      ['typography.label', 'typography', '-'],
      ['typography.eyebrow', 'typography', '-'],
      ['space.inline', 'dimension', '.'],
      ['space.stack', 'dimension', '.'],
      ['space.inset', 'dimension', '.'],
      ['motion.duration', 'duration', '.'],
    ]);
    for (const g of STANDARD_GROUPS.filter((x) => x.separator === '-')) {
      expect(g.purpose).toBe(`Size variants of \`${g.prefix}\`, such as \`-lg\`, \`-md\`, \`-sm\``);
    }
  });
  it('every standard token has valid platform names', () => {
    for (const t of STANDARD_TOKENS) expect(() => platformNames(t.name, t.type, 'izzy')).not.toThrow();
  });
  it('a hyphenated typography variant keeps the platform names and sits beside its default', () => {
    expect(platformNames('typography.body-lg', 'typography', 'izzy')).toEqual({
      web: '--izzy-typography-body-lg', ios: 'Font.ds.bodyLg', android: 'DsTypography.bodyLg',
    });
    expect(designMdName('typography.body-lg')).toBe('body-lg');
    expect(() =>
      assertNoCollisions(
        ['typography.body', 'typography.body-lg', 'typography.body-md', 'typography.body-sm'].map((name) => ({ name, type: 'typography' as const })),
        'izzy',
      ),
    ).not.toThrow();
  });
  it('requiredStandardTokens', () => {
    const none = requiredStandardTokens([]).map((t) => t.name);
    expect(none).toHaveLength(9);
    expect(none.some((n) => n.startsWith('size.target.'))).toBe(false);
    expect(requiredStandardTokens(['web']).map((t) => t.name)).toEqual([...none, 'size.target.web']);
    expect(requiredStandardTokens(['web', 'ios', 'android'])).toHaveLength(12);
  });
  it('standardMatch', () => {
    const group = (prefix: string) => ({ kind: 'group', group: STANDARD_GROUPS.find((g) => g.prefix === prefix) });
    expect(standardMatch('space.inline.md')).toEqual(group('space.inline'));
    expect(standardMatch('space.inline.md-x')).toEqual(group('space.inline'));
    expect(standardMatch('motion.duration.fast')).toEqual(group('motion.duration'));
    expect(standardMatch('space.inline.md.x')).toBeNull();
    expect(standardMatch('space.inline-md')).toBeNull();
    expect(standardMatch('space.inline.')).toBeNull();
    // a '.' group member is [a-z0-9]+ joined by single hyphens: no leading, trailing or doubled '-'
    expect(standardMatch('space.inline.md-x-2')).toEqual(group('space.inline'));
    for (const bad of ['space.inline.-', 'space.inline.md-', 'space.inline.-md', 'space.inline.md--x', 'motion.duration.-'])
      expect(standardMatch(bad), bad).toBeNull();
    expect(standardMatch('typography.body')).toEqual({ kind: 'token', token: STANDARD_TOKENS.find((t) => t.name === 'typography.body') });
    // typography size variants are hyphenated siblings of the required default (typography.body-lg)
    expect(standardMatch('typography.body-lg')).toEqual(group('typography.body'));
    expect(standardMatch('typography.eyebrow-sm')).toEqual(group('typography.eyebrow'));
    expect(standardMatch('typography.body.lg')).toBeNull();
    expect(standardMatch('typography.body-lg-x')).toBeNull();
    expect(standardMatch('typography.body-')).toBeNull();
    expect(standardMatch('typography.body-lg.x')).toBeNull();
    expect(standardMatch('typography.bodylg')).toBeNull();
  });
});
