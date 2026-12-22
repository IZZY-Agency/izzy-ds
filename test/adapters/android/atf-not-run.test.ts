import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCompat } from '../../../src/core/compat.js';
import { ATF_NOT_RUN_TABLE_SOURCE, ATF_NOT_RUN_TABLE_VERSION, atfNotRunTable, notRunDoesNotApply } from '../../../src/adapters/android/atf-not-run.js';
import type { AtfResult } from '../../../src/adapters/android/render-results.js';
import { parseVersionCatalog } from '../../../src/adapters/android/versions.js';
import { atfTsv } from './atf-fixtures.js';

const REPO = path.join(import.meta.dirname, '../../..');

const notRun = (check: string, id: number): AtfResult => ({ check, type: 'NOT_RUN', id, element: 'none', message: 'test input' });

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
      ['TextContrastCheck', 4], ['TextContrastCheck', 5], ['TextContrastCheck', 7], ['TextContrastCheck', 9],
      ['TextContrastCheck', 10], ['TextContrastCheck', 14], ['TextContrastCheck', 16],
      ['ImageContrastCheck', 3], ['ImageContrastCheck', 4], ['ImageContrastCheck', 7], ['ImageContrastCheck', 9],
      ['ClassNameCheck', 3], ['TextSizeCheck', 6],
    ];
    for (const [check, id] of couldNotBeDone) expect(notRunDoesNotApply(notRun(check, id)), `${check} ${id}`).toBe(false);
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
