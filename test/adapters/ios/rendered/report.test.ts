import { describe, expect, it } from 'vitest';
import { configKey } from '../../../../src/adapters/ios/rendered/matrix.js';
import { REPORT_UNIT, reportToResults, type PlannedUnit, type ReportContext } from '../../../../src/adapters/ios/rendered/report.js';
import type { RunReport, UnitReport } from '../../../../src/adapters/ios/rendered/run-plan.js';
import { fingerprintAll, withAccepted } from '../../../../src/check/baseline.js';
import { renderedUnitId } from '../../../../src/check/units.js';
import { applyExceptions, misnamed } from '../../../../src/check/rendered-exceptions.js';
import type { Spec } from '../../../../src/core/seams.js';
import type { CheckUnitResult, RenderConfig } from '../../../../src/core/types.js';

const DEFAULT: RenderConfig = { brand: 'izzy', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const LARGEST: RenderConfig = { ...DEFAULT, textSize: 'largest' };
const ALL7 = ['contrast', 'element-detection', 'hit-region', 'sufficient-element-description', 'dynamic-type', 'text-clipped', 'trait'];
const NO_DT = ALL7.filter((a) => a !== 'dynamic-type');
const planned = (state: string, config = DEFAULT): PlannedUnit => ({ id: renderedUnitId('ios', 'Button', state, config), component: 'Button', state, config });
const CTX: ReportContext = { compare: true, record: 'never', xcode: '27.0', simulator: { device: 'iPhone 17', runtime: 'iOS 27.0' }, cli: 'npx izzy-ds@0.0.0' };
// test input: report entries shaped as the Swift runner writes them (Fixtures/run-report.json)
const ran = (u: PlannedUnit, over: Partial<UnitReport> = {}): UnitReport => ({
  id: u.id, status: 'ran', audits: u.config.textSize === 'default' ? ALL7 : NO_DT, issues: [], snapshot: 'compared', launches: 1, notes: [], ...over,
});
const report = (...units: UnitReport[]): RunReport => ({ version: 1, units });
const byId = (results: ReturnType<typeof reportToResults>) => new Map(results.map((r) => [r.unit, r]));

describe('reportToResults', () => {
  const u = planned('default');
  const snap = `${u.id}#snapshot`;

  it('gives two units per planned unit: a clean run passes both', () => {
    const r = reportToResults([u], report(ran(u)), null, CTX);
    expect(r.map((x) => [x.unit, x.outcome])).toEqual([[u.id, 'pass'], [snap, 'pass']]);
    expect(snap).toBe(renderedUnitId('ios', 'Button', 'default', DEFAULT, 'snapshot'));
  });

  it('an audit issue fails the component unit with the full RenderConfig; the snapshot unit passes', () => {
    const r = byId(reportToResults([u], report(ran(u, { issues: [{ rule: 'ios/a11y-contrast', message: 'Contrast failed', element: 'low', identifier: 'low', identifierCount: 1, lookalikeCount: 0, elementNumber: 1 }] })), null, CTX));
    expect(r.get(u.id)!.outcome).toBe('fail');
    expect(r.get(u.id)!.findings).toEqual([{
      rule: 'ios/a11y-contrast', scope: 'ios', stage: 'rendered', message: 'Contrast failed',
      render: { component: 'Button', state: 'default', config: DEFAULT, element: 'low', exceptable: { name: 'low' } },
    }]);
    expect(r.get(snap)!.outcome).toBe('pass');
  });

  it('the runner’s notes are the component unit’s detail, whatever its outcome, and never the snapshot unit’s', () => {
    // test input: two notes shaped as the runner writes them
    const notes = ['the 44 pt target of a was judged through its container b', 'test input: another'];
    const text = notes.join('; ');
    const at = (over: Partial<UnitReport>) => byId(reportToResults([u], report(ran(u, { notes, ...over })), null, CTX));
    expect([at({}).get(u.id)!.outcome, at({}).get(u.id)!.detail, at({}).get(snap)!.detail]).toEqual(['pass', text, undefined]);
    const failed = at({ issues: [{ rule: 'ios/a11y-contrast', message: 'Contrast failed', element: 'staticText:low' }] }).get(u.id)!;
    expect([failed.outcome, failed.detail]).toEqual(['fail', text]);
    const erred = at({ status: 'error', detail: 'test input: no canvas' });
    expect([erred.get(u.id)!.outcome, erred.get(u.id)!.detail]).toEqual(['error', `test input: no canvas; ${text}`]);
    expect(erred.get(snap)!.detail).toBe('test input: no canvas');
    expect('detail' in at({ notes: [] }).get(u.id)!).toBe(false);
  });

  it('a snapshot issue fails only the #snapshot unit, with element and check "snapshot"', () => {
    const issue = { rule: 'ios/snapshot-mismatch', message: 'test input: differs; actual image at /run/failed-snapshots/Button/x.png', element: 'snapshot' };
    const r = byId(reportToResults([u], report(ran(u, { issues: [issue] })), null, CTX)); // the published path is the stage's (review D16)
    expect(r.get(u.id)!.outcome).toBe('pass');
    expect(r.get(snap)!.outcome).toBe('fail');
    expect(r.get(snap)!.findings[0]).toEqual({
      rule: 'ios/snapshot-mismatch', scope: 'ios', stage: 'rendered',
      message: 'test input: differs; actual image at /run/failed-snapshots/Button/x.png',
      render: { component: 'Button', state: 'default', config: DEFAULT, element: 'snapshot', check: 'snapshot' },
    });
  });

  // review D05: the snapshot state must agree with the plan's recording mode, for every (mode, state) pair
  it.each([
    [true, 'never', 'compared', 'pass'], [true, 'never', 'recorded', 'error'], [true, 'never', 'skipped', 'error'],
    [true, 'missing', 'compared', 'pass'], [true, 'missing', 'recorded', 'not-run'], [true, 'missing', 'skipped', 'error'],
    [true, 'all', 'compared', 'error'], [true, 'all', 'recorded', 'not-run'], [true, 'all', 'skipped', 'error'],
    [false, 'never', 'compared', 'error'], [false, 'never', 'recorded', 'error'], [false, 'never', 'skipped', 'not-run'],
  ] as const)('compare %s, record %s, the runner says %s: the snapshot unit is %s', (compare, record, state, want) => {
    const r = byId(reportToResults([u], report(ran(u, { snapshot: state })), null, { ...CTX, compare, record }));
    expect(r.get(snap)!.outcome).toBe(want);
    expect(r.get(u.id)!.outcome).toBe('pass');
  });

  it('a unit missing from the report is error on both units, with the exit and the first failure text', () => {
    const r = reportToResults([u], report(), 'the runner exited 65; first failure: run plan units[0].minTarget: 300', CTX);
    for (const x of r) {
      expect(x.outcome).toBe('error');
      expect(x.detail).toBe('runner did not report this unit (the runner exited 65; first failure: run plan units[0].minTarget: 300)');
    }
    expect(reportToResults([u], null, 'the runner exited 65', CTX).every((x) => x.outcome === 'error')).toBe(true);
  });

  it('status error (a gallery config not applied) is error on both units', () => {
    const detail = 'gallery config not applied: expected a, got b';
    const r = reportToResults([u], report(ran(u, { status: 'error', detail, audits: [] })), null, CTX);
    expect(r.map((x) => [x.outcome, x.detail, x.findings.length])).toEqual([['error', detail, 0], ['error', detail, 0]]);
  });

  it('an audit that failed keeps the error and attaches what the audit calls found', () => {
    // test input: the contrast call found one issue and threw, the second call found one more
    const detail = 'accessibility audit of contrast failed after 1 issue: test input';
    const issues = [
      { rule: 'ios/a11y-contrast', message: 'Contrast failed', element: 'button:Send' },
      { rule: 'ios/a11y-hit-region', message: 'Hit area is too small', element: 'button:Close' },
    ];
    const r = byId(reportToResults([u], report(ran(u, { status: 'error', detail, audits: [], issues, snapshot: 'skipped' })), null, CTX));
    const component = r.get(u.id)!;
    expect([component.outcome, component.detail]).toEqual(['error', detail]);
    expect(component.findings.map((f) => [f.rule, f.message, f.render?.element])).toEqual([
      ['ios/a11y-contrast', 'Contrast failed', 'button:Send'], ['ios/a11y-hit-region', 'Hit area is too small', 'button:Close'],
    ]);
    expect(r.get(snap)).toMatchObject({ outcome: 'error', detail, findings: [] });
  });

  it("an error's snapshot issue goes to the #snapshot unit, and an issue with a rule of nobody's is named, not attached", () => {
    const issues = [{ rule: 'ios/snapshot-mismatch', message: 'm', element: 'snapshot' }, { rule: 'web/x', message: 'm', element: 'e' }];
    const r = byId(reportToResults([u], report(ran(u, { status: 'error', detail: 'could not be saved', issues })), null, CTX));
    const detail = 'could not be saved; the runner reported an issue with rule "web/x", which is not an ios/ rule';
    expect(r.get(u.id)).toMatchObject({ outcome: 'error', detail, findings: [] });
    expect(r.get(snap)).toMatchObject({ outcome: 'error', detail });
    expect(r.get(snap)!.findings.map((f) => f.rule)).toEqual(['ios/snapshot-mismatch']);
  });

  // review 2 finding 3: an element that no longer resolves is reported as "", `check` drops every finding of a unit in
  // which two have one id, and a baseline refuses a finding without an element
  describe('findings on elements that could not be named', () => {
    const unnamed = (message: string, rule = 'ios/a11y-contrast') => ({ rule, message, element: '' });
    const named = { rule: 'ios/a11y-contrast', message: 'Contrast failed', element: 'button:Send', elementNumber: 1 };
    const failed: Partial<UnitReport> = { status: 'error', detail: 'accessibility audit of contrast failed after 3 issues: test input', audits: [], snapshot: 'skipped' };
    const component = (issues: UnitReport['issues'], over: Partial<UnitReport> = {}) => byId(reportToResults([u], report(ran(u, { issues, ...over })), null, CTX)).get(u.id)!;
    const said = (r: ReturnType<typeof component>) => r.findings.map((f) => [f.rule, f.render?.element, f.message]);
    const printed = (r: ReturnType<typeof component>) => [...fingerprintAll(r.findings)].map(([f, p]) => ({ ...f, ...p, baselined: false }));

    it('two of one rule are one finding that carries both messages, beside a named one, and the unit keeps its error', () => {
      const r = component([unnamed('b'), named, unnamed('a')], failed);
      expect([r.outcome, r.detail]).toEqual(['error', failed.detail]);
      expect(said(r)).toEqual([['ios/a11y-contrast', '', '2 elements that could not be named: a; b'], ['ios/a11y-contrast', 'button:Send', 'Contrast failed']]);
      expect(new Set(printed(r).map((f) => f.id)).size).toBe(2);
      expect(said(component([unnamed('a'), named, unnamed('b')], failed))).toEqual(said(r)); // whatever order the audit raised them in
    });

    it('three of one rule and two of another are two findings', () => {
      const r = component([unnamed('a'), unnamed('c', 'ios/a11y-trait'), unnamed('a'), unnamed('b'), unnamed('c', 'ios/a11y-trait')]);
      expect(r.outcome).toBe('fail');
      expect(said(r)).toEqual([['ios/a11y-contrast', '', '3 elements that could not be named: a; a; b'], ['ios/a11y-trait', '', '2 elements that could not be named: c; c']]);
      expect(new Set(printed(r).map((f) => f.id)).size).toBe(2);
    });

    it('one alone is as the runner reported it', () => {
      expect(said(component([unnamed('a'), named]))).toEqual([['ios/a11y-contrast', '', 'a'], ['ios/a11y-contrast', 'button:Send', 'Contrast failed']]);
    });

    it('a baseline accepts none of them, however many there were', () => {
      const accept = (f: ReturnType<typeof printed>[number]) => () => withAccepted({ version: 1, entries: [] }, [f], 'test input: a reason', '2026-12-22');
      for (const n of [1, 2, 3]) for (const f of printed(component(Array.from({ length: n }, () => unnamed('a'))))) expect(accept(f), `${n}`).toThrow(/names no element/);
      expect(accept(printed(component([named]))[0]!)).not.toThrow();
    });
  });

  // review 1 of #206, finding 1: an exception names an element, and a label can be another control's on the next run
  describe('what a spec\'s exception may call an element', () => {
    const NO_ID = { refused: 'an exception names an element by its accessibilityIdentifier, and this one has none; give it one that no other element of the screen has' };
    const audit = (element: string, over: Partial<UnitReport['issues'][number]> = {}) => ({ rule: 'ios/a11y-contrast', message: 'Contrast failed', element, ...over });
    const own = (id: string, n = 1, lookalikes = 0) => audit(id, { identifier: id, identifierCount: n, lookalikeCount: lookalikes, elementNumber: 1 });
    const labelled = (label: string) => audit(`button:${label}`, { identifier: '', identifierCount: 0, lookalikeCount: 0, elementNumber: 1 });
    const read = (issues: UnitReport['issues'], of = u, over: Partial<UnitReport> = {}) => byId(reportToResults([of], report(ran(of, { issues, ...over })), null, CTX)).get(of.id)!;
    const called = (...issues: UnitReport['issues']) => read(issues).findings.map((f) => f.render?.exceptable);
    const exception = (elements: string[] | 'all', config: string[] | 'all' = 'all') => ({
      spec: { name: 'Button', file: 'specs/components/button.md' } as Spec, index: 0,
      exception: { platform: 'ios' as const, rule: 'ios/a11y-contrast', states: ['default'], configurations: config, elements, reason: 'IZZY (2026-12-24): test input', evidence: ['https://example.com/test-input'] },
    });
    const covered = (r: CheckUnitResult, elements: string[] | 'all') => applyExceptions([r], [exception(elements)]).results[0]!.findings.map((f) => f.suppression !== undefined);

    it('its accessibility identifier, when no other element of that audit\'s tree has it', () => {
      expect(called(own('contact-link'))).toEqual([{ name: 'contact-link' }]);
      // two verdicts of one rule on one element are one finding with both messages, as on Android
      const twice = read([own('contact-link'), { ...own('contact-link'), message: 'Contrast nearly passed' }, own('contact-link')]);
      expect(twice.findings.map((f) => [f.render?.element, f.render?.exceptable, f.message])).toEqual([['contact-link', { name: 'contact-link' }, 'Contrast failed; Contrast nearly passed']]);
      expect(covered(twice, ['contact-link'])).toEqual([true]);
    });

    // review 1 of #219, finding 9: one message spoke of both, and neither said what to do
    const MOVED = 'the app\'s own tree did not show the element gone once both before and after it was judged. Either it came, went or moved meanwhile: let it stand still in this state; or a web view or the system draws it: then only `elements: all` covers it';
    const UNREAD = 'the screen\'s tree could not be read when it was judged, so nothing shows that its accessibilityIdentifier is its alone; run the check again';
    it('a tree that could not be read is told apart from an element the tree does not show, each with what to do', () => {
      expect(called(own('gone', 0))).toEqual([{ refused: MOVED }]);
      expect(called({ ...own('gone', 0), treeUnread: true })).toEqual([{ refused: UNREAD }]);
      // what the tree that was read shows stays said
      expect(called({ ...own('row', 2), treeUnread: true })).toEqual([{ refused: '2 elements of the screen have its accessibilityIdentifier; give each one of its own' }]);
      const lost = { ...labelled('Open'), elementNumber: 0, treeUnread: true as const };
      expect(read([lost]).findings[0]!.render!.unplaced).toBe('the screen\'s tree could not be read when it was judged, so nothing shows which of the elements printed as button:Open it is on; run the check again');
      expect(read([lost, { ...lost, message: 'another' }]).detail).toBe('2 findings of ios/a11y-contrast are on elements printed as button:Open, and the screen\'s tree could not be read when they were judged, so nothing shows which element each is on; run the check again');
    });

    // review 2 of #219, finding 6
    it('an element that could not be read keeps that the tree could not be read either, and to run the check again', () => {
      const lost = audit('', { identifier: '', identifierCount: 0, lookalikeCount: 0, elementNumber: 0 });
      const unread = { ...lost, treeUnread: true as const };
      const refused = 'the runner could not read which element it is, and the screen\'s tree could not be read when it was judged; run the check again';
      const unplaced = 'the screen\'s tree could not be read when it was judged, so nothing shows which element it is on; run the check again';
      for (const issues of [[unread], [unread, unread], [lost, unread]]) {
        const { findings } = read(issues);
        expect(findings.map((f) => [f.render?.element, f.render?.exceptable, f.render?.unplaced])).toEqual([['', { refused }, unplaced]]);
        expect(() => withAccepted({ version: 1, entries: [] }, [...fingerprintAll(findings)].map(([f, p]) => ({ ...f, ...p, baselined: false })), 'IZZY: test input', '2026-12-25')).toThrow(/names no element/);
      }
      expect(read([{ ...unread, rule: 'ios/a11y-raw-4' }]).findings[0]!.render).toMatchObject({ unplaced }); // no exception for that rule
      expect(read([lost]).findings[0]!.render!.unplaced).toBeUndefined();
    });

    it('nothing, with the reason, in every other case', () => {
      expect(called(labelled('Open'))).toEqual([NO_ID]);
      expect(called(own('card-link', 3))).toEqual([{ refused: '3 elements of the screen have its accessibilityIdentifier; give each one of its own' }]);
      expect(called(own('gone', 0))).toEqual([{ refused: MOVED }]);
      expect(called(own('izzy-ds.canvas|state=Button/default|scheme=light'))).toEqual([{ refused: 'it is the gallery\'s canvas, the whole screen' }]);
      expect(called(audit('', { identifier: '', identifierCount: 0, lookalikeCount: 0 }))).toEqual([{ refused: 'the runner could not read which element it is' }]);
      expect(called(audit('', { identifier: '', identifierCount: 0, lookalikeCount: 0 }), audit('', { identifier: '', identifierCount: 0, lookalikeCount: 0 }))).toEqual([{ refused: 'the runner could not read which element it is' }]);
    });

    // review 2 of #206, finding 4: nobody can see such a name in a report, or tell it from another
    it('nothing when the identifier is only white space; a name with spaces in or around it stays as it is', () => {
      for (const blank of [' ', '   ', '\t\n', '\u00A0']) {
        expect(called(own(blank))).toEqual([{ refused: 'its accessibilityIdentifier is only white space; give it one that no other element of the screen has' }]);
        expect(covered(read([own(blank)]), [blank])).toEqual([false]);
      }
      expect(called(own(' contact link '))).toEqual([{ name: ' contact link ' }]);
      expect(covered(read([own(' contact link ')]), [' contact link '])).toEqual([true]);
      expect(covered(read([own(' contact link ')]), ['contact link'])).toEqual([false]);
    });

    it('nothing when the project\'s copy of the test kit is older, reports no identifiers or does not prove them: the reason names the update', () => {
      const older = { refused: 'this project\'s copy of the test kit is older than this izzy-ds and doesn\'t show that an accessibilityIdentifier is this element\'s alone; run npx izzy-ds@0.0.0 update' };
      expect(called(audit('contact-link'), audit('button:Open'))).toEqual([older, older]);
      // the kit before #208 counted identifiers in one tree, after the audit, and no element printed as one
      expect(called(audit('contact-link', { identifier: 'contact-link', identifierCount: 1 }))).toEqual([older]);
      expect(covered(read([audit('contact-link')]), ['contact-link'])).toEqual([false]);
      expect(covered(read([audit('contact-link')]), 'all')).toEqual([true]);
    });

    // #208, case 2: a team copies `button:Open`, the printed name of a button without an identifier, into its exception, and
    // another control has that text as its accessibilityIdentifier. What the exception `['button:Open']` does in each state:
    describe('an identifier that is also the printed name of an element without one', () => {
      const LISTED = ['button:Open'];
      const BOTH = 'this element has the accessibilityIdentifier button:Open, and an element without one (button, label "Open") is printed as button:Open too; give that one an accessibilityIdentifier, or rename this one\'s';
      const NONE_GIVEN = NO_ID.refused;

      it('both on the screen: refused, each with what to do, whichever fails', () => {
        const [literal, unnamed] = [own('button:Open', 1, 1), labelled('Open')];
        for (const [issues, why] of [[[literal], [BOTH]], [[unnamed], [NONE_GIVEN]], [[unnamed, literal], [NONE_GIVEN, BOTH]], [[literal, unnamed], [BOTH, NONE_GIVEN]]] as const) {
          const r = read(issues.map((i, n) => ({ ...i, elementNumber: n + 1 }))); // as the kit numbers the two, which print alike
          expect(r.findings.map((f) => f.render!.exceptable)).toEqual(why.map((refused) => ({ refused })));
          expect(covered(r, LISTED)).toEqual(issues.map(() => false));
          // and the exception's own line says why it names neither, also for the one printed `button:Open (2)`
          const says = misnamed(exception(LISTED), [r]);
          for (const w of why) expect(says).toContain(w);
        }
        expect(called(own('button:Open', 1, 3))).toEqual([{ refused: expect.stringContaining('and 3 elements without one (button, label "Open") are printed as button:Open too; give those an accessibilityIdentifier') as string }]);
      });

      it('only the control whose identifier it literally is: covered', () => {
        const r = read([own('button:Open')]);
        expect([called(own('button:Open')), covered(r, LISTED), misnamed(exception(LISTED), [r])]).toEqual([[{ name: 'button:Open' }], [true], undefined]);
      });

      it('only the button without an identifier: the exception covers nothing, and its line says why', () => {
        const r = read([labelled('Open')]);
        expect([covered(r, LISTED), misnamed(exception(LISTED), [r])]).toEqual([[false], `it can't name button:Open: ${NONE_GIVEN}`]);
      });

      it('identifiers of the form role:text that real apps have are names like any other', () => {
        for (const id of ['tab:home', 'cell:3', 'link:failed', 'group:tools']) expect(called(own(id))).toEqual([{ name: id }]);
      });
    });

    it('two controls of one label: an exception made for the first does not cover the finding when it moves to the second', () => {
      // the only finding, on the first control in one run and on the second in the next: the report reads the same
      const [before, after] = [read([labelled('Open')]), read([labelled('Open')])];
      expect([before, after].map((r) => covered(r, ['button:Open']))).toEqual([[false], [false]]);
      // with an identifier each, the exception stays with the first
      expect([covered(read([own('open-first')]), ['open-first']), covered(read([own('open-second')]), ['open-first'])]).toEqual([[true], [false]]);
    });

    it('is asked in each unit by itself: unique in English and shared in French, it is refused in French', () => {
      const fr = planned('default', { ...DEFAULT, locale: 'fr' });
      expect(read([own('contact-link')]).findings[0]!.render!.exceptable).toEqual({ name: 'contact-link' });
      const shared = read([own('contact-link', 2)], fr);
      expect(shared.findings[0]!.render!.exceptable).toEqual({ refused: '2 elements of the screen have its accessibilityIdentifier; give each one of its own' });
      expect(covered(shared, ['contact-link'])).toEqual([false]);
    });

    it('is said only of a finding a spec could except, and changes no element, message or id', () => {
      const issues = [{ rule: 'ios/target-size', message: 'm', element: 'button:x' }, { rule: 'ios/a11y-raw-4', message: 'm', element: 'button:x', identifier: '', identifierCount: 0, lookalikeCount: 0 }];
      expect(called(...issues)).toEqual([undefined, undefined]);
      const [today, older] = [read([own('contact-link', 2), labelled('Open')]), read([audit('contact-link'), audit('button:Open')])];
      expect(today.findings.map((f) => [f.render?.element, f.message])).toEqual(older.findings.map((f) => [f.render?.element, f.message]));
      expect([...fingerprintAll(today.findings).values()].map((f) => f.id)).toEqual([...fingerprintAll(older.findings).values()].map((f) => f.id));
    });
  });

  // the same defect by another road: a name is not unique, so two buttons without identifier or label are both "button:".
  // The kit reports each one's number among all the elements of that name on the screen, failing or not (#208, case 5)
  describe('elements of one name', () => {
    const small = (element: string, elementNumber?: number, message = '20×20 pt is under 44×44 pt') => ({ rule: 'ios/target-size', message, element, ...(elementNumber === undefined ? {} : { elementNumber }) });
    const read = (issues: UnitReport['issues'], over: Partial<UnitReport> = {}) => byId(reportToResults([u], report(ran(u, { issues, ...over })), null, CTX)).get(u.id)!;
    const elements = (r: CheckUnitResult) => r.findings.map((f) => f.render?.element);
    const ids = (r: CheckUnitResult) => [...fingerprintAll(r.findings).values()].map((f) => f.id);

    it('the second one keeps its name and its baseline id when the first stops failing', () => {
      const both = read([small('button:', 1), small('button:', 2)]);
      const second = read([small('button:', 2)]);
      expect([elements(both), elements(second)]).toEqual([['button:', 'button: (2)'], ['button: (2)']]);
      expect(ids(second)).toEqual([ids(both)[1]]);
      expect(ids(read([small('button:', 1)]))).toEqual([ids(both)[0]]);
      expect([both.outcome, second.outcome]).toEqual(['fail', 'fail']);
    });

    it('whatever order the audit raised them in, and whichever rule fails on which', () => {
      const trait = { ...small('button:', 2), rule: 'ios/a11y-raw-4' };
      expect(elements(read([small('button:', 3), trait, small('button:', 1)]))).toEqual(['button: (3)', 'button: (2)', 'button:']);
    });

    it('two results of one rule on one element are one finding that says both', () => {
      const r = read([small('button:', 2, 'b'), small('button:', 2, 'a'), small('button:', 2, 'b'), small('button:', 1, 'c')]);
      expect(r.findings.map((f) => [f.render?.element, f.message])).toEqual([['button: (2)', 'a; b'], ['button:', 'c']]);
      expect(r.outcome).toBe('fail');
    });

    // where the kit can't know the place, two findings of one name are an error of the unit: nothing tells which is which
    it('two whose numbers the kit could not tell are an error that says so, and keep what was found', () => {
      const r = read([small('button:', 0, 'b'), small('button:', 0, 'a'), small('button:', 2, 'c'), small('link:Open', 0, 'd')]);
      expect(r.outcome).toBe('error');
      expect(r.detail).toBe('2 findings of ios/target-size are on elements printed as button:, and the test kit could not tell which element each is on; give each of those elements an accessibilityIdentifier of its own');
      expect(r.findings.map((f) => [f.render?.element, f.message])).toEqual([['button:', 'a; b'], ['button: (2)', 'c'], ['link:Open', 'd']]);
      expect(new Set(ids(r)).size).toBe(3); // `check` would drop every finding of a unit in which two have one id
    });

    it('one whose number is not known, beside the first of its name, is that error too', () => {
      const r = read([small('button:', 1, 'a'), small('button:', 0, 'b')]);
      expect([r.outcome, r.findings.map((f) => [f.render?.element, f.message])]).toEqual(['error', [['button:', 'a; b']]]);
    });

    it('from a kit copy older than izzy-ds, which reports no number: the error says to run update', () => {
      const r = read([small('button:', undefined, 'b'), small('button:', undefined, 'a'), small('link:Open')]);
      expect(r.outcome).toBe('error');
      expect(r.detail).toBe('2 findings of ios/target-size are on elements printed as button:, and this project\'s copy of the test kit is older than this izzy-ds and does not say which element each is on; run npx izzy-ds@0.0.0 update');
      expect(r.findings.map((f) => [f.render?.element, f.message])).toEqual([['button:', 'a; b'], ['link:Open', '20×20 pt is under 44×44 pt']]);
      // one of a name is a finding as before, and so is one of each of two rules
      expect(read([small('button:'), { ...small('button:'), rule: 'ios/a11y-raw-4' }])).toMatchObject({ outcome: 'fail', findings: [{ render: { element: 'button:' } }, { render: { element: 'button:' } }] });
    });

    // review 1 of #219, finding 3: such a finding is printed as the first element of its name, and a baseline would take it for that
    it('one alone whose place is not known keeps its name, and no baseline can hold it; the reason says what to do', () => {
      const accept = (r: CheckUnitResult) => () => withAccepted({ version: 1, entries: [] }, [...fingerprintAll(r.findings)].map(([f, p]) => ({ ...f, ...p, baselined: false })), 'IZZY: test input', '2026-12-25');
      const could = 'the test kit could not tell which of the elements printed as button: it is on; give the element an accessibilityIdentifier that no other element of the screen has';
      const older = 'this project\'s copy of the test kit is older than this izzy-ds and does not say which of the elements printed as button: it is on; run npx izzy-ds@0.0.0 update';
      for (const [issues, why] of [
        [[small('button:', 0)], could], [[small('button:')], older],
        [[small('button:', 1), small('button:', 0)], could], [[small('button:', 0), small('button:', 1)], could], // told as one finding, which is on either
      ] as const) {
        const r = read([...issues]);
        expect([elements(r), r.findings.map((f) => f.render?.unplaced)]).toEqual([['button:'], [why]]);
        expect(accept(r)).toThrow(why);
      }
      const known = read([small('button:', 1), small('button:', 2)]);
      expect(known.findings.map((f) => f.render?.unplaced)).toEqual([undefined, undefined]);
      expect(accept(known)).not.toThrow();
    });

    it('a unit that is an error already says both reasons', () => {
      const r = read([small('button:'), small('button:')], { status: 'error', detail: 'test input: element snapshot failed', audits: [], snapshot: 'skipped' });
      expect([r.outcome, r.detail]).toEqual(['error', expect.stringMatching(/^test input: element snapshot failed; 2 findings of ios\/target-size are .*; run npx izzy-ds@0\.0\.0 update$/)]);
    });
  });

  it('the stopped unit names the launch it was in, before how the runner ended; at launch 0 there is none to name', () => {
    const at = (launches: number, crash: string | null) =>
      reportToResults([u], report(ran(u, { status: 'error', detail: 'the runner stopped during this unit', audits: [], launches })), crash, CTX).map((r) => r.detail);
    const crash = 'the runner timed out after 60 min';
    expect(at(3, crash)).toEqual(Array(2).fill(`the runner stopped during this unit, in launch 3 (${crash})`));
    expect(at(3, null)).toEqual(Array(2).fill('the runner stopped during this unit, in launch 3'));
    expect(at(0, crash)).toEqual(Array(2).fill(`the runner stopped during this unit (${crash})`));
  });

  it('the stopped unit adds how the runner ended', () => {
    const r = reportToResults([u], report(ran(u, { status: 'error', detail: 'the runner stopped during this unit', audits: [], launches: 0 })), 'the runner timed out after 60 min', CTX);
    expect(r[0]!.detail).toBe('the runner stopped during this unit (the runner timed out after 60 min)');
  });

  it('snapshot recorded is not-run; skipped off the pinned Xcode is not-run requiring the CI environment', () => {
    const rec = byId(reportToResults([u], report(ran(u, { snapshot: 'recorded' })), null, { ...CTX, record: 'missing' })).get(snap)!;
    expect([rec.outcome, rec.detail]).toEqual(['not-run', 'snapshot recorded; run again to compare']);
    const off: ReportContext = { ...CTX, compare: false, xcode: '27.1' };
    const skip = byId(reportToResults([u], report(ran(u, { snapshot: 'skipped' })), null, off)).get(snap)!;
    expect(skip).toEqual({
      unit: snap, scope: 'ios', stage: 'rendered', outcome: 'not-run', findings: [], requires: 'ci-environment',
      detail: 'snapshots compare only on Xcode 27.0 with iPhone 17 iOS 27.0; this machine has Xcode 27.1',
    });
  });

  // the relaunch rule: a state iOS draws a hair apart from launch to launch says how many launches its picture took
  it('a comparison says the launches it took when that is more than one, and from the fourth on what to do about it', () => {
    const at = (launches: number) => byId(reportToResults([u], report(ran(u, { launches })), null, CTX)).get(snap)!;
    expect(at(1)).toEqual({ unit: snap, scope: 'ios', stage: 'rendered', outcome: 'pass', findings: [] });
    for (const n of [2, 3]) expect([at(n).outcome, at(n).detail, at(n).advice]).toEqual(['pass', `matched on launch ${n}`, undefined]);
    for (const n of [4, 5]) {
      expect([at(n).outcome, at(n).detail, at(n).advice]).toEqual(['pass', `matched on launch ${n}`, `matched on launch ${n}: the reference may show the less common rendering; record it again`]);
    }
  });

  it('a failed comparison keeps its finding and says the launches it took', () => {
    const issues = [{ rule: 'ios/snapshot-mismatch', message: 'test input: no match in 5 launches', element: 'snapshot' }];
    const r = byId(reportToResults([u], report(ran(u, { launches: 5, issues })), null, CTX));
    expect([r.get(snap)!.outcome, r.get(snap)!.detail, r.get(snap)!.findings.length]).toEqual(['fail', 'compared on 5 launches', 1]);
    expect(r.get(snap)!.advice).toBeUndefined(); // the finding's message says it
    expect(r.get(u.id)!.detail).toBeUndefined();
  });

  it('a recording names the state whose launches differed', () => {
    const at = (launches: number) => byId(reportToResults([u], report(ran(u, { snapshot: 'recorded', launches })), null, { ...CTX, record: 'all' })).get(snap)!;
    expect(at(2).detail).toBe('snapshot recorded; run again to compare');
    expect([at(5).outcome, at(5).detail]).toEqual(['not-run', 'snapshot recorded: 5 launches drew it a hair apart, and the rendering seen most often was written; run again to compare']);
  });

  it('a snapshot answer that contradicts the plan is error, never a pass', () => {
    expect(byId(reportToResults([u], report(ran(u, { snapshot: 'skipped' })), null, CTX)).get(snap)!.outcome).toBe('error');
    expect(byId(reportToResults([u], report(ran(u, { snapshot: 'compared' })), null, { ...CTX, compare: false })).get(snap)!.outcome).toBe('error');
  });

  it('a ran unit whose audits miss a type it should have judged is error, not a pass', () => {
    const r = reportToResults([u], report(ran(u, { audits: NO_DT })), null, CTX);
    expect(r[0]!.outcome).toBe('error');
    expect(r[0]!.detail).toMatch(/dynamic-type/);
    const big = planned('default', LARGEST);
    expect(reportToResults([big], report(ran(big)), null, CTX)[0]!.outcome).toBe('pass');
  });

  it('a ran unit that is wrong in itself (an audit type not judged, a rule of nobody\'s) keeps every finding it reported, each in its own unit', () => {
    const contrast = { rule: 'ios/a11y-contrast', message: 'Contrast failed', element: 'button:Send' };
    const mismatch = { rule: 'ios/snapshot-mismatch', message: 'm', element: 'snapshot' };
    const stranger = { rule: 'web/x', message: 'm', element: 'e' };
    const partial = 'the runner says this unit ran, but these audit types were not judged: dynamic-type';
    const nobodys = 'the runner reported an issue with rule "web/x", which is not an ios/ rule';
    for (const [over, detail] of [
      [{ audits: NO_DT, issues: [contrast, mismatch] }, partial],
      [{ issues: [contrast, mismatch, stranger] }, nobodys],
      [{ audits: NO_DT, issues: [contrast, mismatch, stranger] }, `${partial}; ${nobodys}`],
    ] as const) {
      const r = byId(reportToResults([u], report(ran(u, { ...over, audits: 'audits' in over ? [...over.audits] : ALL7, issues: [...over.issues] })), null, CTX));
      expect([r.get(u.id)!.outcome, r.get(u.id)!.detail, r.get(u.id)!.findings.map((f) => f.rule)]).toEqual(['error', detail, ['ios/a11y-contrast']]);
      expect([r.get(snap)!.outcome, r.get(snap)!.detail, r.get(snap)!.findings.map((f) => f.rule)]).toEqual(['error', detail, ['ios/snapshot-mismatch']]);
    }
  });

  it('a report entry nobody planned is an error unit, not dropped; a unit reported twice is error', () => {
    const stray = { ...ran(u), id: 'ios:rendered:Ghost/default@izzy,light,ltr,default,en' };
    const r = byId(reportToResults([u], report(ran(u), stray), null, CTX));
    expect(r.get(REPORT_UNIT)!.outcome).toBe('error');
    expect(r.get(REPORT_UNIT)!.detail).toContain('Ghost/default');
    expect(r.get(u.id)!.outcome).toBe('pass');
    const twice = reportToResults([u], report(ran(u), ran(u)), null, CTX);
    expect(twice.every((x) => x.outcome === 'error' && /twice/.test(x.detail!))).toBe(true);
  });

  it('an issue whose rule is not an ios/ rule is error', () => {
    const r = reportToResults([u], report(ran(u, { issues: [{ rule: 'web/x', message: 'm', element: 'e' }] })), null, CTX);
    expect(r[0]!.outcome).toBe('error');
  });

  it('keeps the planned order', () => {
    const b = planned('pressed');
    const r = reportToResults([u, b], report(ran(b), ran(u)), null, CTX);
    expect(r.map((x) => x.unit)).toEqual([u.id, snap, b.id, `${b.id}#snapshot`]);
    expect(configKey(DEFAULT)).toBe('izzy,light,ltr,default,en');
  });
});
