// What an exception calls an element when the adapter says so (Finding.render.exceptable, review 1 of #206): a printed
// name can belong to another element on the next run, so an adapter that knows better gives the one name that can't, or
// says why there is none. Every finding, spec entry and unit here is a test input.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Adapter } from '../../src/core/adapter.js';
import type { RenderedException, Spec } from '../../src/core/seams.js';
import type { CheckUnitResult, Finding, RenderConfig, Tier } from '../../src/core/types.js';
import { iosAdapter } from '../../src/adapters/ios/index.js';
import { reportToResults } from '../../src/adapters/ios/rendered/report.js';
import { acceptFinding, updateBaseline } from '../../src/check/baseline-ops.js';
import { saveBaseline, withAccepted } from '../../src/check/baseline.js';
import { CACHE_DIR } from '../../src/check/cache.js';
import { formatHuman } from '../../src/check/format.js';
import { covers } from '../../src/check/rendered-exceptions.js';
import { runCheck } from '../../src/check/run.js';
import { testRegistry } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { stubAdapter } from '../support/stub-adapter.js';

const LIGHT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const RULE = 'ios/a11y-contrast';
type Exceptable = NonNullable<Finding['render']>['exceptable'];
const NONE: Exceptable = { refused: 'test input: it has no name of its own' };
const finding = (element: string, exceptable?: Exceptable, state = 'default'): Finding => ({
  rule: RULE, scope: 'ios', stage: 'rendered', message: 'Contrast failed',
  render: { component: 'Button', state, config: LIGHT, element, ...(exceptable === undefined ? {} : { exceptable }) },
});

describe('covers', () => {
  const spec = { name: 'Button', file: 'specs/components/button.md' } as Spec; // covers reads name only
  const by = (elements: RenderedException['elements'], f: Finding) => covers(spec, {
    platform: 'ios', rule: RULE, states: ['default'], configurations: 'all', elements, reason: 'test input: why', evidence: ['https://example.com/test-input'],
  }, f);

  it('a finding without the field: by its printed element, as ever', () => {
    expect([by(['button:Open'], finding('button:Open')), by(['button:Close'], finding('button:Open')), by('all', finding('button:Open'))]).toEqual([true, false, true]);
  });

  it('with a name: only by that name, never by the printed element', () => {
    const f = finding('open-link (2)', { name: 'open-link' });
    expect([by(['open-link'], f), by(['open-link (2)'], f), by('all', f)]).toEqual([true, false, true]);
  });

  it('refused: by no element name at all, only by `elements: all`', () => {
    const f = finding('button:Open', NONE);
    expect([by(['button:Open'], f), by(['button:Open', 'test input: it has no name of its own', ''], f), by('all', f)]).toEqual([false, false, true]);
  });
});

