import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCompat } from '../../../src/core/compat.js';
import {
  ATF_NOT_RUN_TABLE_SOURCE, ATF_NOT_RUN_TABLE_VERSION, atfNotAvailableTable, atfNotRunTable, judgedAtEdge, notRunAtScrollableEdge, notRunDoesNotApply,
  notRunNotAvailable,
} from '../../../src/adapters/android/atf-not-run.js';
import type { AtfResult } from '../../../src/adapters/android/render-results.js';
import { parseVersionCatalog } from '../../../src/adapters/android/versions.js';
import { NAMELESS_ELEMENT, atfTsv } from './atf-fixtures.js';

const REPO = path.join(import.meta.dirname, '../../..');

const notRun = (check: string, id: number): AtfResult => ({ check, type: 'NOT_RUN', id, element: 'none', elementOrAncestorNotEnabled: false, elementAgainstScrollableEdge: false, elementFullSize: null, ...NAMELESS_ELEMENT, message: 'test input' });

describe('the NOT_RUN table (ATF 4.1.1)', () => {
  it('holds every "does not apply" id of the LATEST preset, read from ATF at the commit it names', () => {
    expect(ATF_NOT_RUN_TABLE_SOURCE).toBe('c65cab02b2a845c29c3da100d6adefd345a144e3');
    const table = Object.fromEntries([...atfNotRunTable()].map(([check, ids]) => [check, [...ids].sort((a, b) => a - b)]));
    // .superpowers ledger evidence task-19/atf-not-run-classes.md, class A, plus the per-screen LinkPurposeUnclearCheck 1
    expect(table).toEqual({
      SpeakableTextPresentCheck: [1, 2, 3],
      EditableContentDescCheck: [1, 3],
      TouchTargetSizeCheck: [1, 2],
      TextContrastCheck: [1, 2, 3, 13],
      ClickableSpanCheck: [2, 6],
      RedundantDescriptionCheck: [2, 3, 6],
      ImageContrastCheck: [1, 2, 6],
      ClassNameCheck: [1, 2],
      TraversalOrderCheck: [1, 2],
      LinkPurposeUnclearCheck: [1, 2],
      TextSizeCheck: [1, 2, 3],
    });
  });

  it('leaves out every "could not be done" id, so those fail a unit', () => {
    const couldNotBeDone: [string, number][] = [
      ['SpeakableTextPresentCheck', 5], ['SpeakableTextPresentCheck', 6], ['SpeakableTextPresentCheck', 7],
      ['TextContrastCheck', 5], ['TextContrastCheck', 7], ['TextContrastCheck', 9],
      ['TextContrastCheck', 10], ['TextContrastCheck', 14], ['TextContrastCheck', 16],
      ['ImageContrastCheck', 3], ['ImageContrastCheck', 4], ['ImageContrastCheck', 7], ['ImageContrastCheck', 9],
      ['ClassNameCheck', 3],
    ];
    for (const [check, id] of couldNotBeDone) {
      expect(notRunDoesNotApply(notRun(check, id)), `${check} ${id}`).toBe(false);
      expect(notRunNotAvailable(notRun(check, id)), `${check} ${id}`).toBeNull();
    }
  });

  it('holds what Compose text never gives ATF in its own group, each with the note a unit shows once', () => {
    const table = Object.fromEntries([...atfNotAvailableTable()].map(([check, ids]) => [check, [...ids]]));
    expect(table).toEqual({ TextSizeCheck: [6], TextContrastCheck: [4] });
    // RESULT_ID_TEXT_SIZE_NOT_AVAILABLE: a Compose node comes from its AccessibilityNodeInfo, which carries no text size
    expect(notRunNotAvailable(notRun('TextSizeCheck', 6))).toBe('text size not judged by ATF on Compose text');
    // RESULT_ID_COULD_NOT_GET_TEXT_COLOR: no exact colour, and ATF goes on to its estimate from the screen capture
    expect(notRunNotAvailable(notRun('TextContrastCheck', 4))).toBe(
      "ATF only estimates the contrast of Compose text from the screen capture's pixels; the contrast unit measures it",
    );
    for (const [check, id] of [['TextSizeCheck', 6], ['TextContrastCheck', 4]] as const) {
      expect(notRunDoesNotApply(notRun(check, id)), `${check} ${id}`).toBe(false);
      expect(notRunNotAvailable({ ...notRun(check, id), type: 'ERROR' }), `${check} ${id}`).toBeNull();
    }
    expect(notRunNotAvailable(notRun('TextSizeCheck', 2))).toBeNull();
    expect(notRunNotAvailable(notRun('TextContrastCheck', 6))).toBeNull();
  });

  it("keeps the estimate's own could-not-be-done ids out of every group: 9, 10, 14 and 16 fail a unit", () => {
    for (const [id, name] of [
      [9, 'RESULT_ID_HEURISTIC_COULD_NOT_GET_SCREENCAPTURE'], [10, 'RESULT_ID_VIEW_NOT_WITHIN_SCREENCAPTURE'],
      [14, 'RESULT_ID_SCREENCAPTURE_DATA_HIDDEN'], [16, 'RESULT_ID_SCREENCAPTURE_UNIFORM_COLOR'],
    ] as const) {
      expect(notRunDoesNotApply(notRun('TextContrastCheck', id)), name).toBe(false);
      expect(notRunNotAvailable(notRun('TextContrastCheck', id)), name).toBeNull();
    }
  });

  it('sets aside four NOT_RUNs on an element a scrollable edge cuts, by the flag and its full size only, and no other id or type', () => {
    const cut = (check: string, id: number, over: Partial<AtfResult> = {}): AtfResult =>
      ({ ...notRun(check, id), elementAgainstScrollableEdge: true, elementFullSize: { width: 48, height: 48, cut: true }, ...over });
    const setAside: string[] = [];
    for (const check of [...atfNotRunTable().keys(), 'UnexposedTextCheck']) {
      for (let id = 0; id <= 40; id++) {
        if (notRunAtScrollableEdge(cut(check, id))) setAside.push(`${check} ${id}`);
        for (const over of [{ elementAgainstScrollableEdge: false }, { elementFullSize: null, ...NAMELESS_ELEMENT }, { elementFullSize: { width: 48, height: 48, cut: false } }]) {
          expect(notRunAtScrollableEdge(cut(check, id, over)), `${check} ${id} ${JSON.stringify(over)}`).toBe(false);
        }
      }
    }
    expect(setAside.sort()).toEqual(['TextContrastCheck 16', 'TouchTargetSizeCheck 3', 'TouchTargetSizeCheck 4', 'TouchTargetSizeCheck 5']);
    for (const [check, id] of [['TouchTargetSizeCheck', 3], ['TouchTargetSizeCheck', 4], ['TouchTargetSizeCheck', 5], ['TextContrastCheck', 16]] as const) {
      for (const type of ['ERROR', 'WARNING', 'INFO', 'RESOLVED', 'SUPPRESSED'] as const) {
        expect(notRunAtScrollableEdge(cut(check, id, { type })), `${check} ${id} ${type}`).toBe(false);
      }
      const { elementAgainstScrollableEdge: _flag, elementFullSize: _size, ...older } = cut(check, id); // a result written before the facts existed
      expect(notRunAtScrollableEdge(older as AtfResult), `${check} ${id} with no facts`).toBe(false);
      expect(notRunDoesNotApply(cut(check, id)), `${check} ${id}`).toBe(false);
      expect(notRunNotAvailable(cut(check, id)), `${check} ${id}`).toBeNull();
    }
  });

  it('turns only a too small target at a scrollable edge into an ERROR, and leaves every other result as ATF gave it', () => {
    const small = { ...notRun('TouchTargetSizeCheck', 4), elementAgainstScrollableEdge: true, elementFullSize: { width: 101, height: 40, cut: true } };
    expect(judgedAtEdge(small)).toMatchObject({ type: 'ERROR', id: 4, element: 'none', message: expect.stringMatching(/full size is 101×40 dp, below 48×48 dp/) });
    const kept: AtfResult[] = [
      { ...small, elementAgainstScrollableEdge: false }, { ...small, elementFullSize: null, ...NAMELESS_ELEMENT }, { ...small, type: 'WARNING' }, { ...small, id: 1 },
      { ...small, elementFullSize: { width: 48, height: 48, cut: true } }, { ...small, check: 'TextContrastCheck', id: 16 },
    ];
    for (const a of kept) expect(judgedAtEdge(a)).toBe(a);
  });

  it('knows nothing else: an unknown id, an unknown check and a result of another type are not "does not apply"', () => {
    expect(notRunDoesNotApply(notRun('TouchTargetSizeCheck', 99))).toBe(false);
    expect(notRunDoesNotApply(notRun('UnexposedTextCheck', 1))).toBe(false);
    expect(notRunDoesNotApply({ ...notRun('TouchTargetSizeCheck', 1), type: 'ERROR' })).toBe(false);
  });

  it("covers every NOT_RUN of the real box, and not the blind run's UNSUPPORTED_COMPOSE_CONTENT", () => {
    const seen = atfTsv('box-jvm.tsv');
    expect(seen.filter((a) => a.type === 'NOT_RUN')).toHaveLength(53);
    expect(seen.filter((a) => a.type === 'NOT_RUN' && !notRunDoesNotApply(a))).toEqual([]);
    const blind = atfTsv('box-jvm-blind.tsv');
    expect(blind.filter((a) => a.type === 'NOT_RUN' && !notRunDoesNotApply(a)).map((a) => `${a.check} ${a.id}`)).toEqual(['SpeakableTextPresentCheck 6']);
  });

  it('names the ATF version the kit gives a run: a new ATF needs its ids read first', async () => {
    const catalog = parseVersionCatalog(readFileSync(path.join(REPO, 'native/android/kit/gradle/libs.versions.toml'), 'utf8'));
    const compat = (await loadCompat()).tools['accessibility-test-framework'];
    const why = (v: string | undefined) =>
      `the kit runs ATF ${v} but the NOT_RUN table (src/adapters/android/atf-not-run.ts) was read from ATF ${ATF_NOT_RUN_TABLE_VERSION}: ` +
      `read the NOT_RUN result ids of ATF ${v}'s checks from its source before changing ATF_NOT_RUN_TABLE_VERSION`;
    expect(catalog['accessibility-test-framework'], why(catalog['accessibility-test-framework'])).toBe(ATF_NOT_RUN_TABLE_VERSION);
    expect(compat, why(compat)).toBe(ATF_NOT_RUN_TABLE_VERSION);
  });
});
