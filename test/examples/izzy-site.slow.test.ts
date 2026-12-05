// The IZZY example app as built (PR #76 review 1): the pages `astro build` writes, read as HTML. The example's slow tests
// had no build or server before this file; this one builds the app once, with the example's own Astro, into a
// temporary folder, and asserts on the written files.
// Slow-tier file: it needs the example installed (`npm ci --prefix examples/izzy/web`), as izzy-app.slow.test.ts does.
import { execFile } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { packageRoot } from '../../src/core/package-root.js';
import { tempDir } from '../helpers/temp.js';

const run = promisify(execFile);
vi.setConfig({ testTimeout: 30_000, hookTimeout: 240_000 });

const app = path.join(packageRoot(), 'examples/izzy/web');
let out: string;
const page = (p: string) => readFileSync(path.join(out, p), 'utf8');
const catalog = (locale: string) => JSON.parse(readFileSync(path.join(app, `src/i18n/${locale}.json`), 'utf8')) as Record<string, string>;
const site = JSON.parse(readFileSync(path.join(app, 'src/content/site.json'), 'utf8')) as { copyrightYear: string };

beforeAll(async () => {
  out = tempDir('izzy-ds-example-site-');
  const { IZZY_DS_PSEUDO: _inherited, ...rest } = process.env;
  await run(process.execPath, ['node_modules/astro/bin/astro.mjs', 'build', '--outDir', out], {
    cwd: app,
    env: { ...rest, ASTRO_TELEMETRY_DISABLED: '1' },
    timeout: 230_000,
  });
});
afterAll(() => {
  if (out !== undefined) rmSync(out, { recursive: true, force: true });
});

describe('the services screen', () => {
  it("prints the footer year from the site's content, not from the build's clock", () => {
    expect(site.copyrightYear).toMatch(/^\d{4}$/);
    for (const locale of ['en', 'fr']) {
      const line = catalog(locale)['footer.copyright']!.replace('{year}', site.copyrightYear);
      expect(page(`${locale}/services/index.html`)).toContain(line);
    }
  });
});
