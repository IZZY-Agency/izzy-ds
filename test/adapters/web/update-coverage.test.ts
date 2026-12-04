// PR #47 review W04, W05, W11: `izzy-ds web update-screenshots` records a whole set or nothing. A spec state the
// discovered gallery doesn't give, and that no exact gap excuses, stops the update before anything renders or is
// published, read from the gallery itself (no other not-run unit can hide it); a screenshot already in
// .izzy-ds/web/screenshots stays byte for byte as it was. The project is test/fixtures/web-static (a test input, its
// README labels each page); the extra spec state `pressed` and the PNG bytes below are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { missingChromium } from '../../../src/adapters/web/rendered/browser.js';
import { runRendered, uncoveredStates, updateBlockers } from '../../../src/adapters/web/rendered/run-rendered.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { Spec } from '../../../src/core/seams.js';
import type { CheckUnitResult } from '../../../src/core/types.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { tempDir } from '../../helpers/temp.js';
import { headlessShellAt, materializeKitFiles } from './helpers.js';

const root = path.join(import.meta.dirname, '../../fixtures', 'web-static');
const unit = (id: string, outcome: CheckUnitResult['outcome']): CheckUnitResult => ({ unit: id, scope: 'web', stage: 'rendered', outcome, findings: [] });
const button = (states: string[]) => ({ name: 'Button', platforms: ['web'], states }) as unknown as Spec; // test input

describe('the states an update must record (W04, W05, W11)', () => {
  it('names each declared state the gallery gives no entry, from the gallery itself', () => {
    // W05: a Storybook project with no Button story at all
    expect(uncoveredStates([button(['default', 'disabled'])], ['Button'], [], []).map((u) => [u.unit, u.outcome]))
      .toEqual([['web:coverage:Button/default', 'not-run'], ['web:coverage:Button/disabled', 'not-run']]);
    // W04: the gallery gives default and omits disabled
    expect(uncoveredStates([button(['default', 'disabled'])], ['Button'], [{ component: 'Button', state: 'default' }], []).map((u) => u.unit))
      .toEqual(['web:coverage:Button/disabled']);
  });

  it('honours a gap that names the coverage unit exactly, as check does, and no other (W11)', () => {
    const entries = [{ component: 'Button', state: 'default' }];
    expect(uncoveredStates([button(['default', 'disabled'])], ['Button'], entries, [{ unit: 'web:coverage:Button/disabled', reason: 'test input' }])).toEqual([]);
    expect(uncoveredStates([button(['default', 'disabled'])], ['Button'], entries, [{ unit: 'web:coverage:Button', reason: 'test input' }]).map((u) => u.unit))
      .toEqual(['web:coverage:Button/disabled']);
  });

  it('a missing state refuses the update even beside an aggregate not-run that would explain it away in check (W05)', () => {
    const results = [unit('web:rendered:route:/{locale}/list/@x#screenshot', 'pass'), unit('web:rendered:storybook-a11y', 'not-run'), unit('web:coverage:Button/disabled', 'not-run')];
    expect(updateBlockers(results).map((u) => u.unit)).toEqual(['web:coverage:Button/disabled']);
  });
});

describe('runRendered in update mode with a spec state the gallery omits (W04)', () => {
  const saved = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const png = path.join(root, '.izzy-ds/web/screenshots/w04-test-input.png');
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x77, 0x30, 0x34]); // test input
  beforeEach(async () => {
    materializeKitFiles(root);
    const browsers = tempDir('izzy-ds-browsers-');
    process.env.PLAYWRIGHT_BROWSERS_PATH = browsers;
    const missing = await missingChromium(root);
    if (missing !== null) headlessShellAt(browsers, missing.folder);
    fs.mkdirSync(path.dirname(png), { recursive: true });
    fs.writeFileSync(png, bytes);
  });
  afterEach(() => {
    fs.rmSync(png, { force: true });
    if (saved === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = saved;
  });

  it('stops before rendering, names the state, and leaves an existing screenshot byte for byte', async () => {
    const config = await loadConfig(root);
    const parsed = webOptionsSchema.parse(config.platforms.web?.options ?? {}) as WebOptions;
    // its own port, so the fixture's other tests that serve on 4391 can run beside it
    const options: WebOptions = { ...parsed, rendered: { ...parsed.rendered!, serve: ['node', 'serve.mjs', '4397'], baseUrl: 'http://127.0.0.1:4397' } };
    const specs = (await loadSpecs(root)).specs.map((s) => (s.name === 'Button' ? { ...s, states: [...s.states, 'pressed'] } : s));
    const ctx: AdapterContext<WebOptions> = { root, config, options, registry: await loadRegistry(root), specs, tier: 'pr', scope: { all: true } };
    const results = await runRendered(ctx, { update: true });
    expect(results.map((r) => [r.unit, r.outcome])).toEqual([['web:coverage:Button/pressed', 'not-run']]);
    expect(fs.readFileSync(png).equals(bytes)).toBe(true);
  });
});
