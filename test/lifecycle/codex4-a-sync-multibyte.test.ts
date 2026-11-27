// Codex re-check 4 T4-11. Invariant: the plan budget counts characters; the read cap is the most bytes that many
// characters can take (3 per UTF-16 unit), then the decoded text is measured. Every config below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { planSync } from '../../src/lifecycle/home/sync.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';

const budgetError = (e: unknown) => e instanceof PlanError && /more than \d+ characters of file text/.test(e.message);

async function planWith(text: string, max: number) {
  const root = fs.realpathSync.native(tempDir('izzy-ds-t411-'));
  fs.mkdirSync(path.join(root, '.izzy-ds'));
  fs.writeFileSync(path.join(root, CONFIG_PATH), text);
  return planSync(root, { createdAt: '2026-11-27T09:00:00.000Z' }, { maxPlanChars: max }).then(() => null, (e: unknown) => e);
}

describe('a multibyte config is measured in characters (T4-11)', () => {
  const body = (reason: string) => `{"version":1,"role":"consumer","note":"${reason}"}\n`;
  it('does not refuse on bytes a text of fitting characters; refuses one character over', async () => {
    const text = body('漢'.repeat(400));
    expect(Buffer.byteLength(text)).toBeGreaterThan(text.length + 500);
    expect(budgetError(await planWith(text, text.length))).toBe(false); // fits: refused later for other reasons, not the budget
    expect(budgetError(await planWith(text, text.length - 1))).toBe(true);
  });
});
