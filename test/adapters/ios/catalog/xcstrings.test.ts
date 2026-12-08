import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CatalogError, catalogDiff, parseXcstrings, sourceLanguageMismatch, staleKeys, untranslated } from '../../../../src/adapters/ios/catalog/xcstrings.js';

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

// Test inputs built in the test: catalogs in the format above, keys and French strings invented for the cases.
const one = (entry: unknown, sourceLanguage = 'en') => parseXcstrings(JSON.stringify({ sourceLanguage, strings: { k: entry }, version: '1.1' }), 'x');
const unit = (value: string, state = 'translated') => ({ stringUnit: { state, value } });

describe('untranslated: required branches, recursively (I03)', () => {
  it('a source substitution with plural variations needs its fr branch, even under a translated parent', () => {
    const c = one({
      localizations: {
        en: { ...unit('%#@files@'), substitutions: { files: { argNum: 1, formatSpecifier: 'lld', variations: { plural: { one: unit('%arg file'), other: unit('%arg files') } } } } },
        fr: unit('%#@files@'),
      },
    });
    expect(untranslated(c, ['en', 'fr'], 'en')).toEqual([{ key: 'k', locale: 'fr', path: 'localizations.fr.substitutions.files' }]);
  });

  it('a substitution present in fr without its plural other names that path', () => {
    const c = one({
      localizations: {
        en: { ...unit('%#@files@'), substitutions: { files: { variations: { plural: { other: unit('%arg files') } } } } },
        fr: { ...unit('%#@files@'), substitutions: { files: { variations: { plural: { one: unit('%arg fichier') } } } } },
      },
    });
    expect(untranslated(c, ['en', 'fr'], 'en')).toEqual([{ key: 'k', locale: 'fr', path: 'localizations.fr.substitutions.files.variations.plural.other' }]);
  });

  it('an empty required device branch fails even when a sibling is translated', () => {
    const c = one({
      localizations: {
        en: { variations: { device: { iphone: unit('Tap'), other: unit('Click') } } },
        fr: { variations: { device: { iphone: {}, other: unit('Cliquez') } } },
      },
    });
    expect(untranslated(c, ['en', 'fr'], 'en')).toEqual([{ key: 'k', locale: 'fr', path: 'localizations.fr.variations.device.iphone' }]);
  });

  it('a device variation nested in a plural branch is required at its path', () => {
    const c = one({
      localizations: {
        en: { variations: { plural: { other: { variations: { device: { mac: unit('a'), other: unit('b') } } } } } },
        fr: { variations: { plural: { other: { variations: { device: { other: unit('b') } } } } } },
      },
    });
    expect(untranslated(c, ['en', 'fr'], 'en')).toEqual([{ key: 'k', locale: 'fr', path: 'localizations.fr.variations.plural.other.variations.device.mac' }]);
  });

  it('fr may vary by plural where the source does not, and needs no source-only plural category', () => {
    const c = one({
      localizations: {
        en: { variations: { plural: { one: unit('a'), other: unit('b') } } },
        fr: { variations: { plural: { one: unit('a'), many: unit('c'), other: unit('b') } } },
        de: { variations: { plural: { other: unit('b') } } },
      },
    });
    expect(untranslated(c, ['en', 'fr', 'de'], 'en')).toEqual([]);
    expect(untranslated(one({ localizations: { en: unit('a'), fr: { variations: { plural: { one: unit('a'), other: unit('b') } } } } }), ['en', 'fr'], 'en')).toEqual([]);
  });
});

describe('locales (I23)', () => {
  it('compares locale identifiers case-insensitively and names the configured spelling', () => {
    const c = one({ localizations: { en: unit('a'), 'pt-BR': unit('b') } });
    expect(untranslated(c, ['en', 'pt-br'], 'en')).toEqual([]);
    expect(untranslated(one({ localizations: { EN: unit('a') } }), ['en', 'pt-br'], 'en')).toEqual([{ key: 'k', locale: 'pt-br', path: 'localizations.pt-br' }]);
  });

  it('sourceLanguageMismatch reports a catalog whose source language is not the configured one', () => {
    expect(sourceLanguageMismatch(one({}, 'fr'), 'en')).toBe('fr');
    expect(sourceLanguageMismatch(one({}, 'en-GB'), 'en-gb')).toBeUndefined();
  });
});

describe('nesting bound (I22)', () => {
  it('a catalog nested deeper than the bound is a CatalogError naming the file', () => {
    // Built as text: JSON.stringify itself recurses and would overflow first.
    const deep = `${'{"variations":{"plural":{"other":'.repeat(5000)}{"stringUnit":{"state":"translated","value":"x"}}${'}}}'.repeat(5000)}`;
    let err: unknown;
    try {
      parseXcstrings(`{"sourceLanguage":"en","strings":{"k":{"localizations":{"fr":${deep}}}},"version":"1.1"}`, 'ios/Deep.xcstrings');
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CatalogError);
    expect((err as Error).message).toMatch(/^ios\/Deep\.xcstrings: .*nested/);
  });
});
