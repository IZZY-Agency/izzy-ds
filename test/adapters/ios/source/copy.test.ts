import { describe, expect, it } from 'vitest';
import { catalogCopyFindings, iosCopyUnits } from '../../../../src/adapters/ios/source/copy.js';
import { runIosSource } from '../../../../src/adapters/ios/source/run-source.js';
import { ctx, deps, isChecker, isSwiftLint, repo, tools } from './support.js';

const SMILE = '\u{1F600}';
const TRANSLATIONS = ['ios/**/*.xcstrings', 'ios/**/*.strings'];

// test input: a catalog in Xcode's own layout (two-space indent, " : "), with every place a string can sit
const catalog = (nl = '\n') => [
  '{',
  '  "sourceLanguage" : "en",',
  '  "strings" : {',
  '    "Plural" : {',
  '      "localizations" : {',
  '        "fr" : {',
  '          "variations" : {',
  '            "plural" : {',
  '              "one" : { "stringUnit" : { "state" : "translated", "value" : "un" } },',
  `              "other" : { "stringUnit" : { "state" : "translated", "value" : "plusieurs ${SMILE}" } }`,
  '            }',
  '          }',
  '        }',
  '      }',
  '    },',
  '    "Device" : {',
  '      "localizations" : {',
  '        "fr" : {',
  '          "variations" : {',
  '            "device" : {',
  `              "iphone" : { "stringUnit" : { "state" : "translated", "value" : "iPhone ${SMILE}" } }`,
  '            }',
  '          }',
  '        }',
  '      }',
  '    },',
  '    "Sub" : {',
  '      "localizations" : {',
  '        "fr" : {',
  '          "stringUnit" : { "state" : "translated", "value" : "%#@n@" },',
  '          "substitutions" : {',
  '            "n" : { "variations" : { "plural" : {',
  `              "other" : { "stringUnit" : { "state" : "translated", "value" : "%lld ${SMILE}" } }`,
  '            } } }',
  '          }',
  '        }',
  '      }',
  '    },',
  '    "Welcome!" : {',
  '      "extractionState" : "extracted_with_value"',
  '    },',
  `    "Brand ${SMILE}" : {`,
  '      "shouldTranslate" : false',
  '    }',
  '  },',
  '  "version" : "1.0"',
  '}',
  '',
].join(nl);

describe('iosCopyUnits', () => {
  it('reads every place a string sits, the source key as its own value, and skips shouldTranslate: false', async () => {
    const root = await repo({ 'ios/App/Localizable.xcstrings': catalog() });
    const { units: [u] } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS }));
    expect(u).toMatchObject({ unit: 'ios:source:copy:ios/App/Localizable.xcstrings', outcome: 'fail', scope: 'ios', stage: 'source' });
    expect(u!.findings.map((f) => [f.rule, f.symbol, f.line, f.snippet])).toEqual([
      ['ios/copy-emoji', 'Plural', 10, `plusieurs ${SMILE}`],
      ['ios/copy-emoji', 'Device', 21, `iPhone ${SMILE}`],
      ['ios/copy-emoji', 'Sub', 33, `%lld ${SMILE}`],
      ['ios/copy-exclamation', 'Welcome!', 39, 'Welcome!'],
    ]);
    expect(u!.findings[0]!.message).toContain('"Plural" (fr)');
    expect(u!.findings[3]!.message).toContain('"Welcome!" (en)');
    expect(u!.findings.every((f) => f.file === 'ios/App/Localizable.xcstrings')).toBe(true);
  });

  it('gives each finding its own line with \\r\\n line breaks', async () => {
    const root = await repo({ 'ios/App/Localizable.xcstrings': catalog('\r\n') });
    const { units: [u] } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS }));
    expect(u!.findings.map((f) => f.line)).toEqual([10, 21, 33, 39]);
  });

  it('a full run reads a catalog no source glob matches, and never a .strings file', async () => {
    const root = await repo({ 'Resources/fr.lproj/Other.xcstrings': catalog(), 'ios/fr.lproj/Old.strings': '"a" = "b!";' });
    const { units } = await iosCopyUnits(ctx(root, { translations: ['**/*.xcstrings', '**/*.strings'], source: ['ios/**/*.swift'] }));
    expect(units.map((u) => u.unit)).toEqual(['ios:source:copy:Resources/fr.lproj/Other.xcstrings']);
  });

  it('with scope.files naming one of two catalogs, only that one runs', async () => {
    const root = await repo({ 'ios/A.xcstrings': catalog(), 'ios/B.xcstrings': catalog() });
    const { units } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS, scope: { all: false, files: ['ios/B.xcstrings', 'ios/Gone.xcstrings'], components: [] } }));
    expect(units.map((u) => u.unit)).toEqual(['ios:source:copy:ios/B.xcstrings']);
  });

  it('a catalog parseXcstrings rejects is one error unit with that id', async () => {
    const root = await repo({ 'ios/Bad.xcstrings': '{"strings":{}}', 'ios/Broken.xcstrings': '{', 'ios/Clean.xcstrings': '{"sourceLanguage":"en","strings":{"Hello":{}},"version":"1.0"}' });
    const { units } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS }));
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['ios:source:copy:ios/Bad.xcstrings', 'error'], ['ios:source:copy:ios/Broken.xcstrings', 'error'], ['ios:source:copy:ios/Clean.xcstrings', 'pass'],
    ]);
    expect(units[0]!.detail).toContain('sourceLanguage');
  });

  it('runs at edit inside runIosSource, where only SwiftLint and the checker are spawned', async () => {
    const root = await repo({ 'ios/App/Localizable.xcstrings': catalog(), 'ios/App/A.swift': '// test input\n' });
    const { exec, calls } = tools();
    const units = await runIosSource(ctx(root, { tier: 'edit', translations: TRANSLATIONS }), deps(exec));
    expect(units.map((u) => u.unit)).toEqual(['ios:source:copy:ios/App/Localizable.xcstrings', 'ios:source:ios/App/A.swift']);
    expect(calls.every((c) => isSwiftLint(c) || isChecker(c))).toBe(true);
  });
});

