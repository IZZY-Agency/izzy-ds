import { describe, expect, it } from 'vitest';
import { IOS_EMITTED_TYPES, IosTokenError, foldForIos } from '../../../../src/adapters/ios/tokens/fold.js';
import { foldSet, foldTokens, makeSet, px, t } from './sets.js';

// Every set below is a labelled test input (./sets.ts).
const errorOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
};

describe('foldForIos', () => {
  it('emits only color, dimension, number, duration and typography', () => {
    expect(IOS_EMITTED_TYPES).toEqual(['color', 'dimension', 'number', 'duration', 'typography']);
  });

  it('drops the primitive', () => {
    const fold = foldForIos(foldSet(), 'fixture-a', 'fx');
    expect(fold.tokens.map((x) => x.name)).not.toContain('palette.neutral.950');
    expect(fold.tokens.map((x) => x.name)).toEqual(['color.text.default', 'space.default', 'space.inline.md', 'typography.body.md']);
    expect(fold.appearances).toEqual(['light', 'dark', 'high-contrast']);
    expect(fold.brand).toBe('fixture-a');
  });

  it('folds a colour per appearance and a constant once', () => {
    const fold = foldForIos(foldSet(), 'fixture-a', 'fx');
    const ink = fold.tokens.find((x) => x.name === 'color.text.default')!;
    expect(Object.keys(ink.values)).toEqual(['light', 'dark', 'high-contrast']);
    expect(ink.swift).toBe('Color.ds.textDefault');
    const space = fold.tokens.find((x) => x.name === 'space.default')!;
    expect(space.swift).toBe('DS.Space.default');
    expect(space.values).toEqual({ light: px(12) });
  });

  it('names the appearance an Asset Catalog cannot express', () => {
    const err = errorOf(() => foldForIos(makeSet(['fixture-a'], ['light', 'sepia']), 'fixture-a', 'fx'));
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as Error).message).toContain('sepia');
  });

  it('a dimension that differs between light and dark is an error naming the token', () => {
    const set = makeSet(['fixture-a'], ['light', 'dark'], (p) => foldTokens(p, [t('space.stack.lg', 'dimension', 'semantic', px(p.appearance === 'dark' ? 20 : 24))]));
    const err = errorOf(() => foldForIos(set, 'fixture-a', 'fx'));
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as IosTokenError).token).toBe('space.stack.lg');
    expect((err as Error).message).toContain('space.stack.lg');
  });

  it('lists lineHeight and letterSpacing of a typography token as not projected', () => {
    const fold = foldForIos(foldSet(), 'fixture-a', 'fx');
    const body = fold.notProjected.filter((n) => n.token === 'typography.body.md').map((n) => n.reason);
    expect(body.some((r) => r.startsWith('lineHeight'))).toBe(true);
    expect(body.some((r) => r.startsWith('letterSpacing'))).toBe(true);
  });

  it('prefixes a segment that starts with a digit with its group name', () => {
    const fold = foldForIos(foldSet([t('radius.2xl', 'dimension', 'semantic', px(24))]), 'fixture-a', 'fx');
    expect(fold.tokens.find((x) => x.name === 'radius.2xl')!.swift).toBe('DS.Radius.radius2xl');
  });

  it('lists a type with no iOS mapping as not projected', () => {
    const shadow = t('shadow.raised', 'shadow', 'semantic', { color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.2 }, offsetX: px(0), offsetY: px(2), blur: px(4), spread: px(0) });
    const fold = foldForIos(foldSet([shadow]), 'fixture-a', 'fx');
    expect(fold.tokens.map((x) => x.name)).not.toContain('shadow.raised');
    expect(fold.notProjected).toContainEqual({ token: 'shadow.raised', reason: 'no iOS v1 mapping' });
  });

  it('rethrows a name that cannot become a Swift symbol as IosTokenError naming the token', () => {
    const err = errorOf(() => foldForIos(foldSet([t('space.init', 'dimension', 'semantic', px(4))]), 'fixture-a', 'fx'));
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as IosTokenError).token).toBe('space.init');
  });

  it('a brand not in the set is an error', () => {
    expect(errorOf(() => foldForIos(foldSet(), 'fixture-z', 'fx'))).toBeInstanceOf(IosTokenError);
  });
});