describe('in the check', () => {
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map(removeRepo)); });
  const BUTTON = readFileSync('test/fixtures/specs/components/button.md', 'utf8');
  const STATES = ['default', 'hover', 'focus', 'pressed', 'disabled', 'loading'];
  async function check(elements: string, findings: Finding[], tier: Tier = 'pr', extras: { readOnly?: boolean; root?: string; empty?: boolean; dependencies?: Adapter['dependencies'] } = {}) {
    const entry = [
      'rendered-exceptions: # test input', '  - platform: ios', `    rule: ${RULE}`, '    states: [default, hover]', '    configurations: all', `    elements: ${elements}`,
      "    reason: 'IZZY (2026-12-24): test input'", '    evidence: [https://example.com/test-input]', 'fixtures: [',
    ].join('\n');
    const root = extras.root ?? await makeRepo({
      '.izzy-ds/config.json': JSON.stringify({
        version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' },
        platforms: { ios: { level: 'strict', source: ['ios/**/*.swift'] } }, outputs: ['ios'],
      }),
      'tokens-dist/registry.json': JSON.stringify(testRegistry(['color.action.primary', 'space.inline.md'])),
      'specs/components/button.md': BUTTON.replace('fixtures: [', entry),
    });
    if (extras.root === undefined) roots.push(root);
    const units = STATES.map((state): CheckUnitResult => {
      const here = findings.filter((f) => f.render!.state === state);
      return { unit: `ios:rendered:Button/${state}@izzy,light,ltr,default,en`, scope: 'ios', stage: 'rendered', outcome: here.length > 0 ? 'fail' : 'pass', findings: here };
    });
    const adapter: Adapter = { ...stubAdapter('ios', { run: (stage) => (stage === 'rendered' && extras.empty !== true ? units : []) }), renderedExceptionRules: () => ({ allowed: true }) };
    if (extras.dependencies !== undefined) adapter.dependencies = extras.dependencies;
    const report = await runCheck({ root, tier, scope: { all: true }, stages: ['rendered'] }, {
      readOnly: extras.readOnly ?? true, builds: true, host: 'darwin', env: {}, deps: { adapters: [adapter], coreChecks: [], compat: { izzyDs: '0.0.0', tools: {} } },
    });
    return { report, text: formatHuman(report), root };
  }

  it('a failing finding whose element no exception can name says why on its line, and in --json', async () => {
    const { report, text } = await check("['button:Close']", [finding('button:Open', NONE)]);
    expect(text).toMatch(/^FAIL +ios\/a11y-contrast .*button:Open {2}Contrast failed {2}\(no exception can name this element: test input: it has no name of its own\) {2}\[/m);
    expect((JSON.parse(JSON.stringify(report)) as typeof report).findings[0]!.render!.exceptable).toEqual(NONE);
  });

  it('one an exception calls otherwise than it is printed says the name; one of the same name, or without the field, says nothing', async () => {
    const { report, text } = await check("['x']", [finding('open-link', { name: 'open-link' }), finding('open-link (2)', { name: 'open-link' }), finding('p.note')]);
    expect(text).toMatch(/^FAIL .* open-link \(2\) {2}Contrast failed {2}\(an exception names this element open-link\) {2}\[/m);
    expect(text).toMatch(/^FAIL .* open-link {2}Contrast failed {2}\[/m);
    expect(text).toMatch(/^FAIL .* p\.note {2}Contrast failed {2}\[/m);
    expect(report.findings).toHaveLength(3);
  });

  it('the field changes no finding\'s id', async () => {
    const ids = async (e?: Exceptable) => (await check("['x']", [finding('button:Open', e)])).report.findings.map((f) => f.id);
    expect(await ids(NONE)).toEqual(await ids());
    expect(await ids({ name: 'open-link' })).toEqual(await ids());
  });

  it('an exception that lists a printed name which is none says so on its EXCEPT line, in a pr run and beside a match', async () => {
    const pr = await check("['button:Open']", [finding('button:Open', NONE)]);
    expect(pr.report.exceptions[0]).toMatchObject({ status: 'not-judged', matched: [] });
    expect(pr.text).toMatch(/^EXCEPT .*not-judged: .*; it can't name button:Open: test input: it has no name of its own/m);
    expect(pr.report.evaluation.exitCode).toBe(1);
    const beside = await check("['open-link', 'button:Open']", [finding('open-link', { name: 'open-link' }), finding('button:Open', NONE, 'hover')]);
    expect(beside.report.exceptions[0]).toMatchObject({ status: 'matched', unmatchedStates: ['hover'] });
    expect(beside.text).toMatch(/^EXCEPT .*matched 1 finding; nothing at hover; it can't name button:Open: test input: it has no name of its own/m);
    const other = await check("['open-link (2)']", [finding('open-link (2)', { name: 'open-link' })]);
    expect(other.text).toMatch(/^EXCEPT .*; it can't name open-link \(2\): an exception names this element open-link/m);
  });

  // #208: elements of one name are printed with a number, and a team lists the name without it. The adapter says that it
  // put the number there (review 1 of #219, finding 8): `row (2)` is also a name that an element can have of its own
  it('it says so too of an element its adapter printed with a number, under the name the exception lists', async () => {
    const numbered = (f: Finding, name = 'row'): Finding => ({ ...f, render: { ...f.render!, numbered: name } });
    const { text } = await check("['row']", [finding('row', NONE), numbered(finding('row (2)', NONE))]);
    expect(text).toMatch(/^EXCEPT .*; it can't name row: test input: it has no name of its own  \[/m);
    expect((await check("['row (2)']", [numbered(finding('row (2)', NONE))])).text).toMatch(/^EXCEPT .*; it can't name row \(2\): test input: it has no name of its own/m);
    // no number of an adapter's, another name's, or an element that has a name of its own: nothing to say of it
    for (const f of [finding('row (2)', NONE), numbered(finding('arrow (2)', NONE), 'arrow'), numbered(finding('row (2)', { name: 'row (2)' })), finding('row (2)')]) {
      expect((await check("['row']", [f])).text).not.toContain("it can't name");
    }
  });

  // review 1 of #219, finding 2: a team copies the printed name of a button without an identifier. Test input: the audit's
  // issue as the iOS kit reports it, read by the real adapter
  it('iOS: an exception that lists the printed name of an element without an identifier is told that it needs one, on its first run', async () => {
    const unit = { id: 'ios:rendered:Button/default@izzy,light,ltr,default,en', component: 'Button', state: 'default', config: LIGHT };
    const audits = ['contrast', 'element-detection', 'hit-region', 'sufficient-element-description', 'dynamic-type', 'text-clipped', 'trait'];
    const issue = { rule: RULE, message: 'Contrast failed', element: 'button:Open', identifier: '', identifierCount: 0, lookalikeCount: 0, elementNumber: 1 };
    const results = reportToResults([unit], { version: 1, units: [{ id: unit.id, status: 'ran', audits, issues: [issue], snapshot: 'compared', launches: 1, notes: [] }] }, null,
      { compare: true, record: 'never', xcode: '27.0', simulator: { device: 'iPhone 17', runtime: 'iOS 27.0' }, cli: 'npx izzy-ds@0.0.0' });
    const { report, text } = await check("['button:Open']", results.flatMap((r) => r.findings));
    expect(report.exceptions.map((x) => x.status)).toEqual(['not-judged']);
    expect(report.evaluation.exitCode).toBe(1);
    expect(text).toMatch(/^EXCEPT .*; it can't name button:Open: an exception names an element by its accessibilityIdentifier, and this one has none; give it one that no other element of the screen has/m);
  });

  // review 1 of #219, finding 3: test input: the entry was accepted on the first `button:`, then a finding comes whose
  // element the kit could not place; it prints the same and has the same id
  it('a baseline entry does not hold a finding whose element could not be placed, and --accept refuses it', async () => {
    const WHY = 'test input: the kit could not tell which one it is on';
    const lost: Finding = { ...finding('button:', NONE), render: { ...finding('button:', NONE).render!, unplaced: WHY } };
    const { report: first, root } = await check("['nothing']", [finding('button:', NONE)]);
    await saveBaseline(root, withAccepted({ version: 1, entries: [] }, first.findings, 'IZZY: test input', '2026-12-25'));
    expect((await check("['nothing']", [finding('button:', NONE)], 'pr', { root })).report.findings.map((f) => f.baselined)).toEqual([true]);
    const { report, text } = await check("['nothing']", [lost], 'pr', { root, readOnly: false });
    expect(report.findings.map((f) => [f.id, f.baselined])).toEqual([[first.findings[0]!.id, false]]);
    expect(report.evaluation.exitCode).toBe(1);
    expect(text).toMatch(new RegExp(`^FAIL .*\\(no baseline entry can hold this finding: ${WHY}\\)`, 'm'));
    // the entry with its id does not make it "already in the baseline"
    await expect(acceptFinding(root, report.findings[0]!.id, 'IZZY: test input', '2026-12-25', async () => 'izzy-ds')).rejects.toThrow(WHY);
  });

  // review 1 of #233, finding 11: the entry's element may be the very one the kit could not place in this run. test input
  it('--update-baseline keeps the entries of a rule and configuration where the element of a finding is not known, and removes the others', async () => {
    const at = (element: string, state: string, over: Partial<Finding> = {}): Finding => ({ ...finding(element, NONE, state), ...over });
    const lost = (state: string): Finding => ({ ...finding('row', NONE, state), render: { ...finding('row', NONE, state).render!, unplaced: 'test input: not known' } });
    const other = 'ios/a11y-hit-region';
    const accepted = [at('row (2)', 'default'), at('row (2)', 'hover'), at('row (2)', 'default', { rule: other })];
    const { report: first, root } = await check("['nothing']", accepted);
    const baseline = withAccepted({ version: 1, entries: [] }, first.findings, 'IZZY: test input', '2026-12-25');
    const removed = async (...found: Finding[]) => {
      await saveBaseline(root, baseline);
      const { report } = await check("['nothing']", found, 'pr', { root });
      return (await updateBaseline(root, report)).map((e) => (e.identity.kind === 'rendered' ? `${e.identity.rule} ${e.identity.state}` : '')).sort();
    };
    expect(await removed(at('row', 'default'))).toEqual([`${RULE} default`, `${RULE} hover`, `${other} default`]);
    expect(await removed(lost('default'))).toEqual([`${RULE} hover`, `${other} default`]);
    // as the iOS adapter gives them: one whose place the kit could not tell, and one without a name in a tree nobody could read
    const unit = { id: 'ios:rendered:Button/default@izzy,light,ltr,default,en', component: 'Button', state: 'default', config: LIGHT };
    for (const over of [{ element: 'row', treeUnread: undefined }, { element: '', treeUnread: true as const }]) {
      const issue = { rule: RULE, message: 'Contrast failed', identifier: '', identifierCount: 0, lookalikeCount: 0, elementNumber: 0, ...over };
      const audits = ['contrast', 'element-detection', 'hit-region', 'sufficient-element-description', 'dynamic-type', 'text-clipped', 'trait'];
      const results = reportToResults([unit], { version: 1, units: [{ id: unit.id, status: 'ran', audits, issues: [issue], snapshot: 'compared', launches: 1, notes: [] }] }, null,
        { compare: true, record: 'never', xcode: '27.0', simulator: { device: 'iPhone 17', runtime: 'iOS 27.0' }, cli: 'npx izzy-ds@0.0.0' });
      const found = results.flatMap((x) => x.findings);
      expect(found.map((f) => typeof f.render?.unplaced)).toEqual(['string']);
      expect(await removed(...found)).toEqual([`${RULE} hover`, `${other} default`]);
    }
  });

  it('a nightly run says the same in the unmatched finding, instead of asking to remove the exception', async () => {
    const { report, text } = await check("['button:Open']", [finding('button:Open', NONE), finding('button:Open', NONE, 'hover')], 'nightly');
    expect(report.exceptions[0]!.status).toBe('unmatched');
    const stale = report.findings.filter((f) => f.rule === 'ios/rendered-exception-unmatched').map((f) => f.message);
    expect(stale).toEqual([`Button: the ios exception for ${RULE} at default, hover matched no finding in a run that rendered all it selects; it can't name button:Open: test input: it has no name of its own`]);
    expect(text).toMatch(/^EXCEPT .*unmatched: .*; it can't name button:Open: /m);
  });

  it('`elements: all` covers them; the EXCEPT line has nothing to say of names, and each SUPPRESS line says the name, or why there is none', async () => {
    const { report, text } = await check('all', [finding('button:Open', NONE), finding('open-link (2)', { name: 'open-link' })]);
    expect(report.suppressions).toHaveLength(2);
    expect(report.evaluation.exitCode).toBe(0);
    expect(text).not.toMatch(/^EXCEPT .*name/m);
    // review 2 of #206, finding 7: a team that narrows `all` reads the names here
    const lines = text.split('\n').filter((l) => l.startsWith('SUPPRESS'));
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.includes(' open-link (2) '))).toContain('  (an exception names this element open-link)  (exception rendered-exceptions[0] in ');
    expect(lines.find((l) => l.includes(' button:Open '))).toContain('  (no exception can name this element: test input: it has no name of its own)  (exception rendered-exceptions[0] in ');
  });

  it('a SUPPRESS line says nothing of names without the field (web, Android), or when the printed name is the one; the note is escaped', async () => {
    const line = async (f: Finding) => (await check('all', [f])).text.split('\n').find((l) => l.startsWith('SUPPRESS'))!;
    const plain = await line(finding('open-link'));
    expect(plain).toMatch(/^SUPPRESS ios\/a11y-contrast  ios Button\/default @izzy,light,ltr,default,en open-link  IZZY \(2026-12-24\): test input  \(exception rendered-exceptions\[0\] in specs\/components\/button\.md; evidence https:\/\/example\.com\/test-input\)$/);
    expect(await line(finding('open-link', { name: 'open-link' }))).toBe(plain);
    expect(await line(finding('open-link (2)', { name: 'open\nlink' }))).toContain('  (an exception names this element open\\u{000A}link)  (exception ');
  });

  it('a finding served from the rendered cache keeps the field', async () => {
    const f = finding('open-link (2)', { name: 'open-link' });
    const first = await check("['x']", [f, finding('button:Open', NONE)], 'pr', { readOnly: false });
    const again = await check("['x']", [], 'pr', { root: first.root, empty: true });
    expect(again.report.coverage.platforms.ios?.cached.length).toBeGreaterThan(0);
    expect(again.report.findings.map((x) => x.render!.exceptable)).toEqual(first.report.findings.map((x) => x.render!.exceptable));
    expect(again.report.findings).toHaveLength(2);
  });

  // Review 2 of #206, finding 2. This guards the day Swift's dependencies are resolved: cached iOS results need a version
  // then, because results of before carry no `exceptable` and an exception would match them by their printed name. Until
  // then no result of before can come back, since the iOS adapter resolves no dependencies and nothing of it is cached.
  it('with the iOS adapter\'s own dependencies a run stores no rendered entry, and a second run renders again', async () => {
    const { dependencies } = iosAdapter;
    const f = [finding('button:Open')];
    const first = await check("['x']", f, 'pr', { readOnly: false, dependencies });
    expect(first.report.findings).toHaveLength(1);
    expect(existsSync(path.join(first.root, CACHE_DIR, 'rendered'))).toBe(false);
    // the second run's adapter answers with nothing, so a finding could only come from a stored entry
    const again = await check("['x']", [], 'pr', { readOnly: false, root: first.root, empty: true, dependencies });
    expect(again.report.findings).toEqual([]);
    expect(again.report.coverage.platforms.ios?.cached).toEqual([]);
    // the same run with dependencies resolved does store: the two lines above can fail
    const resolved = await check("['x']", f, 'pr', { readOnly: false });
    expect(existsSync(path.join(resolved.root, CACHE_DIR, 'rendered'))).toBe(true);
  });
});
