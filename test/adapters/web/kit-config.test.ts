// Issue #42, item 2. Invariant: the kit's Playwright config states only what holds for a run. The one thing that loads
// it is runConfig (src/adapters/web/rendered/run-rendered.ts), which gives every run its own outputDir and json report
// in the run folder; a value of the kit's for either would never be used.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runConfig } from '../../../src/adapters/web/rendered/run-rendered.js';
import { runLayout } from '../../../src/adapters/web/rendered/plan-file.js';
import { tempDir } from '../../helpers/temp.js';
import { materializeKitFiles } from './helpers.js';

const repoRoot = path.join(import.meta.dirname, '../../..');

describe('templates/web/playwright.config.mjs', () => {
  it('names no outputDir and no reporter: each run gets both from runConfig', async () => {
    const kit = ((await import(pathToFileURL(path.join(repoRoot, 'templates/web/playwright.config.mjs')).href)) as { default: Record<string, unknown> }).default;
    expect(Object.hasOwn(kit, 'outputDir')).toBe(false);
    expect(Object.hasOwn(kit, 'reporter')).toBe(false);
  });

  it("runConfig gives the run's outputDir and json report, absolute, in the run folder", async () => {
    const root = realpathSync.native(tempDir('izzy-ds-kit-config-'));
    materializeKitFiles(root);
    const run = runLayout('test-run');
    const text = await runConfig(root, run, false);
    expect(text).toContain(`outputDir: ${JSON.stringify(path.join(root, run.output))}`);
    expect(text).toContain(`outputFile: ${JSON.stringify(path.join(root, run.report))}`);
  });
});
