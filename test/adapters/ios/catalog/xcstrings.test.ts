import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogError, catalogDiff, parseXcstrings, staleKeys, untranslated } from '../../../../src/adapters/ios/catalog/xcstrings.js';

// Test inputs in test/fixtures/ios/catalogs/ (README.md there says how each was made).
const FIXTURES = path.resolve('test/fixtures/ios/catalogs');
const read = (name: string) => readFileSync(path.join(FIXTURES, name), 'utf8');
const cases = () => parseXcstrings(read('cases.xcstrings'), 'cases.xcstrings');
const gapsOf = (key: string) => untranslated(cases(), ['en', 'fr'], 'en').filter((g) => g.key === key);

describe('parseXcstrings', () => {
  it('reads a catalog xcstringstool wrote', () => {
    const c = parseXcstrings(read('synced.xcstrings'), 'Localizable.xcstrings');
    expect(c.sourceLanguage).toBe('en');
    expect(c.version).toBe('1.1');
    expect(Object.keys(c.strings).sort()).toEqual(['items.count %lld', 'services.title']);
  });

  it.each([
    ['not JSON', '{'],
    ['no strings', '{"sourceLanguage":"en","version":"1.1"}'],
    ['strings not an object', '{"sourceLanguage":"en","strings":[],"version":"1.1"}'],
    ['an entry not an object', '{"sourceLanguage":"en","strings":{"a":1},"version":"1.1"}'],
  ])('throws CatalogError naming the file for %s', (_name, text) => {
    let err: unknown;
    try {
      parseXcstrings(text, 'ios/App/Localizable.xcstrings');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CatalogError);
    expect((err as CatalogError).file).toBe('ios/App/Localizable.xcstrings');
    expect((err as Error).message).toContain('ios/App/Localizable.xcstrings');
  });
});

describe('untranslated', () => {
  it('fr is missing', () => {
    expect(gapsOf('missing.fr')).toEqual([{ key: 'missing.fr', locale: 'fr', path: 'localizations.fr' }]);
  });

  it('fr is needs_review', () => {
    expect(gapsOf('review.fr')).toEqual([{ key: 'review.fr', locale: 'fr', path: 'localizations.fr.stringUnit' }]);
  });

  it('fr plural lacks other', () => {
    expect(gapsOf('items.count %lld')).toEqual([{ key: 'items.count %lld', locale: 'fr', path: 'localizations.fr.variations.plural.other' }]);
  });

  it('an fr device variation is new', () => {
    expect(gapsOf('device.greeting')).toEqual([{ key: 'device.greeting', locale: 'fr', path: 'localizations.fr.variations.device.iphone.stringUnit' }]);
  });

  it('a substitution variation that is new', () => {
    expect(gapsOf('substitution.key')).toEqual([
      { key: 'substitution.key', locale: 'fr', path: 'localizations.fr.substitutions.files.variations.plural.other.stringUnit' },
    ]);
  });

  it('an en-less extracted key passes', () => {
    expect(gapsOf('extracted.only')).toEqual([]);
  });

  it('the source locale counts as translated, even with the "new" state xcstringstool gives it', () => {
    expect(gapsOf('missing.fr').filter((g) => g.locale === 'en')).toEqual([]);
    const synced = parseXcstrings(read('synced.xcstrings'), 'Localizable.xcstrings');
    expect(untranslated(synced, ['en'], 'en')).toEqual([]);
  });

  it('shouldTranslate: false is exempt', () => {
    expect(gapsOf('brand.name')).toEqual([]);
  });

  it('a manual key without fr is a gap', () => {
    expect(gapsOf('manual.key')).toEqual([{ key: 'manual.key', locale: 'fr', path: 'localizations.fr' }]);
  });

  it('a fully translated key passes', () => {
    expect(gapsOf('ok.key')).toEqual([]);
  });
});

describe('staleKeys', () => {
  it('returns the stale key and not the manual one', () => {
    expect(staleKeys(cases())).toEqual(['stale.key']);
  });
});

describe('catalogDiff', () => {
  const base = { sourceLanguage: 'en', version: '1.1', strings: { a: { extractionState: 'manual' }, b: { shouldTranslate: false }, c: {} } };
  it('ignores key order and whitespace', () => {
    const reordered = parseXcstrings(JSON.stringify({ version: '1.1', strings: { c: {}, b: { shouldTranslate: false }, a: { extractionState: 'manual' } }, sourceLanguage: 'en' }, null, 4), 'x');
    expect(catalogDiff(base, reordered)).toEqual([]);
    expect(catalogDiff(cases(), parseXcstrings(JSON.stringify(cases()), 'x'))).toEqual([]);
  });

  it('names a changed key, an added key and a removed key', () => {
    const synced = { ...base, strings: { a: { extractionState: 'stale' }, b: { shouldTranslate: false }, d: {} } };
    expect(catalogDiff(base, synced)).toEqual(['a', 'c', 'd']);
  });
});
