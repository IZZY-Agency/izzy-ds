// The report below is a literal test input: its units, details, findings, ids, reasons and coverage are invented to
// exercise every line of the human format, not taken from a real run.
import { describe, expect, it } from 'vitest';
import type { FindingIdentity, FingerprintedFinding } from '../../src/check/baseline.js';
import { formatHuman, shortId } from '../../src/check/format.js';
import type { CheckReport } from '../../src/check/report.js';
import type { CheckUnitResult, RenderConfig } from '../../src/core/types.js';

const id = (hex12: string) => `sha256:${hex12}${'0'.repeat(52)}`;
const sourceIdentity = (rule: string, file: string): FindingIdentity => ({
  kind: 'source', rule, file, symbol: '', snippetHash: id('000000000000'), occurrence: 0,
});
const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };

const newFinding: FingerprintedFinding = {
  rule: 'web/registry-only', scope: 'web', stage: 'source', message: 'raw value 13px in padding', file: 'src/a.css', line: 12,
  symbol: '.button', snippet: 'padding: 13px',
  id: id('9f3a1c2b4d5e'), identity: sourceIdentity('web/registry-only', 'src/a.css'), baselined: false,
};
const baselinedFinding: FingerprintedFinding = {
  rule: 'web/registry-only', scope: 'web', stage: 'source', message: 'raw value #777 in color', file: 'src/b.css', line: 4,
  id: id('1a2b3c4d5e6f'), identity: sourceIdentity('web/registry-only', 'src/b.css'), baselined: true,
};
const observedFinding: FingerprintedFinding = {
  rule: 'android/a11y-label', scope: 'android', stage: 'rendered', message: 'button has no accessible label',
  render: { component: 'Button', state: 'default', config: LIGHT, element: 'icon-button', check: 'a11y' },
  id: id('4b7e0d1c2a39'),
  identity: { kind: 'rendered', rule: 'android/a11y-label', platform: 'android', component: 'Button', state: 'default', config: LIGHT, element: 'icon-button' },
  baselined: false,
};
const suppression: FingerprintedFinding = {
  rule: 'web/registry-only', scope: 'web', stage: 'source', message: 'raw value 2px in border', file: 'src/legacy.css', line: 3,
  suppression: { marker: 'stylelint-disable-next-line', reason: 'Jane Doe: vendor override' },
  id: id('77aa88bb99cc'), identity: sourceIdentity('web/registry-only', 'src/legacy.css'), baselined: false,
};

const errorUnit: CheckUnitResult = {
  unit: 'web:compat:stylelint', scope: 'web', stage: 'source', outcome: 'error', findings: [],
  detail: 'stylelint 16.0.0 installed, compat.json requires 17.16.0',
};
const blockingNotRun: CheckUnitResult = {
  unit: 'web:coverage:Button/disabled', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [],
  detail: 'no rendered unit for this state',
};
const blockingFail: CheckUnitResult = {
  unit: 'web:source:src/a.css', scope: 'web', stage: 'source', outcome: 'fail', findings: [], detail: 'tool exited 1 with no findings',
};
const ciOnly: CheckUnitResult = {
  unit: 'ios:rendered:Button/disabled@izzy,dark,rtl,largest,en#snapshot', scope: 'ios', stage: 'rendered', outcome: 'not-run',
  findings: [], detail: 'runs on darwin', requires: 'ci-environment',
};

