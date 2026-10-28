import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { toolPathToRepo } from '../../../src/adapters/android/paths.js';
import {
  decodeIzzySuffix,
  findingRuleId,
  parseDetektSarif,
  parseLintXml,
} from '../../../src/adapters/android/reports.js';

// The report fixtures are test inputs shaped like the tools' documented formats
// (SARIF 2.1.0 for detekt, Android Lint XML format 6); they are not captured runs.
const fixture = (name: string): string =>
  readFileSync(new URL(`../../fixtures/android/reports/${name}`, import.meta.url), 'utf8');

const ROOT = '/var/folders/x/repo';
const REAL = '/private/var/folders/x/repo';

describe('toolPathToRepo', () => {
  it('maps file URIs under the realpath root', () => {
    expect(toolPathToRepo(ROOT, REAL, 'file:///private/var/folders/x/repo/app/src/A.kt')).toBe('app/src/A.kt');
  });
  it('maps absolute paths under either root form', () => {
    expect(toolPathToRepo(ROOT, REAL, `${ROOT}/app/A.kt`)).toBe('app/A.kt');
    expect(toolPathToRepo(ROOT, REAL, `${REAL}/app/A.kt`)).toBe('app/A.kt');
  });
  it('keeps relative paths', () => {
    expect(toolPathToRepo(ROOT, REAL, 'app/src/A.kt')).toBe('app/src/A.kt');
    expect(toolPathToRepo(ROOT, REAL, './app/src/A.kt')).toBe('app/src/A.kt');
  });
  it('handles Windows paths', () => {
    expect(toolPathToRepo('C:\\repo', 'C:\\repo', 'C:\\repo\\app\\A.kt')).toBe('app/A.kt');
    expect(toolPathToRepo('C:\\repo', 'C:\\repo', 'file:///C:/repo/app/A.kt')).toBe('app/A.kt');
  });
  it('decodes percent-encoded URIs', () => {
    expect(toolPathToRepo(ROOT, REAL, `file://${REAL}/app/My%20File.kt`)).toBe('app/My File.kt');
  });
  it('returns null outside the root', () => {
    expect(toolPathToRepo(ROOT, REAL, '/etc/x.kt')).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, '../x.kt')).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, `${ROOT}-other/x.kt`)).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, 'file:///etc/x.kt')).toBeNull();
  });
  it('rejects file: URIs with a foreign authority', () => {
    expect(toolPathToRepo(ROOT, REAL, `file://host${REAL}/app/A.kt`)).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, `file://localhostfoo${REAL}/app/A.kt`)).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, `file://localhost${REAL}/app/A.kt`)).toBe('app/A.kt');
    // the authority is REAL's first segment, so the path alone would land inside the root
    expect(toolPathToRepo(ROOT, REAL, `file:/${REAL}/app/A.kt`)).toBeNull();
    expect(toolPathToRepo(ROOT, REAL, `file:${REAL}/app/A.kt`)).toBe('app/A.kt');
  });
  it('strips fragments and queries from URIs', () => {
    expect(toolPathToRepo(ROOT, REAL, `file://${REAL}/app/A.kt#L3`)).toBe('app/A.kt');
    expect(toolPathToRepo(ROOT, REAL, `file://${REAL}/app/A.kt?x=1`)).toBe('app/A.kt');
  });
  it('decodes relative values only as URIs', () => {
    expect(toolPathToRepo(ROOT, REAL, 'app/My%20File.kt', { uri: true })).toBe('app/My File.kt');
    expect(toolPathToRepo(ROOT, REAL, 'app/My%20File.kt')).toBe('app/My%20File.kt');
    expect(toolPathToRepo(ROOT, REAL, 'app/A#1.kt')).toBe('app/A#1.kt');
  });
});

describe('decodeIzzySuffix', () => {
  it('omits symbol when the Kotlin rules omit it (contract with Stream B)', () => {
    const decoded = decodeIzzySuffix('msg [izzy-ds:snippet=Modifier.padding%2813.dp%29]');
    expect(decoded).toEqual({ message: 'msg', snippet: 'Modifier.padding(13.dp)' });
    expect('symbol' in decoded).toBe(false);
  });
  it('decodes symbol and snippet', () => {
    expect(
      decodeIzzySuffix('Use a registry token [izzy-ds:symbol=ServicesScreen;snippet=Modifier.padding%2813.dp%29]'),
    ).toEqual({ message: 'Use a registry token', symbol: 'ServicesScreen', snippet: 'Modifier.padding(13.dp)' });
  });
  it('decodes UTF-8 bytes', () => {
    expect(decodeIzzySuffix('m [izzy-ds:snippet=%C3%A9]')).toEqual({ message: 'm', snippet: 'é' });
  });
  it('leaves messages without a suffix alone', () => {
    expect(decodeIzzySuffix('plain')).toEqual({ message: 'plain' });
  });
});

