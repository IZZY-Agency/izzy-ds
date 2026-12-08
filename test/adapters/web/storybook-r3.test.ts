// Plan 4 Task 13, round 3: runRendered itself turns every entry of a unit-id collision into an error unit, in every
// rendering, while the stories that don't collide are still checked. Every story, report, theme and package below is a test
// input: a fake `vitest` writes the report a test gives it and a fake `@playwright/test` runs nothing, so no browser starts.
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runRendered } from '../../../src/adapters/web/rendered/run-rendered.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { webDistDir } from '../../../src/adapters/web/tokens/output.js';
import { loadConfig } from '../../../src/core/config.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import { tempDir } from '../../helpers/temp.js';

const FAILED = 'forms-button--primary';
const CLEAN = 'marketing-button--primary';
const OTHER = 'cards-card--default';
const RUNS = 'vitest-runs.txt'; // what the fake vitest logs, at the project's root

async function project(): Promise<AdapterContext<WebOptions>> {
  const dir = realpathSync(tempDir('izzy-sb-r3-'));
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  };
  const config = { ...(await loadConfig(path.join(import.meta.dirname, '../../fixtures/web-static'))), packageDir: '.', a11yLevel: 'AA' as const };
  put(`${webDistDir(config)}/themes.json`, JSON.stringify({
    v: 1, prefix: 'fx', brands: ['fx'], appearances: ['light', 'dark'], default: { brand: 'fx', appearance: 'light' }, projection: { brand: 'fx', appearance: 'light' }, tailwind: {},
  }));
  put('.izzy-ds/web/playwright.config.mjs', 'export default {};\n');
  put('.izzy-ds/web/rendered.spec.mjs', '\n');
  put('package.json', '{"name":"fake-app","private":true}\n');
  put('node_modules/@playwright/test/package.json', '{"name":"@playwright/test","version":"1.0.0","bin":{"playwright":"cli.mjs"}}\n');
  put('node_modules/@playwright/test/cli.mjs', 'process.exit(0);\n'); // runs nothing: no unit gets a Playwright result
  put('node_modules/@storybook/addon-vitest/package.json', '{"name":"@storybook/addon-vitest","version":"10.6.4","exports":{"./vitest-plugin":"./plugin.js"}}\n');
  put('node_modules/@storybook/addon-vitest/plugin.js', 'export const storybookTest = () => ({});\n');
  put('node_modules/@vitest/browser-playwright/package.json', '{"name":"@vitest/browser-playwright","version":"5.0.3","exports":{".":"./index.js"}}\n');
  put('node_modules/@vitest/browser-playwright/index.js', 'export const playwright = () => ({});\n');
  put('node_modules/vitest/package.json', '{"name":"vitest","version":"5.0.3","bin":{"vitest":"vitest.mjs"}}\n');
  const assertion = (id: string, status: string, title: string) => ({ status, title, meta: { storyId: id }, failureMessages: status === 'failed' ? ['color-contrast: low contrast'] : [] });
  const report = {
    success: false,
    testResults: [{ name: 'src/B.stories.tsx', status: 'failed', assertionResults: [
      assertion(FAILED, 'failed', 'Primary'), assertion(CLEAN, 'passed', 'Primary'), assertion(OTHER, 'passed', 'Default'),
    ] }],
  };
  put('node_modules/vitest/vitest.mjs', [
    "import { appendFileSync, writeFileSync } from 'node:fs';",
    "const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice('--outputFile='.length);",
    // one line per run: the config it was given, so a test can count the runs
    `appendFileSync(${JSON.stringify(path.join(dir, RUNS))}, process.argv[process.argv.indexOf('--config') + 1] + '\\n');`,
    `writeFileSync(out, ${JSON.stringify(JSON.stringify(report))});`,
    'process.exit(1);',
  ].join('\n'));
  chmodSync(path.join(dir, 'node_modules/vitest/vitest.mjs'), 0o755);
  put('.storybook/preview.tsx', "export default { parameters: { a11y: { test: 'error' } } };\n");
  put('src/B.stories.tsx', 'export const Primary = {};\nexport const Default = {};\n');
  const entry = (id: string, title: string, name: string) => [id, { type: 'story', id, name, title, importPath: './src/B.stories.tsx', exportName: name, tags: ['dev', 'test'] }];
  put('storybook-static/index.json', JSON.stringify({ v: 5, entries: Object.fromEntries([
    entry(FAILED, 'Forms/Button', 'Primary'), entry(CLEAN, 'Marketing/Button', 'Primary'), entry(OTHER, 'Cards/Card', 'Default'),
  ]) }));
  const options = webOptionsSchema.parse({ rendered: { gallery: { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' }, build: null, serve: null, baseUrl: null, routes: [] } });
  return { root: dir, config, options, tier: 'pr', scope: { all: false, components: ['Button', 'Card'], files: [] }, specs: [] } as unknown as AdapterContext<WebOptions>;
}

// Forced colours aren't judged for a Storybook gallery: addon-a11y runs its own axe, where the kit can't switch off the
// rules that read colours, and without them a second run would only repeat what the normal one judges.
describe('runRendered at the nightly tier with a Storybook gallery', () => {
  it('starts one Vitest run for each rendering and none more, and has no forced-colours unit', async () => {
    const ctx: AdapterContext<WebOptions> = { ...(await project()), tier: 'nightly' };
    const results = await runRendered(ctx);
    const renderings = results.filter((r) => r.unit.startsWith('web:rendered:Card/default@') && !r.unit.includes('#'));
    expect(renderings.length).toBeGreaterThan(0);
    const runs = readFileSync(path.join(ctx.root, RUNS), 'utf8').trim().split('\n').map((config) => path.basename(config));
    expect(runs.filter((config) => config.includes('forced-colors'))).toEqual([]);
    expect(runs).toHaveLength(renderings.length);
    expect(results.map((r) => r.unit).filter((unit) => unit.endsWith('#forced-colors'))).toEqual([]);
  });
});

describe('runRendered with two stories that give one unit id (round 2 finding 1, end to end)', () => {
  it('makes each colliding entry an error unit that names both stories, in every rendering, and still checks the other story', async () => {
    const ctx = await project();
    const results = await runRendered(ctx);
    const byId = new Map(results.map((r) => [r.unit, r]));
    const renderings = ['light', 'dark'] as const;
    const base = { brand: 'fx', direction: 'ltr', textSize: 'default', locale: 'en' } as const;
    for (const appearance of renderings) {
      const id = renderedUnitId('web', 'Button', 'primary', { ...base, appearance });
      const unit = byId.get(id);
      expect(unit, id).toMatchObject({ outcome: 'error', detail: expect.stringMatching(new RegExp(`${FAILED}.*${CLEAN}|${CLEAN}.*${FAILED}`)) });
      expect(unit!.detail).toMatch(/none is checked/);
      expect(results.filter((r) => r.unit === id)).toHaveLength(1); // no second unit, no overwrite by the clean story
    }
    expect(results.filter((r) => r.outcome === 'pass' && r.unit.includes('Button/primary'))).toEqual([]);
    // the non-colliding story is still run by the Storybook pass: its unit is not an error about the collision
    for (const appearance of renderings) {
      const other = byId.get(renderedUnitId('web', 'Card', 'default', { ...base, appearance }));
      expect(other, 'Card/default').toBeDefined();
      expect(other!.detail ?? '').not.toMatch(/gallery entries give/);
      expect(other!.findings).toEqual([]);
    }
  }, 60_000);
});