const REPORT: CheckReport = {
  version: 1,
  exceptions: [],
  tier: 'pr',
  stages: ['freshness', 'spec', 'source', 'rendered'],
  scope: { all: true },
  results: [
    errorUnit, blockingNotRun, blockingFail, ciOnly,
    { unit: 'web:source:registry-only:src/a.css', scope: 'web', stage: 'source', outcome: 'fail', findings: [newFinding] },
    { unit: 'web:source:registry-only:src/b.css', scope: 'web', stage: 'source', outcome: 'fail', findings: [baselinedFinding] },
    { unit: 'android:rendered:Button/default@izzy,light,ltr,default,en#a11y', scope: 'android', stage: 'rendered', outcome: 'fail', findings: [observedFinding] },
  ],
  findings: [newFinding, baselinedFinding, observedFinding],
  suppressions: [suppression],
  evaluation: {
    exitCode: 2,
    newFindings: [newFinding],
    blockingNotRun: [blockingNotRun],
    blockingFails: [blockingFail],
    errors: [errorUnit],
    observed: [observedFinding],
    skippedLocally: [ciOnly],
    excused: [],
  },
  coverage: {
    stages: ['freshness', 'spec', 'source', 'rendered'],
    affected: 'all',
    platforms: {
      web: {
        sourceUnits: 3,
        states: ['Button/default', 'Button/disabled', 'Card/default'],
        configs: ['izzy,dark,ltr,default,en', 'izzy,light,ltr,default,en'],
        other: ['web:rendered:route-home'],
        cached: ['Card'],
        notRun: ['web:coverage:Button/disabled'],
      },
    },
  },
  complete: [],
  renderedComplete: [],
  withheld: [],
};

const CLEAN: CheckReport = {
  version: 1,
  exceptions: [],
  tier: 'edit',
  stages: ['source'],
  scope: { all: false, files: ['src/a.css'], components: [] },
  results: [{ unit: 'web:source:src/a.css', scope: 'web', stage: 'source', outcome: 'pass', findings: [] }],
  findings: [],
  suppressions: [],
  evaluation: { exitCode: 0, newFindings: [], blockingNotRun: [], blockingFails: [], errors: [], observed: [], skippedLocally: [], excused: [] },
  coverage: {
    stages: ['source'],
    affected: 'all',
    platforms: { web: { sourceUnits: 1, states: [], configs: [], other: [], cached: [], notRun: [] } },
  },
  complete: [],
  renderedComplete: [],
  withheld: [],
};

const lines = (text: string) => text.split('\n');

describe('shortId', () => {
  it("is the first 12 hex characters after 'sha256:'", () => {
    expect(shortId(id('9f3a1c2b4d5e'))).toBe('9f3a1c2b4d5e');
  });
});

