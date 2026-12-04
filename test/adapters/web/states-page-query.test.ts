// Example finding (the IZZY example app, review round 1 X05): the kit's states page read `?theme=` first and called
// appearanceAttributes, which throws for an appearance outside the izzy-ds profile, so a `dir=rtl` or `brand=` in the
// same query was never applied. The page's script, taken from the states page exactly as init plans it, runs here
// against a stand-in <html> element and location (test inputs); its one import is pointed at the kit's own module.
import { cpSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { parseConfig } from '../../../src/core/config.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-install-astro'));
const appearance = path.join(import.meta.dirname, '../../../src/adapters/web/tokens/appearance.ts');
const config = parseConfig(
  JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
    core: { level: 'strict' }, outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.{css,astro,tsx}'] } }, packageDir: '.',
  }),
);

let runs = 0;
/** The page's script as init plans it, in a module of its own for each query, so each run executes it again. */
async function pageScript(): Promise<string> {
  const { root, body } = await plannedScript();
  const file = path.join(root, `states-page-script-${++runs}.ts`);
  writeFileSync(file, `${body}\nexport {};\n`);
  return file;
}
async function plannedScript(): Promise<{ root: string; body: string }> {
  const root = tempDir('izzy-ds-states-query-');
  cpSync(fixture, root, { recursive: true });
  const steps = await webInstallSteps({ root, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
  const page = steps.find((s) => s.kind === 'create' && s.path.endsWith('[state].astro'));
  if (page?.kind !== 'create' || typeof page.contents !== 'string') throw new Error('init planned no states page');
  const scripts = [...page.contents.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  expect(scripts).toHaveLength(1);
  const body = scripts[0]!.replace("from 'izzy-ds/web/appearance'", `from ${JSON.stringify(pathToFileURL(appearance).href)}`);
  expect(body).not.toContain('izzy-ds/web/appearance');
  return { root, body };
}

const g = globalThis as Record<string, unknown>;
afterEach(() => {
  delete g.location;
  delete g.document;
});

/** The <html> attributes the page's script sets for `search` (a stand-in element: a test input). */
async function attributesFor(search: string): Promise<Record<string, string>> {
  const attributes: Record<string, string> = {};
  g.location = { search };
  g.document = { documentElement: { setAttribute: (name: string, value: string) => void (attributes[name] = value) } };
  await import(/* @vite-ignore */ pathToFileURL(await pageScript()).href);
  return attributes;
}

describe("the states page's query", () => {
  it('applies brand and dir when the theme is outside the izzy-ds profile, and leaves the default appearance', async () => {
    expect(await attributesFor('?brand=izzy&theme=system&dir=rtl')).toEqual({ 'data-brand': 'izzy', dir: 'rtl' });
  });

  it('applies a profile appearance with brand and dir', async () => {
    expect(await attributesFor('?brand=izzy&theme=dark-high-contrast&dir=rtl')).toEqual({
      'data-brand': 'izzy', dir: 'rtl', 'data-theme': 'dark', 'data-contrast': 'more',
    });
  });

  it('ignores a dir other than ltr or rtl', async () => {
    expect(await attributesFor('?theme=light&dir=up')).toEqual({ 'data-theme': 'light' });
  });
});
