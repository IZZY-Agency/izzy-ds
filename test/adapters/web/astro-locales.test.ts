// PR #29 review F08: the install step that adds the pseudo-locale to an Astro app's i18n.locales finds that property by
// the config's structure (oxc), never by the first `locales: [` in the text after `i18n`. Every astro.config.* below is a
// test input written onto a copy of the web-install-astro fixture (test/fixtures/web-install-astro/README.md).
import { cpSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webInstallSteps } from '../../../src/adapters/web/install.js';
import { parseConfig, type Config } from '../../../src/core/config.js';
import type { PlanStep } from '../../../src/core/seams.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-install-astro'));
const config: Config = parseConfig(
  JSON.stringify({
    version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA',
    core: { level: 'strict' }, outputs: ['web'], platforms: { web: { level: 'strict', source: ['src/**/*.{css,astro,tsx}'] } }, packageDir: '.',
  }),
);
const ENV = "...(process.env.IZZY_DS_PSEUDO === '1' ? ['en-XA'] : [])";

async function stepsWith(text: string, name = 'astro.config.mjs'): Promise<PlanStep[]> {
  const root = tempDir('izzy-ds-astro-locales-');
  cpSync(fixture, root, { recursive: true });
  rmSync(path.join(root, 'astro.config.mjs'));
  writeFileSync(path.join(root, name), text);
  return webInstallSteps({ root, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() });
}
// the astro.config edit: every install also pins the tools in package.json (PR #29 review F01), an integrate of its own
const notLiteral = (line: number, value: string) =>
  `In astro.config.mjs, line ${line}: i18n.locales is ${value}, not a literal array, so izzy-ds left it as it is (it can't tell whether that value already lists en-XA). ` +
  (value.startsWith('[')
    ? `If it doesn't, append ${ENV} to that array, or add en-XA where its other values are built, behind the same IZZY_DS_PSEUDO check; `
    : `If it doesn't, write the property as \`locales: [...${value}, ${ENV}]\`, or add en-XA where that value is built, behind the same IZZY_DS_PSEUDO check; `) +
  'if it already does, change nothing, since adding it again lists en-XA twice. The rendered stage builds with IZZY_DS_PSEUDO=1 and loads its pages under /en-XA/.';
const integrateOf = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'integrate' }> => s.kind === 'integrate' && !s.path.endsWith('package.json'));
const nextOf = (steps: PlanStep[]) => steps.find((s): s is Extract<PlanStep, { kind: 'set-platform-config' }> => s.kind === 'set-platform-config')?.next ?? [];