describe('parseDetektSarif', () => {
  for (const name of ['detekt-v1.sarif', 'detekt-v2.sarif']) {
    it(`parses ${name}`, () => {
      const parsed = parseDetektSarif(fixture(name), ROOT, REAL);
      expect(parsed.findings.map(findingRuleId)).toEqual([
        'android/ds-token-use',
        'android/compose-rules.ModifierMissing',
      ]);
      expect(parsed.outsideRoot).toHaveLength(1);
      expect(parsed.findings[0]).toMatchObject({
        tool: 'detekt',
        ruleId: 'IzzyDs.DsTokenUse',
        file: 'app/src/A.kt',
        line: 14,
        column: 9,
        message: 'Use a registry token',
        symbol: 'ServicesScreen',
        snippet: 'Modifier.padding(13.dp)',
      });
    });
  }

  it('returns DsUnparsableSource like any result, and findingRuleId throws for it', () => {
    const parsed = parseDetektSarif(fixture('detekt-v1-unparsable.sarif'), ROOT, REAL);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]?.ruleId).toBe('IzzyDs.DsUnparsableSource');
    expect(parsed.findings[0]?.file).toBe('app/src/Modern.kt');
    expect(() => findingRuleId(parsed.findings[0]!)).toThrow();
  });

  it('decodes a relative percent-encoded uri (v2 form)', () => {
    const sarif = fixture('detekt-v2.sarif').replace('app/src/A.kt', 'app/src/My%20A.kt#L3');
    expect(parseDetektSarif(sarif, ROOT, REAL).findings[0]?.file).toBe('app/src/My A.kt');
  });

  it('reports a result without a location instead of skipping it', () => {
    // test input
    const sarif = JSON.stringify({
      version: '2.1.0',
      runs: [{ results: [{ ruleId: 'detekt.IzzyDs.DsRawValue', message: { text: 'no place' } }] }],
    });
    const parsed = parseDetektSarif(sarif, ROOT, REAL);
    expect(parsed.findings).toEqual([]);
    expect(parsed.outsideRoot).toEqual(['IzzyDs.DsRawValue: no place (no location)']);
  });

  it('drops stray non-izzy rules', () => {
    // test input
    const sarif = JSON.stringify({
      version: '2.1.0',
      runs: [
        {
          results: [
            {
              ruleId: 'detekt.style.MagicNumber',
              message: { text: 'x' },
              locations: [{ physicalLocation: { artifactLocation: { uri: 'app/A.kt' } } }],
            },
          ],
        },
      ],
    });
    expect(parseDetektSarif(sarif, ROOT, REAL)).toEqual({ findings: [], outsideRoot: [] });
  });

  it('maps the other IzzyDs rules', () => {
    const f = (ruleId: string) => ({ tool: 'detekt' as const, ruleId, file: 'a', message: '' });
    expect(findingRuleId(f('IzzyDs.DsRawValue'))).toBe('android/ds-raw-value');
    expect(findingRuleId(f('IzzyDs.DsHardcodedText'))).toBe('android/ds-hardcoded-text');
  });

  it('rejects invalid JSON and non-SARIF documents', () => {
    expect(() => parseDetektSarif('not json', ROOT, REAL)).toThrow();
    expect(() => parseDetektSarif('{"version":"2.1.0"}', ROOT, REAL)).toThrow();
  });
});

describe('parseLintXml', () => {
  it('parses issues and flags an applied baseline', () => {
    const parsed = parseLintXml(fixture('lint-results.xml'), ROOT, REAL);
    expect(parsed.findings.map(findingRuleId)).toEqual(['android/lint.HardcodedText']);
    expect(parsed.findings[0]).toMatchObject({
      tool: 'lint',
      file: 'app/src/main/res/layout/a.xml',
      line: 12,
      column: 9,
    });
    expect(parsed.baselineApplied).toBe(true);
    expect(parsed.outsideRoot).toHaveLength(1);
  });

  it('reports no baseline when none was applied', () => {
    const xml = '<issues format="6" by="lint 9.4.1"></issues>';
    expect(parseLintXml(xml, ROOT, REAL)).toEqual({ findings: [], outsideRoot: [], baselineApplied: false });
  });

  it('handles a single issue with a single location', () => {
    const xml = `<issues format="6"><issue id="X" severity="Error" message="m"><location file="app/a.xml" line="1"/></issue></issues>`;
    const parsed = parseLintXml(xml, ROOT, REAL);
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]?.column).toBeUndefined();
  });
});
