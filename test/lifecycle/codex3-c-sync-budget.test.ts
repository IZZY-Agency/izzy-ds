// Codex re-check 3 S4-7. Invariant: planning a sync never builds a text longer than the plan budget. The config is read
// capped at the budget (the plan holds it twice, so a larger one can't fit), and the pin's new config text is measured
// from its parts before any of them is joined. Every config and pin below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_PATH, type HomePin } from '../../src/core/config.js';
import { homePinStep, planSync } from '../../src/lifecycle/home/sync.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';

const v1: HomePin = { url: 'vendor/home', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` }; // test input
const v2: HomePin = { url: 'vendor/home', ref: 'izzy-ds-home@0.2.0', commit: 'c'.repeat(40), digest: `sha256:${'d'.repeat(64)}` }; // test input

// a consumer config whose `home` key is indented by `pad` spaces (valid JSON: whitespace before a member)
function padded(pad: number): string {
  const body = {
    version: 1,
    role: 'consumer',
    prefix: 'fx',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'strict' },
    platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
  };
  const head = JSON.stringify(body, null, 2).slice(0, -2); // without the closing "\n}"
  return `${head},\n${' '.repeat(pad)}"home": ${JSON.stringify(v1)}\n}\n`;
}

const budgetError = (e: unknown) => e instanceof PlanError && /more than \d+ characters of file text/.test(e.message);

describe('the pin replacement is measured before it is built (S4-7)', () => {
  it('refuses a moved pin whose repeated indent passes the budget, and keeps an unchanged pin', () => {
    const text = padded(10_000);
    const max = text.length + 10_000; // the config fits; the pin's six lines of a 10,000-space indent don't
    expect(homePinStep(text, v1, max).kind).toBe('integrate'); // unchanged pin: nothing is built
    let thrown: unknown;
    try {
      homePinStep(text, v2, max);
    } catch (e) {
      thrown = e;
    }
    expect(budgetError(thrown)).toBe(true);
  });

  it('measures exactly what it builds: a moved pin at the budget passes, one character less refuses', () => {
    const text = padded(500);
    const built = homePinStep(text, v2);
    const after = (built as { after: string }).after;
    expect(homePinStep(text, v2, after.length).kind).toBe('integrate');
    expect(() => homePinStep(text, v2, after.length - 1)).toThrow(PlanError);
  });

  it('refuses a config longer than the budget before it is parsed or any home is fetched', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-s47-'));
    fs.mkdirSync(path.join(root, '.izzy-ds'));
    const text = padded(4096);
    fs.writeFileSync(path.join(root, CONFIG_PATH), text);
    let fetched = 0;
    const git = async () => {
      fetched++;
      throw new Error('no fetch expected');
    };
    const err = await planSync(root, { createdAt: '2026-11-27T09:00:00.000Z' }, { git, maxPlanChars: text.length - 1 }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(budgetError(err)).toBe(true);
    expect(fetched).toBe(0);
  });
});