describe("the pseudo-locale goes into Astro's i18n.locales, found by structure", () => {
  it("edits i18n.locales, not an integration's literal `locales` array after it (the finding's scenario)", async () => {
    const text = [
      "import { defineConfig } from 'astro/config';",
      "import sitemap from '@astrojs/sitemap';",
      "const projectLocales = ['en'];",
      'export default defineConfig({',
      "  i18n: { defaultLocale: 'en', locales: projectLocales },",
      "  integrations: [sitemap({ i18n: { defaultLocale: 'en', locales: ['en'] } })],",
      '});',
      '',
    ].join('\n');
    // example finding: a value that isn't a literal array is never rewritten (it may already add the pseudo-locale);
    // the developer gets the change to make instead
    const steps = await stepsWith(text);
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toEqual([notLiteral(5, 'projectLocales')]);
  });

  it('appends to a literal array with object locales and a trailing comma, past a `locales: [` in a comment', async () => {
    const text = [
      "// locales: ['fr'] was here once",
      'export default {',
      '  i18n: {',
      "    defaultLocale: 'en',",
      "    locales: ['en', { path: 'french', codes: ['fr', 'fr-CA'] },],",
      '  },',
      '};',
      '',
    ].join('\n');
    const step = integrateOf(await stepsWith(text));
    expect(step?.after).toBe(text.replace("codes: ['fr', 'fr-CA'] },]", `codes: ['fr', 'fr-CA'] }, ${ENV},]`));
  });

  // Example finding (the IZZY example app): `locales` imported from a module that already adds en-XA behind its own
  // flag was rewritten to spread it and add en-XA again, so the rendered build listed en-XA twice. Every value but a
  // literal array is left as it is, with the change named for the developer.
  it.each([
    ['a shorthand property bound to an import (the example)', "import { defineConfig } from 'astro/config';\nimport { locales } from './src/i18n/locales.mjs';\n\nexport default defineConfig({\n  i18n: {\n    defaultLocale: 'en',\n    locales,\n  },\n});\n", 7, 'locales'],
    ['a call', "import { all } from './locales.mjs';\nexport default { i18n: { defaultLocale: 'en', locales: all() } };\n", 2, 'all()'],
    ['an array that spreads another value', "import base from './locales.mjs';\nexport default { i18n: { defaultLocale: 'en', locales: [...base, 'fr'] } };\n", 2, "[...base, 'fr']"],
    ['an array with an identifier element', "import fr from './fr.mjs';\nexport default { i18n: { defaultLocale: 'en', locales: ['en', fr] } };\n", 2, "['en', fr]"],
  ])('leaves %s alone and names the change to make', async (_what, text, line, value) => {
    const steps = await stepsWith(text);
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toEqual([notLiteral(line, value)]);
  });

  it('plans no edit and no next step for a literal array that already lists the pseudo-locale', async () => {
    for (const locales of ["['en', 'en-XA']", "['en', { path: 'pseudo', codes: ['en-XA'] }]"]) {
      const steps = await stepsWith(`export default { i18n: { defaultLocale: 'en', locales: ${locales} } };\n`);
      expect(integrateOf(steps)).toBeUndefined();
      expect(nextOf(steps)).toEqual([]);
    }
  });

  it('reads a config bound to a const, in a TypeScript file with `satisfies`', async () => {
    const text = [
      "import type { AstroUserConfig } from 'astro';",
      "const config = { i18n: { defaultLocale: 'en', locales: ['en'] } } satisfies AstroUserConfig;",
      'export default config;',
      '',
    ].join('\n');
    const step = integrateOf(await stepsWith(text, 'astro.config.ts'));
    expect(step).toMatchObject({ path: 'astro.config.ts', after: text.replace("locales: ['en']", `locales: ['en', ${ENV}]`) });
  });

  it("still repairs i18n.locales when the marker sits elsewhere in the file (an earlier run's misplaced edit)", async () => {
    const text = [
      'export default {',
      "  i18n: { defaultLocale: 'en', locales: ['en'] },",
      `  integrations: [{ name: 'x', hooks: {}, locales: ['en', ${ENV}] }],`,
      '};',
      '',
    ].join('\n');
    const step = integrateOf(await stepsWith(text));
    expect(step?.after).toBe(text.replace("locales: ['en'] }", `locales: ['en', ${ENV}] }`));
  });

  it('leaves i18n.locales alone when it already adds the pseudo-locale (a re-run)', async () => {
    const text = `export default { i18n: { defaultLocale: 'en', locales: ['en', ${ENV}] } };\n`;
    const steps = await stepsWith(text);
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toEqual([]);
  });

  it('plans no edit and no next step for a config with no i18n block (the states route uses the scaffold locales)', async () => {
    const steps = await stepsWith("import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n");
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toEqual([]);
  });

  it.each([
    ['an i18n value that is not an object literal', "import shared from './i18n.mjs';\nexport default { i18n: shared };\n"],
    ['i18n spread in from elsewhere', "import base from './base.mjs';\nexport default { ...base };\n"],
    ['a config that is a function call result', "import make from './make.mjs';\nexport default make();\n"],
    ['a locales value with holes', "export default { i18n: { defaultLocale: 'en', locales: ['en', , ] } };\n"],
  ])('leaves the file intact and names the manual change for %s', async (_what, text) => {
    const steps = await stepsWith(text);
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toEqual([
      "Add the pseudo-locale en-XA to i18n.locales in astro.config.mjs when IZZY_DS_PSEUDO is '1' (izzy-ds could not find that property safely to edit it): " +
        `for a literal array, append ${ENV}. The rendered stage builds with IZZY_DS_PSEUDO=1 and loads its pages under /en-XA/.`,
    ]);
  });

  it('leaves a file oxc cannot parse intact and names the manual change', async () => {
    const steps = await stepsWith('export default { i18n: { locales: [ };\n');
    expect(integrateOf(steps)).toBeUndefined();
    expect(nextOf(steps)).toHaveLength(1);
  });
});

// PR #29 review F07: the states route carries the scaffold's locales and pseudo-locale, for an app without Astro i18n
// (test/adapters/web/astro-states-route.slow.test.ts builds it with real Astro).
describe('the states route the install plans', () => {
  it("names the config's locales and the pseudo-locale it falls back to when astro.config has no i18n block", async () => {
    const steps = await stepsWith("import { defineConfig } from 'astro/config';\n\nexport default defineConfig({});\n");
    const route = steps.find((s): s is Extract<PlanStep, { kind: 'create' }> => s.kind === 'create' && s.path.endsWith('[state].astro'));
    expect(route?.contents).toContain('const SCAFFOLD_LOCALES = /* izzy-ds:locales */ ["en"];');
    expect(route?.contents).toContain('const SCAFFOLD_PSEUDO = /* izzy-ds:pseudo */ "en-XA";');
    expect(route?.contents).not.toContain('throw new Error(\'izzy-ds states route: astro.config.mjs has no i18n.locales\')');
  });
});