describe('formatHuman', () => {
  it('prints every line in order', () => {
    expect(formatHuman(REPORT)).toBe(
      [
        'izzy-ds check · tier pr · stages freshness, spec, source, rendered',
        'ERROR    web:compat:stylelint  stylelint 16.0.0 installed, compat.json requires 17.16.0',
        'NOT-RUN  web:coverage:Button/disabled  no rendered unit for this state',
        'FAIL     web:source:src/a.css  tool exited 1 with no findings',
        'CI-ONLY  ios:rendered:Button/disabled@izzy,dark,rtl,largest,en#snapshot  runs on darwin',
        'FAIL     web/registry-only  src/a.css:12  raw value 13px in padding  [9f3a1c2b4d5e]',
        'OBSERVE  android/a11y-label  android Button/default @izzy,light,ltr,default,en icon-button  button has no accessible label  [4b7e0d1c2a39]',
        'SUPPRESS web/registry-only  src/legacy.css:3  Jane Doe: vendor override',
        'coverage web  3 source units · 2 components, 3 states, 2 configurations (1 cached) · 1 other units',
        '1 new · 1 baselined · 1 observed · 1 suppressed · 1 errors · 2 not-run (1 blocking) · 1 ci-only → exit 2',
        '',
      ].join('\n'),
    );
  });

  it('prints one GAP line per excused unit after the NOT-RUN lines, and leaves the count line as it is', () => {
    const excused = [{ unit: 'web:rendered:setup', reason: 'nothing to render with\u202E (test input)' }, { unit: 'ios:rendered:setup', reason: 'no simulator' }];
    const report: CheckReport = {
      ...REPORT,
      evaluation: { ...REPORT.evaluation, excused },
      results: [...REPORT.results, ...excused.map((e): CheckUnitResult => ({ unit: e.unit, scope: e.unit.startsWith('ios') ? 'ios' : 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'd' }))],
    };
    const out = lines(formatHuman(report));
    expect(out.slice(2, 5)).toEqual([
      'NOT-RUN  web:coverage:Button/disabled  no rendered unit for this state',
      'GAP      web:rendered:setup  nothing to render with\\u{202E} (test input)',
      'GAP      ios:rendered:setup  no simulator',
    ]);
    expect(out.find((l) => l.includes('not-run'))).toContain('4 not-run (1 blocking)');
    expect(lines(formatHuman(REPORT)).some((l) => l.startsWith('GAP'))).toBe(false);
  });

  it("prints a passing unit's advice once, with its unit id, and no other passing unit", () => {
    // test input: made-up units and advice
    const passing = (unit: string, over: Partial<CheckUnitResult>): CheckUnitResult => ({ unit, scope: 'ios', stage: 'rendered', outcome: 'pass', findings: [], ...over });
    const report: CheckReport = {
      ...REPORT,
      results: [
        ...REPORT.results,
        passing('ios:rendered:a#snapshot', { detail: 'matched on launch 3', advice: 'record it again with\u202E npx izzy-ds@9.9.9' }),
        passing('ios:rendered:b#snapshot', { detail: 'matched on launch 2' }),
        passing('ios:rendered:c#snapshot', {}),
      ],
    };
    const out = lines(formatHuman(report, { text: (s) => s.replaceAll('npx izzy-ds@9.9.9', 'izzy-ds') }));
    expect(out.filter((l) => l.includes('ios:rendered:a') || l.startsWith('ADVICE'))).toEqual(['ADVICE   ios:rendered:a#snapshot  record it again with\\u{202E} izzy-ds']);
    expect(out.filter((l) => /ios:rendered:[bc]#/.test(l))).toEqual([]);
    expect(out.filter((l) => !l.startsWith('ADVICE'))).toEqual(lines(formatHuman(REPORT)));
  });

  it("prints a failing unit's advice beside its findings, and none of an error or a not-run unit, whose detail is printed", () => {
    // test input: made-up units and advice
    const unit = (name: string, outcome: CheckUnitResult['outcome']): CheckUnitResult => ({ unit: `android:rendered:${name}#contrast`, scope: 'android', stage: 'rendered', outcome, findings: [], advice: `look at ${name}` });
    const report: CheckReport = { ...REPORT, results: [...REPORT.results, unit('a', 'fail'), unit('b', 'error'), unit('c', 'not-run')] };
    expect(lines(formatHuman(report)).filter((l) => l.startsWith('ADVICE'))).toEqual(['ADVICE   android:rendered:a#contrast  look at a']);
  });

  // pinned2: `text` (check's printedTexts rewrite) reaches every finding message and unit detail; a gap's reason is the
  // developer's own config text and is printed as written, even when it names izzy-ds in a stored form
  it('rewrites messages and details through `text`, and prints a gap reason as written', () => {
    const stored = 'npx izzy-ds@9.9.9'; // test input: a stored prefix
    const excused = [{ unit: 'web:rendered:setup', reason: `waived: run ${stored} build later` }];
    const report: CheckReport = {
      ...REPORT,
      evaluation: {
        ...REPORT.evaluation,
        excused,
        blockingNotRun: [{ unit: 'web:coverage:Button/disabled', scope: 'web', stage: 'source', outcome: 'not-run', findings: [], detail: `run ${stored} build` }],
        newFindings: REPORT.evaluation.newFindings.map((f) => ({ ...f, message: `stale; run ${stored} build` })),
      },
    };
    const text = (s: string) => s.replaceAll(stored, 'PRINTED');
    const out = lines(formatHuman(report, { text }));
    expect(out).toContain('NOT-RUN  web:coverage:Button/disabled  run PRINTED build');
    expect(out.some((l) => l.startsWith('FAIL     web/registry-only') && l.includes('stale; run PRINTED build'))).toBe(true);
    expect(out).toContain(`GAP      web:rendered:setup  waived: run ${stored} build later`);
  });

  it('spot checks: the new finding, the blocking fail above it, and the ci-only unit', () => {
    const out = lines(formatHuman(REPORT));
    const finding = out.indexOf('FAIL     web/registry-only  src/a.css:12  raw value 13px in padding  [9f3a1c2b4d5e]');
    const fail = out.indexOf('FAIL     web:source:src/a.css  tool exited 1 with no findings');
    expect(fail).toBeGreaterThan(0);
    expect(finding).toBeGreaterThan(fail);
    expect(out).toContain('CI-ONLY  ios:rendered:Button/disabled@izzy,dark,rtl,largest,en#snapshot  runs on darwin');
    expect(out.at(-2)).toContain('· 1 ci-only →');
  });

  it("0 new is never printed as '-'", () => {
    const out = lines(formatHuman(CLEAN));
    expect(out).toEqual([
      'izzy-ds check · tier edit · stages source',
      'coverage web  1 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units',
      '0 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 0 not-run (0 blocking) · 0 ci-only → exit 0',
      '',
    ]);
  });

  it("a source location is 'file:line', 'file' or '-'; a unit without a detail shows '-'", () => {
    const noLine: FingerprintedFinding = { ...newFinding, line: undefined, id: id('aaaaaaaaaaaa') };
    delete noLine.line;
    const noFile: FingerprintedFinding = { ...newFinding, rule: 'core/spec-format', scope: 'core', id: id('bbbbbbbbbbbb') };
    delete noFile.file;
    delete noFile.line;
    const silent: CheckUnitResult = { unit: 'web:source:src/c.css', scope: 'web', stage: 'source', outcome: 'fail', findings: [] };
    const report: CheckReport = {
      ...CLEAN,
      evaluation: { ...CLEAN.evaluation, exitCode: 1, newFindings: [noLine, noFile], blockingFails: [silent] },
    };
    const out = lines(formatHuman(report));
    expect(out).toContain('FAIL     web:source:src/c.css  -');
    expect(out).toContain('FAIL     web/registry-only  src/a.css  raw value 13px in padding  [aaaaaaaaaaaa]');
    expect(out).toContain('FAIL     core/spec-format  -  raw value 13px in padding  [bbbbbbbbbbbb]');
  });

  it('a rendered location without an element ends after the configuration', () => {
    const bare: FingerprintedFinding = {
      ...observedFinding,
      render: { component: 'Button', state: 'default', config: LIGHT },
      id: id('cccccccccccc'),
    };
    const report: CheckReport = { ...CLEAN, evaluation: { ...CLEAN.evaluation, observed: [bare] } };
    expect(lines(formatHuman(report))).toContain(
      'OBSERVE  android/a11y-label  android Button/default @izzy,light,ltr,default,en  button has no accessible label  [cccccccccccc]',
    );
  });

  // Every character formatHuman must escape: C0 and C1 controls (DEL included), every bidi control, and the line and
  // paragraph separators.
  const CONTROL = /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u;

  it('escapes terminal controls in a finding message: it prints as one line, each control as \\u{XXXX}', () => {
    const f: FingerprintedFinding = { ...newFinding, message: 'raw \x1b[31mred\nnext\u202Eevil' };
    const out = formatHuman({ ...CLEAN, evaluation: { ...CLEAN.evaluation, exitCode: 1, newFindings: [f] } });
    for (const line of lines(out)) expect(line).not.toMatch(CONTROL); // the output's own line breaks split it
    expect(lines(out)).toEqual([
      'izzy-ds check · tier edit · stages source',
      'FAIL     web/registry-only  src/a.css:12  raw \\u{001B}[31mred\\u{000A}next\\u{202E}evil  [9f3a1c2b4d5e]',
      'coverage web  1 source units · 0 components, 0 states, 0 configurations (0 cached) · 0 other units',
      '1 new · 0 baselined · 0 observed · 0 suppressed · 0 errors · 0 not-run (0 blocking) · 0 ci-only → exit 1',
      '',
    ]);
  });

  it('escapes unit ids, details, rules, locations and reasons the same way', () => {
    const broken: CheckUnitResult = {
      unit: 'web:source:src/\ta.css', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: 'crashed\rnow',
    };
    const observed: FingerprintedFinding = {
      ...observedFinding,
      rule: 'android/a11y\x7f',
      message: 'm',
      render: { component: 'Button', state: 'de\u0085fault', config: LIGHT, element: 'btn\u2066x' },
    };
    const suppressed: FingerprintedFinding = {
      ...suppression, file: 'src/le\u202agacy.css', suppression: { marker: 'stylelint-disable-next-line', reason: 'Jane Doe: vendor\u2069 override' },
    };
    const report: CheckReport = {
      ...CLEAN,
      suppressions: [suppressed],
      evaluation: { ...CLEAN.evaluation, exitCode: 2, errors: [broken], observed: [observed] },
    };
    const out = formatHuman(report);
    for (const line of lines(out)) expect(line).not.toMatch(CONTROL); // the output's own line breaks split it
    const got = lines(out);
    expect(got).toContain('ERROR    web:source:src/\\u{0009}a.css  crashed\\u{000D}now');
    expect(got).toContain('OBSERVE  android/a11y\\u{007F}  android Button/de\\u{0085}fault @izzy,light,ltr,default,en btn\\u{2066}x  m  [4b7e0d1c2a39]');
    expect(got).toContain('SUPPRESS web/registry-only  src/le\\u{202A}gacy.css:3  Jane Doe: vendor\\u{2069} override');
  });

  it('escapes the Arabic letter mark, LRM, RLM and the line and paragraph separators too', () => {
    const f: FingerprintedFinding = { ...newFinding, message: 'a\u061Cb\u200Ec\u200Fd\u2028e\u2029f' };
    const out = formatHuman({ ...CLEAN, evaluation: { ...CLEAN.evaluation, exitCode: 1, newFindings: [f] } });
    for (const line of lines(out)) expect(line).not.toMatch(CONTROL);
    expect(lines(out)).toContain('FAIL     web/registry-only  src/a.css:12  a\\u{061C}b\\u{200E}c\\u{200F}d\\u{2028}e\\u{2029}f  [9f3a1c2b4d5e]');
  });

  it("a core-only run's header ends with ' · core only'", () => {
    const pr: CheckReport = { ...CLEAN, tier: 'pr', stages: ['freshness', 'spec', 'source', 'rendered'] };
    expect(lines(formatHuman(pr, { platforms: [] }))[0]).toBe('izzy-ds check · tier pr · stages freshness, spec, source, rendered · core only');
    expect(lines(formatHuman(pr, { platforms: ['web'] }))[0]).toBe('izzy-ds check · tier pr · stages freshness, spec, source, rendered');
    expect(lines(formatHuman(pr))[0]).toBe('izzy-ds check · tier pr · stages freshness, spec, source, rendered');
  });

  it("a synthetic '<scope>:none' not-run unit from evaluate counts in not-run", () => {
    const none: CheckUnitResult = { unit: 'ios:none', scope: 'ios', stage: 'source', outcome: 'not-run', findings: [], detail: 'no results' };
    const report: CheckReport = { ...CLEAN, evaluation: { ...CLEAN.evaluation, exitCode: 1, blockingNotRun: [none] } };
    const out = lines(formatHuman(report));
    expect(out).toContain('NOT-RUN  ios:none  no results');
    expect(out.at(-2)).toContain('· 1 not-run (1 blocking) ·');
  });

  // Issue #34. Invariant: the not-run count is every distinct not-run unit the output names (NOT-RUN, GAP, CI-ONLY),
  // whether a result list holds it or evaluate made it up. A gap that excuses the synthetic 'web:none' is one of them.
  it("an excused synthetic '<scope>:none' unit counts in not-run, once, as not blocking", () => {
    const excused = [{ unit: 'web:none', reason: 'no web sources yet (test input)' }];
    const report: CheckReport = { ...CLEAN, evaluation: { ...CLEAN.evaluation, excused } };
    const out = lines(formatHuman(report));
    expect(out).toContain('GAP      web:none  no web sources yet (test input)');
    expect(out.at(-2)).toContain('· 1 not-run (0 blocking) ·');
  });

  it('an excused unit a result list also holds counts once', () => {
    const excused = [{ unit: 'web:rendered:setup', reason: 'nothing to render with (test input)' }];
    const result: CheckUnitResult = { unit: 'web:rendered:setup', scope: 'web', stage: 'rendered', outcome: 'not-run', findings: [], detail: 'd' };
    const report: CheckReport = { ...CLEAN, results: [...CLEAN.results, result], evaluation: { ...CLEAN.evaluation, excused } };
    expect(lines(formatHuman(report)).at(-2)).toContain('· 1 not-run (0 blocking) ·');
  });
});
