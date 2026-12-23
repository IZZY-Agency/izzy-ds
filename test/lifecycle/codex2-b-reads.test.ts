// Codex re-check R4-7: a plan's read-only inputs (sync's config, the pin it fetched from: PlanDraft.reads, A4-8) are
// checked again before the apply commits. A pin edit made after the first mirror write fails the apply; its rollback
// undoes the writes and leaves the edit. The edit is made from a hook on fs.promises.rename, right after the first write
// lands. The check reads only the plan (its base and steps), so an init plan with reads stands in for a repair here. Every
// repo, plan, config and file below is a test input.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_PATH } from '../../src/core/config.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, makeFixture, planned, selfReadsAsDead, type Fixture } from './helpers/apply-fixture.js';
import { limit } from '../helpers/limits.js';

let f: Fixture;
let undo: () => void;
beforeEach(async () => {
  f = await makeFixture();
  f.root = realpathSync.native(f.root);
  undo = selfReadsAsDead();
}, limit(60_000));
afterEach(async () => {
  undo();
  await dropFixture(f);
}, limit(60_000));
const read = (rel: string) => readFileSync(path.join(f.root, ...rel.split('/')), 'utf8');
// a consumer's config pinned to a home commit (test inputs: the url, commits and digests name no real repository)
const configFor = (ref: string, hex: string) =>
  `${JSON.stringify(
    {
      version: 1,
      role: 'consumer',
      prefix: 'fx',
      sourceLocale: 'en',
      locales: ['en'],
      a11yLevel: 'AA',
      core: { level: 'strict' },
      platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
      home: { url: 'https://example.invalid/home.git', ref, commit: hex.repeat(40), digest: `sha256:${hex.repeat(64)}` },
    },
    null,
    2,
  )}\n`;
const PIN_A = configFor('a', 'a');
const PIN_B = configFor('b', 'b');
const mirrorX: ApplyStep = { kind: 'integrate', path: 'docs/x.md', before: 'x\n', after: 'x from a\n', description: 'mirror x' };
const mirrorY: ApplyStep = { kind: 'integrate', path: 'docs/y.md', before: 'y\n', after: 'y from a\n', description: 'mirror y' };

describe.skipIf(process.platform === 'win32')('R4-7: a read-only input edited while the plan applies', { timeout: limit(60_000) }, () => {
  it("fails the apply; the mirror writes are rolled back and the team's pin stays", async () => {
    await writeRepoFile(f.root, CONFIG_PATH, PIN_A);
    await writeRepoFile(f.root, 'docs/x.md', 'x\n');
    await writeRepoFile(f.root, 'docs/y.md', 'y\n');
    const plan = await planned(f, draft('init', [mirrorX, mirrorY], { reads: [CONFIG_PATH] }));
    const fsp = (await import('node:fs')).promises as unknown as { rename: (a: string, b: string) => Promise<void> };
    const real = fsp.rename;
    let edited = false;
    fsp.rename = async (a: string, b: string) => {
      await real(a, b);
      if (!edited && b === path.join(f.root, 'docs', 'x.md')) {
        edited = true;
        writeFileSync(path.join(f.root, ...CONFIG_PATH.split('/')), PIN_B);
      }
    };
    syncBuiltinESMExports();
    let said: string;
    try {
      said = await applyPlan(f.root, applyOpts(f, plan)).then(() => 'applied', (e: Error) => e.message);
    } finally {
      fsp.rename = real;
      syncBuiltinESMExports();
    }
    expect(edited).toBe(true);
    expect(said).toBe(
      `recording the applied plan failed: ${CONFIG_PATH} changed while izzy-ds was applying the plan, which was made from it; plan the command again; ` +
        'the plan was rolled back (restored docs/x.md, docs/y.md)',
    );
    expect(read(CONFIG_PATH)).toBe(PIN_B);
    expect([read('docs/x.md'), read('docs/y.md')]).toEqual(['x\n', 'y\n']);
    const journal = await loadJournal(f.root);
    expect(journal.pending).toBeNull();
    expect(journal.entries.map((e) => e.id)).not.toContain(plan.digest);
  });
});
