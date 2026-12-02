// Codex review of PR #29, F05 and F02, with the real Playwright on test/fixtures/web-static (test inputs; its README
// labels each page). Needs `npm run build` first, as run-rendered.slow.test.ts does. The fixture's server listens on its
// fixed port 4391, so the runs here take the port lock one at a time.
//
// F05: two rendered runs in one checkout never read each other's outcomes. Another izzy-ds run (an update, written as
// the code before the fix wrote it: the shared .izzy-ds/cache/web/results/<sha256(id)>.json) writes an outcome for every
// unit while this check runs; the check reports its own.
// F02: an update writes each screenshot through izzy-ds's safe writer: a committed screenshot that is a link to another
// file is refused, and the file it points at keeps its bytes. Screenshots are taken only on linux (the pinned image).
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { runRendered } from '../../../src/adapters/web/rendered/run-rendered.js';
import { tempDir } from '../../helpers/temp.js';
import { acquirePortLock, answers, materializeKitFiles, PORT_WAIT_MS } from './helpers.js';

const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));
const PORT = 4391;
const BUTTON: CheckScope = { all: false, files: [], components: ['Button'] }; // Button's states, no route
const SHOTS = path.join(root, '.izzy-ds/web/screenshots');
const LEGACY_PLAN = path.join(root, '.izzy-ds/cache/web/plan.json'); // where the code before the fix kept one shared plan
const LEGACY_RESULTS = path.join(root, '.izzy-ds/cache/web/results');
const RUNS = path.join(root, '.izzy-ds/cache/web/runs');

async function ctxOf(scope: CheckScope): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return {
    root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry: await loadRegistry(root),
    specs: (await loadSpecs(root)).specs, tier: 'pr', scope,
  };
}
const show = (results: CheckUnitResult[]) => JSON.stringify(results.map((r) => [r.unit, r.outcome, r.detail]), null, 1);

let release: (() => void) | undefined;
const shotsBefore = new Set(existsSync(SHOTS) ? readdirSync(SHOTS) : []);
beforeAll(async () => {
  release = await acquirePortLock(PORT, PORT_WAIT_MS);
  if (await answers(`http://127.0.0.1:${PORT}`)) throw new Error(`port ${PORT} already answers`);
  materializeKitFiles(root);
}, PORT_WAIT_MS);
afterAll(() => {
  // the screenshots this file recorded are its own (the folder is git-ignored in fixtures); the rest stay
  if (existsSync(SHOTS)) for (const f of readdirSync(SHOTS)) if (!shotsBefore.has(f)) rmSync(path.join(SHOTS, f), { force: true });
  release?.();
});

describe('F05: a run reads only its own outcomes', () => {
  it('a check reports its own axe result while another run writes outcomes for the same units', async () => {
    // test input: the other run's outcome, an axe violation only that run could have seen
    const foreign = (id: string) => `${JSON.stringify({ id, axe: [{ rule: 'izzy-other-run', impact: 'serious', target: 'body', help: 'from the other run' }] })}\n`;
    let stop = false;
    const writer = (async () => {
      while (!stop) {
        try {
          const plan = JSON.parse(readFileSync(LEGACY_PLAN, 'utf8')) as { units: { id: string }[] };
          mkdirSync(LEGACY_RESULTS, { recursive: true });
          for (const u of plan.units) writeFileSync(path.join(LEGACY_RESULTS, `${sha256(u.id).slice('sha256:'.length)}.json`), foreign(u.id));
        } catch {
          // no shared plan (yet): nothing to write over
        }
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    let results: CheckUnitResult[];
    try {
      results = await runRendered(await ctxOf(BUTTON));
    } finally {
      stop = true;
      await writer;
    }
    expect(results.filter((r) => r.outcome === 'error'), show(results)).toEqual([]);
    const rules = results.flatMap((r) => r.findings.map((f) => f.rule));
    expect(rules).not.toContain('web/axe/izzy-other-run');
    // the run's folder is gone once it ends
    expect(existsSync(RUNS) ? readdirSync(RUNS) : []).toEqual([]);
  }, PORT_WAIT_MS);
});

describe.runIf(process.platform === 'linux')('F02: update-screenshots never writes through a link', () => {
  it('refuses a committed screenshot that is a link, and the file it points at keeps its bytes', async () => {
    const first = await runRendered(await ctxOf(BUTTON), { update: true });
    expect(first.filter((r) => r.outcome === 'error'), show(first)).toEqual([]);
    const pngs = readdirSync(SHOTS).filter((f) => f.endsWith('.png') && f.startsWith('Button-')).sort();
    // two screenshots with different bytes: the link's own name, and the file it points at
    const a = pngs[0]!;
    const b = pngs.find((f) => !readFileSync(path.join(SHOTS, f)).equals(readFileSync(path.join(SHOTS, a))));
    expect(b, pngs.join(', ')).toBeDefined();
    const outside = path.join(tempDir('izzy-f02-'), 'target.png');
    const bytes = readFileSync(path.join(SHOTS, b!));
    writeFileSync(outside, bytes);
    unlinkSync(path.join(SHOTS, a));
    symlinkSync(outside, path.join(SHOTS, a));

    const second = await runRendered(await ctxOf(BUTTON), { update: true });
    expect(readFileSync(outside).equals(bytes)).toBe(true); // nothing was written through the link
    expect(lstatSync(path.join(SHOTS, a)).isSymbolicLink()).toBe(true);
    const refused = second.filter((r) => r.outcome === 'error' && (r.detail ?? '').includes(`.izzy-ds/web/screenshots/${a}`));
    expect(refused.map((r) => r.unit), show(second)).toHaveLength(1);
    expect(refused[0]!.unit.endsWith('#screenshot')).toBe(true);
    unlinkSync(path.join(SHOTS, a));
  }, PORT_WAIT_MS);
});
