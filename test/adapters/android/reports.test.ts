import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { reportedToAbsolute, resolveToolPath } from '../../../src/adapters/android/paths.js';
import {
  decodeIzzySuffix,
  findingRuleId,
  locateSarifResults,
  parseDetektSarif,
  parseLintXml,
} from '../../../src/adapters/android/reports.js';
import { fingerprintAll } from '../../../src/check/baseline.js';
import type { Finding } from '../../../src/core/types.js';
import { tempDir } from '../../helpers/temp.js';

// Real reports: written by detekt-cli 1.23.8 and 2.0.0-alpha.6 on real/repo (real/README.md: the commands, and the one
// substitution, the scratch repository's path written as /REPO), and real/lint-agp-9.4.1.xml, written by Android Lint on
// the kit's fixture build (the checkout's path written as /CHECKOUT). lint-results.xml is a test input of the same shape,
// for the cases the real build has none of: a baseline and a file outside the repository.
const FIXTURES = fileURLToPath(new URL('../../fixtures/android/reports/', import.meta.url));
const REPO = realpathSync(path.join(FIXTURES, 'real/repo'));
const real = (name: string): string => readFileSync(path.join(FIXTURES, 'real', name), 'utf8').replaceAll('/REPO', REPO);
const fixture = (name: string): string => readFileSync(path.join(FIXTURES, name), 'utf8');
const KT = 'android/app/src/main/kotlin/demo';
const FINDING_FILES = [`${KT}/Screen#1.kt`, `${KT}/Screen%20A.kt`, `${KT}/Screen A.kt`, `${KT}/Screen.kt`, `${KT}/ui/sub/Nested.kt`].sort();

