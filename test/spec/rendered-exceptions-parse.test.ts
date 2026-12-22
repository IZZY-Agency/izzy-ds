// Reasoned exceptions for rendered findings in a spec's front matter (issue #160). All spec text is test input: the
// Button fixture (design §6.2 example) with a `rendered-exceptions` block added.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SpecError, parseSpec } from '../../src/spec/parse.js';

const BUTTON = readFileSync(new URL('../fixtures/specs/components/button.md', import.meta.url), 'utf8');
const FILE = 'specs/components/button.md';

// test input: one exception, as YAML lines indented under `rendered-exceptions:`
const ENTRY = [
  '  - platform: web',
  '    rule: web/axe/color-contrast',
  '    states: [default, hover]',
  "    configurations: ['*,light,ltr,default,*']",
  "    elements: ['a.card-link']",
  "    reason: 'IZZY (2026-12-22): axe reads the gradient behind the link, the colours measure 5.54:1'",
  '    evidence: [https://github.com/IZZY-Agency/izzy-ds/issues/160]',
];

function withExceptions(lines: string[]): string {
  const at = BUTTON.indexOf('fixtures: [');
  expect(at).toBeGreaterThan(0);
  return `${BUTTON.slice(0, at)}rendered-exceptions:\n${lines.join('\n')}\n${BUTTON.slice(at)}`;
}

function failure(lines: string[]): SpecError {
  try {
    parseSpec(withExceptions(lines), FILE);
  } catch (err) {
    expect(err).toBeInstanceOf(SpecError);
    return err as SpecError;
  }
  throw new Error('expected parseSpec to throw');
}

describe('rendered-exceptions in a spec', () => {
  it('parses an exception into the spec', () => {
    const spec = parseSpec(withExceptions(ENTRY), FILE);
    expect(spec.renderedExceptions).toEqual([
      {
        platform: 'web',
        rule: 'web/axe/color-contrast',
        states: ['default', 'hover'],
        configurations: ['*,light,ltr,default,*'],
        elements: ['a.card-link'],
        reason: 'IZZY (2026-12-22): axe reads the gradient behind the link, the colours measure 5.54:1',
        evidence: ['https://github.com/IZZY-Agency/izzy-ds/issues/160'],
      },
    ]);
  });

  it('a spec without the key has no renderedExceptions field', () => {
    expect(parseSpec(BUTTON, FILE)).not.toHaveProperty('renderedExceptions');
  });

  it('takes `all` for configurations and elements only when written', () => {
    const lines = ENTRY.map((l) => l.replace(/configurations: .*/, 'configurations: all').replace(/elements: .*/, 'elements: all'));
    const [e] = parseSpec(withExceptions(lines), FILE).renderedExceptions ?? [];
    expect(e?.configurations).toBe('all');
    expect(e?.elements).toBe('all');
  });

  it('keeps an optional review-by date', () => {
    const [e] = parseSpec(withExceptions([...ENTRY, '    review-by: 2027-06-30']), FILE).renderedExceptions ?? [];
    expect(e?.reviewBy).toBe('2027-06-30');
  });

  it.each(['states', 'configurations', 'elements', 'reason', 'evidence', 'rule'])('a missing %s is an error, never "everything"', (key) => {
    const lines = ENTRY.filter((l) => !l.includes(` ${key}:`));
    expect(lines).toHaveLength(ENTRY.length - 1);
    expect(failure(lines).field).toBe(`rendered-exceptions.0.${key}`);
  });

  it('a missing platform is an error', () => {
    const lines = ['  - rule: web/axe/color-contrast', ...ENTRY.slice(2)];
    expect(failure(lines).field).toBe('rendered-exceptions.0.platform');
  });

  it('an empty states list is an error', () => {
    expect(failure(ENTRY.map((l) => l.replace(/states: .*/, 'states: []'))).field).toBe('rendered-exceptions.0.states');
  });

  it('a state the spec does not list is an error', () => {
    const err = failure(ENTRY.map((l) => l.replace(/states: .*/, 'states: [default, visited]')));
    expect(err.field).toBe('rendered-exceptions.0.states.1');
    expect(err.message).toContain('visited');
  });

  it('`all` is not a state', () => {
    expect(failure(ENTRY.map((l) => l.replace(/states: .*/, 'states: all'))).field).toBe('rendered-exceptions.0.states');
  });

  it('a platform the spec does not list is an error', () => {
    const spec = withExceptions(ENTRY).replace('platforms: [web, ios, android]', 'platforms: [ios, android]')
      .replace(/^ {2}web: .*\n/gm, '').replace('web: 24px, ', '');
    try {
      parseSpec(spec, FILE);
      throw new Error('expected parseSpec to throw');
    } catch (err) {
      expect((err as SpecError).field).toBe('rendered-exceptions.0.platform');
    }
  });

  it("a rule outside the exception's platform is an error", () => {
    const err = failure(ENTRY.map((l) => l.replace('rule: web/axe/color-contrast', 'rule: ios/a11y-contrast')));
    expect(err.field).toBe('rendered-exceptions.0.rule');
  });

  it.each(['""', "'   '", "'just a reason'"])('reason %s is refused: it must be "<who decided>: <why>"', (reason) => {
    expect(failure(ENTRY.map((l) => l.replace(/reason: .*/, `reason: ${reason}`))).field).toBe('rendered-exceptions.0.reason');
  });

  it('an empty evidence list is an error', () => {
    expect(failure(ENTRY.map((l) => l.replace(/evidence: .*/, 'evidence: []'))).field).toBe('rendered-exceptions.0.evidence');
  });

  it.each(['http://example.org/x', '../outside.txt', '/abs/path.txt'])('evidence %s is neither an https link nor a repo path', (ev) => {
    expect(failure(ENTRY.map((l) => l.replace(/evidence: .*/, `evidence: ['${ev}']`))).field).toBe('rendered-exceptions.0.evidence.0');
  });

  it('a repo path is evidence', () => {
    const [e] = parseSpec(withExceptions(ENTRY.map((l) => l.replace(/evidence: .*/, 'evidence: [docs/evidence/card-link.txt]'))), FILE)
      .renderedExceptions ?? [];
    expect(e?.evidence).toEqual(['docs/evidence/card-link.txt']);
  });

  it.each(['2027-13-01', '30/06/2027', 'soon'])('review-by %s is not a YYYY-MM-DD date', (d) => {
    expect(failure([...ENTRY, `    review-by: '${d}'`]).field).toBe('rendered-exceptions.0.review-by');
  });

  it('an unknown key is an error', () => {
    expect(failure([...ENTRY, '    scope: everything']).field).toBe('rendered-exceptions.0.scope');
  });

  it('an empty list of exceptions is an error (write none, or one)', () => {
    const spec = BUTTON.replace('fixtures: [', 'rendered-exceptions: []\nfixtures: [');
    expect(() => parseSpec(spec, FILE)).toThrow(SpecError);
  });

  it.each([
    ['*,light,ltr,default'], // four fields
    ['izzy,light,up,default,en'], // direction not ltr/rtl/*
    ['izzy,light,ltr,huge,en'], // text size not default/largest/*
    ['izzy,,ltr,default,en'], // an empty field
  ])('configuration %s is refused', (c) => {
    expect(failure(ENTRY.map((l) => l.replace(/configurations: .*/, `configurations: ['${c}']`))).field).toBe(
      'rendered-exceptions.0.configurations.0',
    );
  });
});