describe('review codex-1 (V15, V16)', () => {
  it('a stringUnit whose value is not a string is an error naming the catalog, key and locale', async () => {
    const root = await repo({ 'ios/App/Localizable.xcstrings': '{"sourceLanguage":"en","strings":{"Hello":{"localizations":{"fr":{"stringUnit":{"state":"translated","value":12}}}}},"version":"1.0"}' });
    const { units: [u] } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS }));
    expect(u).toMatchObject({ unit: 'ios:source:copy:ios/App/Localizable.xcstrings', outcome: 'error' });
    expect(u!.detail).toContain('ios/App/Localizable.xcstrings');
    expect(u!.detail).toContain('"Hello" (fr)');
    expect(u!.detail).toContain('stringUnit without a string value');
  });

  // review codex-2, W11: a stringUnit always holds a string `value` (every one in the catalogs Xcode 27.0 and
  // `xcstringstool sync` wrote, PR #95's fixtures: 17 of 17); one without is malformed, never skipped
  const unitOf = (fr: string, en = '') => `{"sourceLanguage":"en","strings":{"Hello":{"localizations":{${en}"fr":{"stringUnit":${fr}}}}},"version":"1.0"}`;
  for (const [what, text] of [
    ['a translated unit with no value', unitOf('{"state":"translated"}')],
    ['a unit that is not an object', unitOf('"bonjour"')],
    ['a source unit with no value (no fallback to the key)', unitOf('{"state":"translated","value":"Bonjour"}', '"en":{"stringUnit":{"state":"translated"}},')],
  ] as const) {
    it(`${what} is an error naming the catalog, key and locale (W11)`, async () => {
      const root = await repo({ 'ios/App/Localizable.xcstrings': text }); // test input
      const { units: [u] } = await iosCopyUnits(ctx(root, { translations: TRANSLATIONS }));
      expect(u).toMatchObject({ unit: 'ios:source:copy:ios/App/Localizable.xcstrings', outcome: 'error' });
      expect(u!.detail).toContain('ios/App/Localizable.xcstrings');
      expect(u!.detail).toMatch(/"Hello" \((fr|en)\)/);
      expect(u!.detail).toContain('stringUnit');
    });
  }

  it('an entry with no source unit still counts its key as the source text (W11 keeps the fallback)', () => {
    const text = '{"sourceLanguage":"en","strings":{"Hi!":{"localizations":{"fr":{"stringUnit":{"state":"translated","value":"Salut"}}}}},"version":"1.0"}'; // test input
    expect(catalogCopyFindings(text, 'ios/App/L.xcstrings').map((f) => [f.symbol, f.snippet])).toEqual([['Hi!', 'Hi!']]);
  });

  it("an implicit source key's finding points at the key's line, an escaped key beside one with the same prefix", () => {
    const text = [ // test input: Xcode's layout with each entry object on the line after its key
      '{', '  "sourceLanguage" : "en",', '  "strings" : {',
      '    "Welcome" :', '    {', '    },',
      '    "Welcome\\u0021" :', '    {', '    }',
      '  },', '  "version" : "1.0"', '}', '',
    ].join('\n');
    const findings = catalogCopyFindings(text, 'ios/App/L.xcstrings');
    expect(findings.map((f) => [f.symbol, f.line])).toEqual([['Welcome!', 7]]);
  });
});