describe('reportedToAbsolute', () => {
  it('decodes file: URIs as URIs and keeps raw paths literally', () => {
    expect(reportedToAbsolute('file:///r/a/Screen%231.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen#1.kt' });
    expect(reportedToAbsolute('file:///r/a/Screen%2520A.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen%20A.kt' });
    expect(reportedToAbsolute('a/Screen%20A.kt', '/r', 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen%20A.kt' });
    expect(reportedToAbsolute('a/Screen#1.kt?x', '/r/', 'linux')).toEqual({ kind: 'absolute', path: '/r/a/Screen#1.kt?x' });
  });
  it('needs a base for a relative path, never guesses one', () => {
    expect(reportedToAbsolute('a/A.kt', undefined, 'linux').kind).toBe('unresolvable');
  });
  it('refuses foreign hosts and other schemes', () => {
    expect(reportedToAbsolute('file://host/r/A.kt', undefined, 'linux').kind).toBe('unresolvable');
    expect(reportedToAbsolute('jar:file:///x.jar!/A.kt', undefined, 'linux').kind).toBe('unresolvable');
    expect(reportedToAbsolute('file://localhost/r/A.kt', undefined, 'linux')).toEqual({ kind: 'absolute', path: '/r/A.kt' });
  });
  it('reads Windows drive and UNC forms on Windows only', () => {
    expect(reportedToAbsolute('file:///C:/repo/app/A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\app\\A.kt' });
    expect(reportedToAbsolute('file://srv/share/A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: '\\\\srv\\share\\A.kt' });
    expect(reportedToAbsolute('C:\\repo\\A.kt', undefined, 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\A.kt' });
    expect(reportedToAbsolute('app\\A.kt', 'C:\\repo', 'win32')).toEqual({ kind: 'absolute', path: 'C:\\repo\\app\\A.kt' });
    expect(reportedToAbsolute('C:\\repo\\A.kt', undefined, 'linux').kind).toBe('unresolvable');
  });
});

describe('resolveToolPath (real file system)', () => {
  it('gives a repo identity only to a real file inside the real root', async () => {
    expect(await resolveToolPath(REPO, `${REPO}/${KT}/Screen#1.kt`)).toEqual({ kind: 'file', file: `${KT}/Screen#1.kt` });
    expect((await resolveToolPath(REPO, `${REPO}/${KT}/Gone.kt`)).kind).toBe('missing');
    expect((await resolveToolPath(REPO, FIXTURES + 'lint-results.xml')).kind).toBe('outside-root');
    expect((await resolveToolPath(REPO, `${REPO}/${KT}`)).kind).toBe('unresolvable'); // a folder
  });
  it('follows links and .. the way the file system does', async () => {
    const tmp = realpathSync(tempDir('izzy-android-paths-'));
    const repo = path.join(tmp, 'repo');
    const other = path.join(tmp, 'other');
    mkdirSync(path.join(repo, 'app'), { recursive: true });
    mkdirSync(path.join(other, 'deep'), { recursive: true });
    writeFileSync(path.join(repo, 'app/A.kt'), 'x');
    writeFileSync(path.join(other, 'A.kt'), 'x');
    writeFileSync(path.join(other, 'deep/B.kt'), 'x');
    symlinkSync(other, path.join(repo, 'checkout'));
    symlinkSync(path.join(other, 'deep'), path.join(repo, 'app/link'));
    // an internal-looking path under a link to another checkout is outside
    expect((await resolveToolPath(repo, path.join(repo, 'checkout/A.kt'))).kind).toBe('outside-root');
    // lexically app/A.kt, really other/A.kt
    expect((await resolveToolPath(repo, `${repo}/app/link/../A.kt`)).kind).toBe('outside-root');
    expect(await resolveToolPath(repo, `${repo}/app/./A.kt`)).toEqual({ kind: 'file', file: 'app/A.kt' });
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

describe('decodeIzzySuffix: signature symbols (contract with PR #93)', () => {
  it.each([
    ['T [izzy-ds:symbol=%28Map%3CString%2CList%3CDp%3F%3E%3E%29.pad%28Int%2CList%3C%2A%3E%29;snippet=12.dp]', '(Map<String,List<Dp?>>).pad(Int,List<*>)', '12.dp'],
    ['T [izzy-ds:symbol=B.%3Cinit%3E%28Dp%2CInt%29.e;snippet=2.dp]', 'B.<init>(Dp,Int).e', '2.dp'],
    ['T [izzy-ds:symbol=Map%3CString%2CList%3CDp%3F%3E%3E.pad%28Int%2C%2A%29;snippet=12.dp]', 'Map<String,List<Dp?>>.pad(Int,*)', '12.dp'],
  ])('%s', (text, symbol, snippet) => {
    expect(decodeIzzySuffix(text)).toEqual({ message: 'T', symbol, snippet });
  });

  it('overloads that differ only in the signature get different baseline identities', () => {
    const finding = (symbol: string): Finding => ({
      rule: 'android/ds-raw-value', scope: 'android', stage: 'source', message: 'T', file: 'app/src/A.kt', symbol, snippet: '12.dp',
    });
    const a = finding(decodeIzzySuffix('T [izzy-ds:symbol=%28Int%29.pad%28%29;snippet=12.dp]').symbol!);
    const b = finding(decodeIzzySuffix('T [izzy-ds:symbol=%28String%29.pad%28%29;snippet=12.dp]').symbol!);
    expect([a.symbol, b.symbol]).toEqual(['(Int).pad()', '(String).pad()']);
    const ids = fingerprintAll([a, b]);
    expect(ids.get(a)!.id).not.toBe(ids.get(b)!.id);
  });
});

describe('parseDetektSarif on real reports', () => {
  const runs: [string, string | undefined][] = [
    ['detekt-v1-root-basepath.sarif', undefined], // relative uri, %SRCROOT% declared in originalUriBaseIds
    ['detekt-v1-sub-basepath.sarif', undefined], // declared base is <R>/android/
    ['detekt-v1-root-nobasepath.sarif', undefined], // absolute file: URIs, percent-encoded
    ['detekt-v1-sub-nobasepath.sarif', undefined],
    ['detekt-v2-root-basepath.sarif', REPO], // %SRCROOT% never declared: the caller's analysis base
    ['detekt-v2-root-nobasepath.sarif', REPO],
    ['detekt-v2-sub-basepath.sarif', `${REPO}/android`],
    ['detekt-v2-sub-nobasepath.sarif', `${REPO}/android`],
  ];
  for (const [name, analysisBase] of runs) {
    it(`locates every result of ${name} on the real file`, async () => {
      const located = await locateSarifResults(real(name), { realRoot: REPO, ...(analysisBase ? { analysisBase } : {}) });
      expect(located.length).toBeGreaterThan(0);
      expect(located.filter((l) => l.place.kind !== 'file')).toEqual([]);
      const files = [...new Set(located.map((l) => (l.place.kind === 'file' ? l.place.file : '')))].sort();
      expect(files).toEqual(FINDING_FILES); // Clean.kt has none; #, % and spaces kept
    });
  }

  it('reports an undeclared base as unresolved, never guessing the root (v2)', async () => {
    const parsed = await parseDetektSarif(real('detekt-v2-sub-basepath.sarif'), { realRoot: REPO });
    expect(parsed.findings).toEqual([]);
    expect(parsed.unresolved.length).toBeGreaterThan(0);
    expect(parsed.unresolved.every((u) => u.reason === 'unresolved-base' && u.detail.includes('%SRCROOT%'))).toBe(true);
  });

  it('a wrong analysis base gives missing files, not findings', async () => {
    const parsed = await parseDetektSarif(real('detekt-v2-sub-basepath.sarif'), { realRoot: REPO, analysisBase: REPO });
    expect(parsed.findings).toEqual([]);
    expect(parsed.unresolved.every((u) => u.reason === 'missing')).toBe(true);
  });

  it('keeps the compose-rules findings of the real v2 run with their real files and regions', async () => {
    const parsed = await parseDetektSarif(real('detekt-v2-root-basepath.sarif'), { realRoot: REPO, analysisBase: REPO });
    expect(parsed.outsideRoot).toEqual([]);
    expect(parsed.unresolved).toEqual([]);
    expect(parsed.findings.length).toBeGreaterThan(0);
    expect(new Set(parsed.findings.map(findingRuleId))).toEqual(new Set(['android/compose-rules.ModifierMissing']));
    expect(parsed.findings.map((f) => f.file)).toContain(`${KT}/Screen#1.kt`);
    expect(parsed.findings.every((f) => f.line !== undefined && f.column !== undefined)).toBe(true);
  });

  it('drops the findings of the stray detekt rules of the real v1 run, but names their files (T02)', async () => {
    const parsed = await parseDetektSarif(real('detekt-v1-root-basepath.sarif'), { realRoot: REPO });
    expect(parsed).toMatchObject({ findings: [], outsideRoot: [], unresolved: [] });
    expect([...new Set(parsed.named.map((n) => n.file))].sort()).toEqual(FINDING_FILES);
    expect(parsed.named.map((n) => n.ruleId)).toContain('naming.FunctionNaming');
  });

  it('reads an empty run inside a merged report', async () => {
    const doc = JSON.parse(real('detekt-v2-root-basepath.sarif')) as { runs: Record<string, unknown>[] };
    const merged = JSON.stringify({ ...doc, runs: [{ ...doc.runs[0], results: [] }, doc.runs[0], { tool: doc.runs[0]!.tool }] });
    const parsed = await parseDetektSarif(merged, { realRoot: REPO, analysisBase: REPO });
    const single = await parseDetektSarif(real('detekt-v2-root-basepath.sarif'), { realRoot: REPO, analysisBase: REPO });
    expect(parsed).toEqual(single);
  });

  // The kit's own rules ship in Tasks 15 and 16; until then a real result is the carrier, with its ruleId and message
  // set to what those rules write (test input, said so).
  const carrier = (ruleId: string, text: string): string => {
    const doc = JSON.parse(real('detekt-v1-root-basepath.sarif')) as { runs: { results: Record<string, unknown>[] }[] };
    const result = doc.runs[0]!.results[0]!;
    doc.runs[0]!.results = [{ ...result, ruleId, message: { text } }];
    return JSON.stringify(doc);
  };

  it('decodes the izzy-ds suffix on a kit rule (test input on a real result)', async () => {
    const parsed = await parseDetektSarif(
      carrier('detekt.IzzyDs.DsTokenUse', 'Use a registry token [izzy-ds:symbol=ServicesScreen;snippet=Modifier.padding%2813.dp%29]'),
      { realRoot: REPO },
    );
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]).toMatchObject({ ruleId: 'IzzyDs.DsTokenUse', message: 'Use a registry token', symbol: 'ServicesScreen', snippet: 'Modifier.padding(13.dp)' });
    expect(findingRuleId(parsed.findings[0]!)).toBe('android/ds-token-use');
  });

  it('returns DsUnparsableSource like any result, and findingRuleId throws for it (test input on a real result)', async () => {
    const parsed = await parseDetektSarif(carrier('detekt.IzzyDs.DsUnparsableSource', 'cannot parse'), { realRoot: REPO });
    expect(parsed.findings[0]?.ruleId).toBe('IzzyDs.DsUnparsableSource');
    expect(() => findingRuleId(parsed.findings[0]!)).toThrow();
  });

  it('reports a result without a location instead of skipping it', async () => {
    // test input
    const sarif = JSON.stringify({ version: '2.1.0', runs: [{ results: [{ ruleId: 'detekt.IzzyDs.DsRawValue', message: { text: 'no place' } }] }] });
    const parsed = await parseDetektSarif(sarif, { realRoot: REPO });
    expect(parsed.findings).toEqual([]);
    expect(parsed.unresolved).toEqual([{ ruleId: 'IzzyDs.DsRawValue', reason: 'no-location', detail: 'IzzyDs.DsRawValue: no place (no location)' }]);
  });

  it('maps the other IzzyDs rules', () => {
    const f = (ruleId: string) => ({ tool: 'detekt' as const, ruleId, file: 'a', message: '' });
    expect(findingRuleId(f('IzzyDs.DsRawValue'))).toBe('android/ds-raw-value');
    expect(findingRuleId(f('IzzyDs.DsHardcodedText'))).toBe('android/ds-hardcoded-text');
  });

  it('rejects invalid JSON and non-SARIF documents', async () => {
    await expect(parseDetektSarif('not json', { realRoot: REPO })).rejects.toThrow();
    await expect(parseDetektSarif('{"version":"2.1.0"}', { realRoot: REPO })).rejects.toThrow();
  });
});

describe('parseLintXml (format 6)', () => {
  const lintRepo = (): string => {
    const repo = realpathSync(tempDir('izzy-android-lint-'));
    mkdirSync(path.join(repo, 'app/src/main/res/layout'), { recursive: true });
    writeFileSync(path.join(repo, 'app/src/main/res/layout/a.xml'), '<x/>');
    return repo;
  };
  const OUTSIDE = path.join(FIXTURES, 'lint-results.xml'); // a real file outside the repo
  const report = (repo: string): string => fixture('lint-results.xml').replace('/private/var/folders/x/repo', repo).replace('/etc/other/strings.xml', OUTSIDE);

  it('parses issues and returns the LintBaseline diagnostic as Lint wrote it', async () => {
    const repo = lintRepo();
    const parsed = await parseLintXml(report(repo), { realRoot: repo });
    expect(parsed.findings.map(findingRuleId)).toEqual(['android/lint.HardcodedText']);
    expect(parsed.findings[0]).toMatchObject({ tool: 'lint', file: 'app/src/main/res/layout/a.xml', line: 12, column: 9 });
    expect(parsed.lintBaseline).toEqual(['1 warning was filtered out because it is listed in the baseline file, lint-baseline.xml']);
    expect(parsed.outsideRoot).toEqual([OUTSIDE]);
    expect('baselineApplied' in parsed).toBe(false);
  });

  it('reads the report a real AGP 9.4.1 build wrote', async () => {
    const repo = realpathSync(tempDir('izzy-android-lint-real-'));
    const layout = 'native/android/kit/build/fixture-runs/lint-out/minimal-app/src/main/res/layout/izzy_fixture_greeting.xml';
    mkdirSync(path.join(repo, path.dirname(layout)), { recursive: true });
    writeFileSync(path.join(repo, layout), '<TextView/>'); // test input: the file the report names
    const parsed = await parseLintXml(real('lint-agp-9.4.1.xml').replaceAll('/CHECKOUT', repo), { realRoot: repo });
    expect(parsed).toEqual({
      findings: [{ tool: 'lint', ruleId: 'HardcodedText', file: layout, line: 6, column: 5, message: 'Hardcoded string "Fixture greeting", should use `@string` resource' }],
      outsideRoot: [],
      unresolved: [],
      lintBaseline: [],
      lintErrors: [],
    });
  });

  it('a well-formed <issues> document Lint would never write is refused (T04)', async () => {
    const cases: [string, RegExp][] = [
      ['<issues format="bogus"/>', /format "bogus"/],
      ['<issues format="5" by="lint 4.2.0"/>', /format "5"/],
      ['<issues format="6"/>', /not written by Lint/],
      ['<issues format="6" by="ktlint 1.0"/>', /not written by Lint/],
      ['<issues format="6" by="lint 9.4.1"><error message="m"/></issues>', /<error>/],
      ['<issues format="6" by="lint 9.4.1">passed</issues>', /text/],
      ['<issues format="6" by="lint 9.4.1"><issue id="X"><location file="/a"/></issue><summary/></issues>', /<summary>/],
    ];
    for (const [xml, why] of cases) await expect(parseLintXml(xml, { realRoot: REPO }), xml).rejects.toThrow(why);
  });

  // test inputs in the shape of the real sample's issue: references as Lint writes them (a newline is &#xA;)
  const oneIssue = (id: string, message: string, file: string) =>
    `<issues format="6" by="lint 9.4.1"><issue id="${id}" message="${message}"><location file="${file}" line="1"/></issue></issues>`;

  it('decodes the id, the message and the file once, numeric references included', async () => {
    const repo = lintRepo();
    writeFileSync(path.join(repo, 'app/src/main/res/layout/a&b c.xml'), '<x/>'); // test input
    const xml = oneIssue('Hardcoded&#x54;ext', 'Hardcoded string &quot;Hi&quot;&#xA;second&#33; line', `${repo}/app/src/main/res/layout/a&amp;b&#32;c.xml`);
    const parsed = await parseLintXml(xml, { realRoot: repo });
    expect(parsed.unresolved).toEqual([]);
    expect(parsed.findings).toMatchObject([{ ruleId: 'HardcodedText', message: 'Hardcoded string "Hi"\nsecond! line', file: 'app/src/main/res/layout/a&b c.xml' }]);
  });

  it('never decodes twice, in a finding, a LintError or a baseline', async () => {
    const repo = lintRepo();
    const at = `${repo}/app/src/main/res/layout/a.xml`;
    const written = '&amp;#xA; &amp;amp;';
    expect((await parseLintXml(oneIssue('X', written, at), { realRoot: repo })).findings[0]?.message).toBe('&#xA; &amp;');
    expect((await parseLintXml(oneIssue('LintError', written, at), { realRoot: repo })).lintErrors).toEqual([`${at}: &#xA; &amp;`]);
    expect((await parseLintXml(oneIssue('LintBaseline', written, at), { realRoot: repo })).lintBaseline).toEqual(['&#xA; &amp;']);
  });

  it('an undefined entity or a bare & in a value that is read refuses the report', async () => {
    for (const [message, why] of [['a&nbsp;b', /undefined entity/], ['a&constructor;b', /undefined entity/], ['a & b', /bare "&"/]] as const) {
      await expect(parseLintXml(oneIssue('X', message, '/a.xml'), { realRoot: REPO }), message).rejects.toThrow(why);
    }
  });

  it('an empty valid report is clean', async () => {
    const xml = '<issues format="6" by="lint 9.4.1"></issues>';
    expect(await parseLintXml(xml, { realRoot: REPO })).toEqual({ findings: [], outsideRoot: [], unresolved: [], lintBaseline: [], lintErrors: [] });
  });

  it('a truncated or malformed report is an error, never a clean report', async () => {
    const repo = lintRepo();
    const full = report(repo);
    await expect(parseLintXml(full.slice(0, full.indexOf('<issue') + 1), { realRoot: repo })).rejects.toThrow(/not well-formed/);
    await expect(parseLintXml('<?xml version="1.0"?>\n<issues format="6">\n', { realRoot: repo })).rejects.toThrow(/not well-formed/);
    await expect(parseLintXml('<issues><issue id="X"></issues>', { realRoot: repo })).rejects.toThrow(/not well-formed/);
  });

  it('an issue with no id or no location file is not one Lint writes: the report is refused (review S09)', async () => {
    for (const issue of ['<issue id="NoLoc" message="m"/>', '<issue id="Empty" message="e"><location file=""/></issue>', '<issue message="m"><location file="/a.xml"/></issue>']) {
      await expect(parseLintXml(`<issues format="6" by="lint 9.4.1">${issue}</issues>`, { realRoot: REPO }), issue).rejects.toThrow(/no id or no location file/);
    }
    await expect(parseLintXml('<issues></issues>', { realRoot: REPO })).rejects.toThrow(/no format attribute/);
  });

  it('a relative file needs the analysis base', async () => {
    const repo = lintRepo();
    const xml = '<issues format="6" by="lint 9.4.1"><issue id="X" severity="Error" message="m"><location file="app/src/main/res/layout/a.xml" line="1"/></issue></issues>';
    expect((await parseLintXml(xml, { realRoot: repo })).unresolved[0]?.reason).toBe('unresolved-base');
    const parsed = await parseLintXml(xml, { realRoot: repo, analysisBase: repo });
    expect(parsed.findings).toHaveLength(1);
    expect(parsed.findings[0]?.column).toBeUndefined();
  });
});
