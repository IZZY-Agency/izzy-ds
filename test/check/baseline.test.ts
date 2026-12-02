// Every rule, file, selector, snippet, message, reason and date below is a test input.
import { access } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BASELINE_PATH,
  BaselineError,
  REASON,
  fingerprintAll,
  loadBaseline,
  normaliseSnippet,
  parseBaseline,
  pruned,
  saveBaseline,
  serializeBaseline,
  splitSuppressions,
  withAccepted,
  type Baseline,
  type BaselineEntry,
  type FingerprintedFinding,
} from '../../src/check/baseline.js';
import { readTextSafe, sha256 } from '../../src/core/safe-fs.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../src/core/types.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const cleanup: string[] = [];
async function repo(files: Record<string, string> = {}): Promise<string> {
  const root = await makeRepo(files);
  cleanup.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

const REASON_OK = 'Jane Doe: legacy colour, wave 3'; // test input
const DATE = '2026-10-26'; // test input

const source = (over: Partial<Finding> = {}): Finding => ({
  rule: 'web/registry-only',
  scope: 'web',
  stage: 'source',
  message: 'raw colour #ff0000; use a token',
  file: 'src/button.css',
  line: 3,
  symbol: '.button',
  snippet: 'color: #ff0000;',
  ...over,
});

const CONFIG: RenderConfig = { brand: 'izzy', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'en' };
const rendered = (over: Partial<Finding> = {}, render: Partial<NonNullable<Finding['render']>> = {}): Finding => ({
  rule: 'ios/a11y-label',
  scope: 'ios',
  stage: 'rendered',
  message: 'the button has no accessibility label',
  render: { component: 'Button', state: 'disabled', config: CONFIG, element: 'button.icon', check: 'a11y', ...render },
  ...over,
});

const one = (f: Finding) => {
  const fp = fingerprintAll([f]).get(f);
  if (!fp) throw new Error('no fingerprint');
  return fp;
};
const fingerprinted = (f: Finding): FingerprintedFinding => ({ ...f, ...one(f), baselined: false });
const entryOf = (f: Finding, reason = REASON_OK, added = DATE): BaselineEntry => {
  const { id, identity } = one(f);
  return { id, scope: f.scope, stage: f.stage, identity, message: f.message, reason, added };
};
const json = (b: unknown): string => JSON.stringify(b, null, 2);

function rejection(text: string): BaselineError {
  try {
    parseBaseline(text);
  } catch (err) {
    expect(err).toBeInstanceOf(BaselineError);
    return err as BaselineError;
  }
  throw new Error('parseBaseline accepted the input');
}

describe('identity', () => {
  it('a source finding keeps its id when its line number changes', () => {
    const before = source({ line: 3 });
    const after = source({ line: 41 });
    expect(one(after).id).toBe(one(before).id);
    expect(one(after).identity).toEqual(one(before).identity);
    expect(one(before).id).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('the source id is sha256 of the tuple [source, rule, file, symbol, snippetHash, occurrence]', () => {
    const f = source();
    const snippetHash = sha256(normaliseSnippet('color: #ff0000;'));
    expect(one(f)).toEqual({
      id: sha256(JSON.stringify(['source', 'web/registry-only', 'src/button.css', '.button', snippetHash, 0])),
      identity: { kind: 'source', rule: 'web/registry-only', file: 'src/button.css', symbol: '.button', snippetHash, occurrence: 0 },
    });
  });

  it('a source finding without file, symbol or snippet uses empty strings for them', () => {
    const f: Finding = { rule: 'core/freshness', scope: 'core', stage: 'freshness', message: 'tokens-dist is stale' };
    const snippetHash = sha256('');
    expect(one(f)).toEqual({
      id: sha256(JSON.stringify(['source', 'core/freshness', '', '', snippetHash, 0])),
      identity: { kind: 'source', rule: 'core/freshness', file: '', symbol: '', snippetHash, occurrence: 0 },
    });
  });

  it('a different rule, file, symbol or snippet gives a different id', () => {
    const base = one(source()).id;
    const variants = [
      source({ rule: 'web/no-raw-colour' }),
      source({ file: 'src/card.css' }),
      source({ symbol: '.button:hover' }),
      source({ snippet: 'color: #ff0001;' }),
    ];
    const ids = variants.map((f) => one(f).id);
    expect(ids).not.toContain(base);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('two identical violations in one selector get occurrences 0 and 1 and distinct ids, and shuffling the input changes neither', () => {
    const first = source({ line: 3 });
    const second = source({ line: 7 });
    const other = source({ symbol: '.card', line: 1 });
    const forward = fingerprintAll([first, second, other]);
    const shuffled = fingerprintAll([other, second, first]);
    const occ = (m: typeof forward, f: Finding) => (m.get(f)?.identity as { occurrence?: number } | undefined)?.occurrence;
    expect(occ(forward, first)).toBe(0);
    expect(occ(forward, second)).toBe(1);
    expect(occ(forward, other)).toBe(0);
    expect(forward.get(first)?.id).not.toBe(forward.get(second)?.id);
    for (const f of [first, second, other]) expect(shuffled.get(f)).toEqual(forward.get(f));
  });

  it('occurrences are ordered by (line ?? 0, message) within a group', () => {
    const noLine = source({ line: undefined, message: 'b' });
    const lineOneB = source({ line: 1, message: 'b' });
    const lineOneA = source({ line: 1, message: 'a' });
    const m = fingerprintAll([lineOneB, lineOneA, noLine]);
    const occ = (f: Finding) => (m.get(f)?.identity as { occurrence: number }).occurrence;
    expect([occ(noLine), occ(lineOneA), occ(lineOneB)]).toEqual([0, 1, 2]);
  });

  it('twins that differ only by a reasoned suppression get the same ids whatever their input order', () => {
    const plain = source({ line: 3 });
    const suppressed = source({ line: 3, suppression: { marker: 'stylelint-disable-next-line', reason: 'legacy brand colour' } });
    const ab = fingerprintAll([plain, suppressed]);
    const ba = fingerprintAll([suppressed, plain]);
    expect(ba.get(plain)).toEqual(ab.get(plain));
    expect(ba.get(suppressed)).toEqual(ab.get(suppressed));
    expect(ab.get(plain)?.id).not.toBe(ab.get(suppressed)?.id);
  });

  it('ties after the message are broken by suppression marker, then reason, then the whole finding, never by input order', () => {
    const occ = (m: ReturnType<typeof fingerprintAll>, f: Finding) => (m.get(f)?.identity as { occurrence: number }).occurrence;
    const eslint = source({ line: 3, suppression: { marker: 'eslint-disable-line', reason: 'zzz' } });
    const stylelint = source({ line: 3, suppression: { marker: 'stylelint-disable-line', reason: 'aaa' } });
    for (const m of [fingerprintAll([stylelint, eslint]), fingerprintAll([eslint, stylelint])]) {
      expect([occ(m, eslint), occ(m, stylelint)]).toEqual([0, 1]);
    }
    const alpha = source({ line: 3, suppression: { marker: 'eslint-disable-line', reason: 'alpha' } });
    const beta = source({ line: 3, suppression: { marker: 'eslint-disable-line', reason: 'beta' } });
    for (const m of [fingerprintAll([beta, alpha]), fingerprintAll([alpha, beta])]) {
      expect([occ(m, alpha), occ(m, beta)]).toEqual([0, 1]);
    }
    // equal in everything above; only the stage differs
    const asSource = source({ line: 3 });
    const asSpec = source({ line: 3, stage: 'spec' });
    const forward = fingerprintAll([asSource, asSpec]);
    const backward = fingerprintAll([asSpec, asSource]);
    expect(backward.get(asSource)).toEqual(forward.get(asSource));
    expect(backward.get(asSpec)).toEqual(forward.get(asSpec));
  });

  it('a Finding object passed twice is counted once, so occurrences stay 0..n-1', () => {
    const first = source({ line: 3 });
    const second = source({ line: 7 });
    const m = fingerprintAll([first, first, second]);
    expect(m.size).toBe(2);
    expect((m.get(second)?.identity as { occurrence: number }).occurrence).toBe(1);
  });

  it('snippets differing only in whitespace or CRLF get the same id', () => {
    const a = source({ snippet: 'color: #ff0000;\nbackground: red;' });
    const b = source({ snippet: '  color:   #ff0000;\r\n\tbackground: red;  ' });
    const c = source({ snippet: 'color: #ff0000; background: red;' });
    expect(one(b).id).toBe(one(a).id);
    expect(one(c).id).toBe(one(a).id);
  });

  it('normaliseSnippet applies NFC, turns CRLF into LF, collapses whitespace runs and trims', () => {
    expect(normaliseSnippet('  cafe\u0301 \r\n\t  x  ')).toBe('caf\u00e9 x');
    expect(normaliseSnippet('a\r\nb')).toBe('a b');
    expect(normaliseSnippet('')).toBe('');
  });

  it('a rendered id changes when any RenderConfig field or the element changes', () => {
    const base = one(rendered()).id;
    const variants = [
      rendered({}, { config: { ...CONFIG, brand: 'acme' } }),
      rendered({}, { config: { ...CONFIG, appearance: 'light' } }),
      rendered({}, { config: { ...CONFIG, direction: 'ltr' } }),
      rendered({}, { config: { ...CONFIG, textSize: 'default' } }),
      rendered({}, { config: { ...CONFIG, locale: 'ar' } }),
      rendered({}, { element: 'button.label' }),
    ];
    const ids = variants.map((f) => one(f).id);
    expect(ids).not.toContain(base);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the rendered id is sha256 of [rendered, rule, platform, component, state, five config fields, element]', () => {
    expect(one(rendered())).toEqual({
      id: sha256(JSON.stringify(['rendered', 'ios/a11y-label', 'ios', 'Button', 'disabled', 'izzy', 'dark', 'rtl', 'largest', 'en', 'button.icon'])),
      identity: { kind: 'rendered', rule: 'ios/a11y-label', platform: 'ios', component: 'Button', state: 'disabled', config: CONFIG, element: 'button.icon' },
    });
  });

  it('a rendered id ignores the check, message and line; a missing element is the empty string', () => {
    const base = one(rendered()).id;
    expect(one(rendered({ message: 'other words', line: 9 }, { check: 'targets' })).id).toBe(base);
    expect((one(rendered({}, { element: undefined })).identity as { element: string }).element).toBe('');
  });

  it('a finding with render on the core scope, or a platform finding without render, is a source identity', () => {
    const coreRender = rendered({ scope: 'core', rule: 'core/x' });
    expect(one(coreRender).identity.kind).toBe('source');
    expect(one(source()).identity.kind).toBe('source');
  });
});

describe('parseBaseline', () => {
  const valid = (): { version: 1; entries: Record<string, unknown>[] } => ({
    version: 1,
    entries: [entryOf(source()) as unknown as Record<string, unknown>],
  });
  const withEntry = (patch: (e: Record<string, unknown>) => void): string => {
    const b = valid();
    patch(b.entries[0] as Record<string, unknown>);
    return json(b);
  };

  it('accepts a valid baseline with a source and a rendered entry', () => {
    const b: Baseline = { version: 1, entries: [entryOf(source()), entryOf(rendered())] };
    expect(parseBaseline(json(b))).toEqual(b);
  });

  it("rejects, naming the field: no reason, reason 'because', reason 'Jane:\\nreason' and 'Jane: a\\nb' (test inputs), duplicate ids, an id that doesn't match its identity, an unknown key (field 'entries.0.extra'), added '26/10/2026', identity.file '/abs/a.css' (field 'entries.0.identity.file')", () => {
    expect(rejection(withEntry((e) => delete e.reason)).field).toBe('entries.0.reason');
    expect(rejection(withEntry((e) => (e.reason = 'because'))).field).toBe('entries.0.reason');
    expect(rejection(withEntry((e) => (e.reason = 'Jane:\nreason'))).field).toBe('entries.0.reason');
    expect(rejection(withEntry((e) => (e.reason = 'Jane: a\nb'))).field).toBe('entries.0.reason');

    const dup = valid();
    dup.entries.push({ ...(dup.entries[0] as Record<string, unknown>) });
    const dupErr = rejection(json(dup));
    expect(dupErr.field).toBe('entries.1.id');
    expect(dupErr.message).toMatch(/duplicate/);

    const mismatch = withEntry((e) => (e.id = one(source({ symbol: '.card' })).id));
    const mismatchErr = rejection(mismatch);
    expect(mismatchErr.field).toBe('entries.0.id');
    expect(mismatchErr.message).toMatch(/identity/);

    // an id that is unchanged while its identity was edited by hand
    const edited = withEntry((e) => ((e.identity as Record<string, unknown>).occurrence = 1));
    expect(rejection(edited).field).toBe('entries.0.id');

    expect(rejection(withEntry((e) => (e.extra = true))).field).toBe('entries.0.extra');
    expect(rejection(withEntry((e) => (e.added = '26/10/2026'))).field).toBe('entries.0.added');
    expect(rejection(withEntry((e) => ((e.identity as Record<string, unknown>).file = '/abs/a.css'))).field).toBe(
      'entries.0.identity.file',
    );
  });

  it('rejects an unknown key inside the identity and an unknown top-level key, and accepts an empty file', () => {
    expect(rejection(withEntry((e) => ((e.identity as Record<string, unknown>).line = 3))).field).toBe('entries.0.identity.line');
    expect(rejection(json({ ...valid(), note: 'x' })).field).toBe('note');
    const noFile = entryOf(source({ file: undefined }));
    expect(parseBaseline(json({ version: 1, entries: [noFile] })).entries[0]?.identity).toMatchObject({ file: '' });
  });

  it('rejects a calendar date that does not exist, a wrong version, and text that is not JSON', () => {
    expect(rejection(withEntry((e) => (e.added = '2026-02-30'))).field).toBe('entries.0.added');
    expect(rejection(json({ ...valid(), version: 2 })).field).toBe('version');
    expect(rejection('{ not json').field).toBe('(root)');
    expect(rejection('null').field).toBe('(root)');
  });

  it('REASON accepts "<who decided>: <why>" on one line only', () => {
    expect(REASON.test(REASON_OK)).toBe(true);
    expect(REASON.test('Jane: why: because the brand says so')).toBe(true);
    for (const bad of ['because', ': why', 'Jane:', 'Jane:   ', 'Jane:\nreason', 'Jane: a\nb', 'Ja\nne: a']) {
      expect(REASON.test(bad), bad).toBe(false);
    }
  });

  it('REASON rejects control characters and line separators anywhere, the isRepoPath rule plus U+2028/U+2029', () => {
    const bad = [
      'Jane: ok\r',
      'Jane: ok\u2028x',
      'Jane: ok\u2029x',
      'Jane:\treason',
      'Jane: a\tb',
      'Ja\u0000ne: x',
      'Jane\u001b: x',
      'Jane: x\u007f',
    ];
    for (const r of bad) expect(REASON.test(r), JSON.stringify(r)).toBe(false);
    expect(rejection(withEntry((e) => (e.reason = 'Jane: ok\r'))).field).toBe('entries.0.reason');
    expect(rejection(withEntry((e) => (e.reason = 'Jane: ok\u2028x'))).field).toBe('entries.0.reason');
  });

  it('REASON rejects a 100 000-character reason without a colon in linear time', () => {
    const start = performance.now();
    expect(REASON.test('a'.repeat(100_000))).toBe(false);
    expect(REASON.test(`${' '.repeat(100_000)}a`)).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("a rendered identity needs stage 'rendered' and the scope of its platform", () => {
    const e = entryOf(rendered());
    expect(e.scope).toBe('ios');
    expect(rejection(json({ version: 1, entries: [{ ...e, stage: 'source' }] })).field).toBe('entries.0.stage');
    expect(rejection(json({ version: 1, entries: [{ ...e, scope: 'web' }] })).field).toBe('entries.0.scope');
    expect(rejection(json({ version: 1, entries: [{ ...e, scope: 'core' }] })).field).toBe('entries.0.scope');
    // only rendered identities are tied to a scope and stage
    const s = entryOf(source());
    expect(parseBaseline(json({ version: 1, entries: [{ ...s, scope: 'core', stage: 'spec' }] })).entries).toHaveLength(1);
  });

  it('a rendered identity needs a non-empty element', () => {
    // its id matches its identity, so the element rule alone refuses it
    const noElement = entryOf(rendered({}, { element: undefined }));
    expect(rejection(json({ version: 1, entries: [noElement] })).field).toBe('entries.0.identity.element');
  });
});

describe('loadBaseline / serializeBaseline / saveBaseline', () => {
  it('loadBaseline on a repo without the file returns { version: 1, entries: [] }', async () => {
    const root = await repo();
    expect(await loadBaseline(root)).toEqual({ version: 1, entries: [] });
  });

  it('loadBaseline rejects when .izzy-ds is a regular file (ENOTDIR): only a missing file is an empty baseline', async () => {
    const root = await repo({ '.izzy-ds': 'not a directory\n' });
    await expect(loadBaseline(root)).rejects.toMatchObject({ code: 'ENOTDIR' });
  });

  it('loadBaseline reads and validates the file', async () => {
    const b: Baseline = { version: 1, entries: [entryOf(source())] };
    expect(await loadBaseline(await repo({ [BASELINE_PATH]: json(b) }))).toEqual(b);
    await expect(loadBaseline(await repo({ [BASELINE_PATH]: '{"version":1}' }))).rejects.toBeInstanceOf(BaselineError);
  });

  it('serializeBaseline sorts by id, ends with one newline, and parse(serialize(b)) deep-equals b', () => {
    const entries = [entryOf(source()), entryOf(source({ symbol: '.card' })), entryOf(rendered())];
    const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const b: Baseline = { version: 1, entries: sorted };
    const text = serializeBaseline({ version: 1, entries: [...sorted].reverse() });
    expect(text).toBe(`${JSON.stringify(b, null, 2)}\n`);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(serializeBaseline(b)).toBe(text);
    expect(parseBaseline(text)).toEqual(b);
  });

  it('serializeBaseline writes keys in one order whatever order the objects were built in', () => {
    const e = entryOf(rendered());
    const id = e.identity as Extract<BaselineEntry['identity'], { kind: 'rendered' }>;
    const scrambled = {
      added: e.added,
      reason: e.reason,
      message: e.message,
      identity: {
        element: id.element,
        config: { locale: id.config.locale, textSize: id.config.textSize, direction: id.config.direction, appearance: id.config.appearance, brand: id.config.brand },
        state: id.state,
        component: id.component,
        platform: id.platform,
        rule: id.rule,
        kind: id.kind,
      },
      stage: e.stage,
      scope: e.scope,
      id: e.id,
    } as BaselineEntry;
    expect(serializeBaseline({ version: 1, entries: [scrambled] })).toBe(serializeBaseline({ version: 1, entries: [e] }));
  });

  it("saveBaseline writes serializeBaseline(b) to .izzy-ds/baseline.json, and throws BaselineError and writes nothing for an entry whose identity.file is '/abs/a.css'", async () => {
    const root = await repo();
    const b: Baseline = { version: 1, entries: [entryOf(rendered()), entryOf(source())] };
    await saveBaseline(root, b);
    expect(await readTextSafe(root, BASELINE_PATH)).toBe(serializeBaseline(b));

    const bad = entryOf(source());
    const badBaseline = { version: 1, entries: [{ ...bad, identity: { ...bad.identity, file: '/abs/a.css' } }] } as Baseline;
    const empty = await repo();
    const err = await saveBaseline(empty, badBaseline).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(BaselineError);
    expect((err as BaselineError).field).toBe('entries.0.identity.file');
    await expect(access(path.join(empty, BASELINE_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(path.join(empty, '.izzy-ds'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('saveBaseline throws BaselineError, not a TypeError, for an identity that is malformed at run time', async () => {
    const root = await repo();
    const e = entryOf(rendered());
    const noConfig = { version: 1, entries: [{ ...e, identity: { ...e.identity, config: undefined } }] } as unknown as Baseline;
    await expect(saveBaseline(root, noConfig)).rejects.toMatchObject({ name: 'BaselineError', field: 'entries.0.identity.config' });
    const noIdentity = { version: 1, entries: [{ ...e, identity: null }] } as unknown as Baseline;
    await expect(saveBaseline(root, noIdentity)).rejects.toMatchObject({ name: 'BaselineError', field: 'entries.0.identity' });
    await expect(access(path.join(root, BASELINE_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('withAccepted / pruned', () => {
  it("withAccepted adds an entry with the reason 'Jane Doe: legacy colour, wave 3' and date '2026-10-26', and skips ids already present", () => {
    const present = fingerprinted(source());
    const fresh = fingerprinted(rendered());
    const b: Baseline = { version: 1, entries: [entryOf(source(), 'Ann Lee: wave 1', '2026-10-01')] };
    const out = withAccepted(b, [present, fresh, fresh], REASON_OK, DATE);
    expect(out.entries).toEqual([
      b.entries[0],
      {
        id: fresh.id,
        scope: 'ios',
        stage: 'rendered',
        identity: fresh.identity,
        message: fresh.message,
        reason: REASON_OK,
        added: DATE,
      },
    ]);
    expect(b.entries).toHaveLength(1); // the input is not changed
    expect(parseBaseline(serializeBaseline(out))).toEqual({ version: 1, entries: [...out.entries].sort((x, y) => (x.id < y.id ? -1 : 1)) });
  });

  it('an element-less rendered finding cannot be accepted, so it never covers a later finding with the same rule, state and config', async () => {
    const first = rendered({}, { element: undefined });
    const later = rendered({ message: 'another control has no accessibility label' }, { element: undefined });
    expect(one(later).id).toBe(one(first).id); // accepting `first` would also accept `later`
    const b: Baseline = { version: 1, entries: [] };
    for (const f of [first, rendered({}, { element: '' })]) {
      let caught: unknown;
      try {
        withAccepted(b, [fingerprinted(source()), fingerprinted(f)], REASON_OK, DATE);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(BaselineError);
      expect((caught as BaselineError).field).toBe('element');
    }
    // nor can it reach the file by hand
    const root = await repo();
    await expect(saveBaseline(root, { version: 1, entries: [entryOf(first)] })).rejects.toMatchObject({
      name: 'BaselineError',
      field: 'entries.0.identity.element',
    });
    await expect(access(path.join(root, BASELINE_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it("withAccepted with reason 'because' throws BaselineError with field 'reason'", () => {
    const b: Baseline = { version: 1, entries: [] };
    let caught: unknown;
    try {
      withAccepted(b, [fingerprinted(source())], 'because', DATE);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(BaselineError);
    expect((caught as BaselineError).field).toBe('reason');
    expect(() => withAccepted(b, [fingerprinted(source())], 'Jane:\nreason', DATE)).toThrow(BaselineError);
  });

  it('pruned removes unseen entries when ranSuccessfully is true, keeps them when false, and never adds', () => {
    const seenEntry = entryOf(source());
    const goneRan = entryOf(source({ symbol: '.card' }));
    const goneNotRun = entryOf(rendered());
    const b: Baseline = { version: 1, entries: [seenEntry, goneRan, goneNotRun] };
    const notInBaseline = one(source({ symbol: '.link' })).id;
    const seen = new Set([seenEntry.id, notInBaseline]);
    const result = pruned(b, seen, (e) => e.scope === 'web');
    expect(result.baseline).toEqual({ version: 1, entries: [seenEntry, goneNotRun] });
    expect(result.removed).toEqual([goneRan]);
    expect(pruned(b, seen, () => false)).toEqual({ baseline: b, removed: [] });
    expect(b.entries).toHaveLength(3); // the input is not changed
  });
});

describe('splitSuppressions', () => {
  const unit = (u: string, findings: Finding[], outcome: CheckUnitResult['outcome'] = 'fail'): CheckUnitResult => ({
    unit: u,
    scope: 'web',
    stage: 'source',
    outcome,
    findings,
  });

  it('splitSuppressions moves a reasoned suppression out and passes its unit; a reasonless one stays failing as the same object with its message unchanged', () => {
    const reasoned = source({ suppression: { marker: 'stylelint-disable-next-line', reason: 'legacy brand colour' } });
    const reasonless = source({ file: 'src/card.css', suppression: { marker: 'stylelint-disable-next-line' } });
    const blank = source({ file: 'src/link.css', suppression: { marker: 'eslint-disable-line', reason: '   ' } });
    const plain = source({ file: 'src/link.css', line: 9 });
    const input = [
      unit('web:source:src/button.css', [reasoned]),
      unit('web:source:src/card.css', [reasonless]),
      unit('web:source:src/link.css', [blank, plain]),
    ];
    const { results, suppressed } = splitSuppressions(input);
    expect(suppressed).toHaveLength(1);
    expect(suppressed[0]).toBe(reasoned);
    expect(results[0]).toMatchObject({ unit: 'web:source:src/button.css', outcome: 'pass', findings: [] });
    expect(results[1]?.outcome).toBe('fail');
    expect(results[1]?.findings[0]).toBe(reasonless);
    expect(results[1]?.findings[0]?.message).toBe('raw colour #ff0000; use a token');
    expect(results[2]?.outcome).toBe('fail');
    expect(results[2]?.findings).toHaveLength(2);
    expect(results[2]?.findings[0]).toBe(blank);
    expect(results[2]?.findings[1]).toBe(plain);
    // the input units are not changed
    expect(input[0]?.outcome).toBe('fail');
    expect(input[0]?.findings).toEqual([reasoned]);
  });

  it('a unit with one reasoned suppression and one plain finding stays fail and keeps only the plain one', () => {
    const reasoned = source({ suppression: { marker: 'stylelint-disable-next-line', reason: 'legacy brand colour' } });
    const plain = source({ line: 9 });
    const { results, suppressed } = splitSuppressions([unit('web:source:src/button.css', [reasoned, plain])]);
    expect(results[0]?.outcome).toBe('fail');
    expect(results[0]?.findings).toHaveLength(1);
    expect(results[0]?.findings[0]).toBe(plain);
    expect(suppressed).toEqual([reasoned]);
    expect(suppressed[0]).toBe(reasoned);
  });

  it('an error unit holding a reasoned finding stays error', () => {
    const reasoned = source({ suppression: { marker: 'stylelint-disable-next-line', reason: 'legacy brand colour' } });
    const { results, suppressed } = splitSuppressions([unit('web:source:src/button.css', [reasoned], 'error')]);
    expect(results[0]?.outcome).toBe('error');
    expect(results[0]?.findings).toEqual([]);
    expect(suppressed[0]).toBe(reasoned);
  });

  it('a unit that had no findings, or one that is not a fail, keeps its outcome', () => {
    const reasoned = source({ suppression: { marker: 'impeccable-disable', reason: 'approved by design' } });
    const { results, suppressed } = splitSuppressions([
      unit('web:source:src/empty.css', [], 'fail'),
      unit('web:source:src/x.css', [reasoned], 'not-run'),
    ]);
    expect(results.map((r) => r.outcome)).toEqual(['fail', 'not-run']);
    expect(results[1]?.findings).toEqual([]);
    expect(suppressed).toEqual([reasoned]);
  });
});
