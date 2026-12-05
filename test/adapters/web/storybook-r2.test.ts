// Plan 4 Task 13, round 2: the Storybook path never counts a story as checked when it wasn't, and never lets an override
// go unrecorded. Every story text, report, index and package below is a test input; the fake `vitest` writes the report a
// test gives it, so the run's exit codes, statuses and deadline are tested without a browser.
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedStories, projectA11yTags, runStorybookA11y, storyA11yOverrides, storybookVitestConfig, storyFile, storyIndex, storyUnits,
  uncheckedTags, UNANALYSABLE, type StoryIndexEntry, type StoryRuns,
} from '../../../src/adapters/web/rendered/storybook-a11y.js';
import { splitCollisions } from '../../../src/adapters/web/rendered/gallery.js';
import { mergeStorybookA11y, planUnits, storybookA11yAt } from '../../../src/adapters/web/rendered/run-rendered.js';
import { storyRendered } from '../../../src/adapters/web/rendered/suite.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { loadConfig } from '../../../src/core/config.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import type { RenderConfig } from '../../../src/core/types.js';
import { renderedUnitId } from '../../../src/check/units.js';
import type { ThemesManifest } from '../../../src/adapters/web/tokens/output.js';
import { tempDir } from '../../helpers/temp.js';

const LIGHT: RenderConfig = { brand: 'fx', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
const DARK: RenderConfig = { ...LIGHT, appearance: 'dark' };
const AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const AAA = [...AA, 'wcag2aaa', 'wcag21aaa'];
const NOTE = "axe color-contrast, color-contrast-enhanced and link-in-text-block not judged under forced colours: the palette is the user's, and axe reads the author's colours";
// test input: a story test's failure message as addon-a11y 10.6.4 words it, one quoted line per violation
const violations = (...named: string[]) =>
  `expect(received).toHaveNoViolations()\n\n${named.map((n) => `Expected the HTML found at $('button') to have no violations:\n\nReceived:\n\n"${n}"\n\nFix any of the following:`).join('\n\n')}`;
const markers = (text: string, opts?: { preview?: boolean }) => storyA11yOverrides(text, opts).map((o) => [o.exportName, o.marker]);
const story = (id: string, exportName: string | undefined, extra: Partial<StoryIndexEntry> = {}): StoryIndexEntry =>
  ({ id, name: exportName ?? id, importPath: './src/B.stories.tsx', ...(exportName === undefined ? {} : { exportName }), ...extra });
const runs = (ran: string[], failed: [string, string[]][] = [], other: [string, string][] = []): StoryRuns =>
  ({ ran: new Set(ran), failed: new Map(failed), other: new Map(other) });

// ---- finding 1: two stories, one unit id ----
describe('unit id collisions (finding 1)', () => {
  const forms = { component: 'Button', state: 'primary', storyId: 'forms-button--primary' };
  const marketing = { component: 'Button', state: 'primary', storyId: 'marketing-button--primary' };

  it('splits the entries that share a component and state from the rest', () => {
    const other = { component: 'Button', state: 'muted', storyId: 'forms-button--muted' };
    const { unique, collided } = splitCollisions([forms, other, marketing]);
    expect(unique).toEqual([other]);
    expect(collided).toEqual([{ component: 'Button', state: 'primary', entries: [forms, marketing] }]);
  });

  it('storyUnits throws instead of letting a later clean story replace an earlier failing one', () => {
    const input = {
      stories: [{ entry: forms, story: story('forms-button--primary', 'Primary') }, { entry: marketing, story: story('marketing-button--primary', 'Primary') }],
      result: runs(['forms-button--primary', 'marketing-button--primary'], [['forms-button--primary', ['contrast (color-contrast)']]]),
      overrides: new Map(), preview: null, config: LIGHT, forcedColors: false, fileOf: () => 'src/B.stories.tsx', why: 'run',
    };
    expect(() => storyUnits(input)).toThrow(/forms-button--primary and marketing-button--primary both map to unit web:rendered:Button\/primary@/);
  });

  it('planUnits throws for two entries with one unit id, on either gallery', async () => {
    const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-static'));
    const config = await loadConfig(root);
    const ctx = { root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), tier: 'pr', scope: { all: true } } as unknown as AdapterContext<WebOptions>;
    const themes: ThemesManifest = { v: 1, prefix: 'fx', brands: ['fx'], appearances: ['light'], default: { brand: 'fx', appearance: 'light' }, projection: { brand: 'fx', appearance: 'light' }, tailwind: {} };
    expect(() => planUnits(ctx, themes, [LIGHT], [{ component: 'Button', state: 'default' }, { component: 'Button', state: 'default' }], [], 'http://127.0.0.1:4391'))
      .toThrow(/two units have the id web:rendered:Button\/default@/);
  });
});

// ---- finding 2: no exportName in index.json ----
describe('a story without an export name (finding 2)', () => {
  it('gets every override of its file', () => {
    const text = "export const Default = {};\n// izzy-ds: test input\nexport const Disabled = { parameters: { a11y: { test: 'todo' } } };";
    const r = storyUnits({
      stories: [{ entry: { component: 'Button', state: 'disabled', storyId: 's' }, story: story('s', undefined) }],
      result: runs(['s']), overrides: new Map([['./src/B.stories.tsx', storyA11yOverrides(text)]]), preview: null,
      config: LIGHT, forcedColors: false, fileOf: () => 'src/B.stories.tsx', why: 'run',
    });
    const unit = r.get(renderedUnitId('web', 'Button', 'disabled', LIGHT));
    expect(unit).toMatchObject({ findings: [{ rule: 'web/storybook-a11y-override', suppression: { marker: 'storybook a11y.test todo', reason: 'test input' } }] });
  });
});

// ---- finding 3: overrides the parser can't see ----
describe('overrides that are not plain literals (finding 3)', () => {
  it('(a) a story that spreads another story inherits its override, under its own export name', () => {
    const text = "export const A = { parameters: { a11y: { test: 'off' } } };\nexport const B = { ...A, args: {} };\nexport const C: object = A;";
    expect(markers(text)).toEqual([['A', 'storybook a11y.test off'], ['B', 'storybook a11y.test off'], ['C', 'storybook a11y.test off']]);
  });

  it('(b) a spread in parameters, an identifier for parameters or a11y, an imported object', () => {
    expect(markers("import { shared } from './shared';\nexport const A = { parameters: { ...shared } };")).toEqual([['A', `${UNANALYSABLE}: a spread in parameters`]]);
    expect(markers("import { shared } from './shared';\nexport const A = { parameters: shared };")).toEqual([['A', `${UNANALYSABLE}: parameters is not a literal object`]]);
    expect(markers("import { a11y } from './a11y';\nexport const A = { parameters: { a11y } };")).toEqual([['A', `${UNANALYSABLE}: parameters.a11y is not a literal object`]]);
    expect(markers("import { base } from './base';\nexport const A = { ...base };")).toEqual([['A', `${UNANALYSABLE}: the story spreads an object this file does not declare`]]);
  });

  it('(c) a mode that is a constant, (d) a computed key', () => {
    expect(markers("const MODE = 'off';\nexport const A = { parameters: { a11y: { test: MODE } } };")).toEqual([['A', `${UNANALYSABLE}: a11y.test is not a literal`]]);
    expect(markers("export const A = { parameters: { ['a11y']: { test: 'off' } } };")).toEqual([['A', 'storybook a11y.test off']]);
    expect(markers("const K = 'a11y';\nexport const A = { parameters: { [K]: { test: 'off' } } };")).toEqual([['A', `${UNANALYSABLE}: a computed key in parameters`]]);
  });

  it('(e) the export name comes from the declarator that holds the override', () => {
    const found = storyA11yOverrides("export const A = {},\n  B = { parameters: { a11y: { test: 'off' } } };");
    expect(found.map((o) => [o.exportName, o.marker, o.from, o.to])).toEqual([['B', 'storybook a11y.test off', 2, 2]]);
  });

  it('(f) a11y.context, a11y.options, other config keys, a rule with a selector and globals.a11y are overrides', () => {
    expect(markers("export const A = { parameters: { a11y: { context: { exclude: ['.x'] } } } };")).toEqual([['A', 'storybook a11y.context']]);
    expect(markers("export const A = { parameters: { a11y: { options: { rules: { 'color-contrast': { enabled: false } } } } } };")).toEqual([['A', 'storybook a11y.options']]);
    expect(markers('export const A = { parameters: { a11y: { config: { disableOtherRules: true } } } };')).toEqual([['A', 'storybook a11y.config.disableOtherRules']]);
    expect(markers("export const A = { parameters: { a11y: { config: { rules: [{ id: 'region', selector: '.x' }] } } } };")).toEqual([['A', 'storybook a11y rule region configured']]);
    expect(markers('export const A = { globals: { a11y: { manual: true } } };')).toEqual([['A', 'storybook globals.a11y']]);
  });

  it('reads the meta through `export default meta`, and a story built by a call other than meta.story()', () => {
    expect(markers("import { shared } from './s';\nconst meta = { title: 'X', ...shared };\nexport default meta;")).toEqual([[undefined, `${UNANALYSABLE}: the story spreads an object this file does not declare`]]);
    expect(markers("import { make } from './s';\nexport const A = make();")).toEqual([['A', `${UNANALYSABLE}: the story is built by a call`]]);
    expect(markers("export const A = meta.story({ parameters: { a11y: { test: 'todo' } } });")).toEqual([['A', 'storybook a11y.test todo']]);
  });

  it('keeps the plain forms quiet: a helper object a story spreads, args, a CSF 2 function, the preview runOnly', () => {
    expect(markers("const base = { args: { x: 1 } };\nexport const A = { ...base, args: { ...base.args } };\nexport const B = () => null;")).toEqual([]);
    expect(markers("export default { parameters: { a11y: { test: 'error', options: { runOnly: ['wcag2a'] } } } };", { preview: true })).toEqual([]);
    expect(markers("export default { parameters: { a11y: { test: 'error', options: { runOnly: ['wcag2a'] } } } };")).toEqual([[undefined, 'storybook a11y.options']]);
  });
});

// ---- finding 4: a status other than passed or failed ----
describe('statuses (finding 4)', () => {
  const index = storyIndex({ v: 5, entries: { s: { type: 'story', id: 's', name: 'S', importPath: './src/B.stories.tsx', exportName: 'S' } } });
  for (const status of ['skipped', 'pending', 'todo', 'disabled']) {
    it(`does not count a ${status} story as checked`, () => {
      const r = failedStories({ testResults: [{ name: '/w/src/B.stories.tsx', status: 'passed', assertionResults: [{ status, title: 'S', meta: { storyId: 's' } }] }] }, index, '/w');
      expect(r.ran.has('s')).toBe(false);
      expect(r.other.get('s')).toBe(status);
      const units = storyUnits({ stories: [{ entry: { component: 'B', state: 's', storyId: 's' }, story: index[0]! }], result: r, overrides: new Map(), preview: null, config: LIGHT, forcedColors: false, fileOf: () => 'x', why: 'run' });
      expect([...units.values()]).toEqual([{ error: `run has no result for story s: Vitest reports it ${status}, so addon-a11y didn't check it` }]);
    });
  }
});

// ---- finding 5: a failed run that no story explains ----
describe('a failed run with no failed story (finding 5)', () => {
  const index = storyIndex({ v: 5, entries: { s: { type: 'story', id: 's', name: 'S', importPath: './src/B.stories.tsx' } } });
  const passed = [{ status: 'passed', title: 'S', meta: { storyId: 's' } }];
  const file = (status: string) => ({ name: '/w/src/B.stories.tsx', status, message: 'afterAll hook failed', assertionResults: passed });
  it('throws for exit code 1, success: false, failed suites, and a failed file whose tests all passed', () => {
    expect(() => failedStories({ testResults: [file('passed')] }, index, '/w', 1)).toThrow(/exited with 1.*no story test failed/);
    expect(() => failedStories({ success: false, testResults: [file('passed')] }, index, '/w', 0)).toThrow(/success: false/);
    expect(() => failedStories({ numFailedTestSuites: 1, testResults: [file('passed')] }, index, '/w')).toThrow(/1 suites failed/);
    expect(() => failedStories({ testResults: [file('failed')] }, index, '/w')).toThrow(/failed, but none of its story tests did: afterAll hook failed/);
  });
  it('accepts exit code 1 that a failed story explains', () => {
    const r = failedStories({ success: false, testResults: [{ name: '/w/src/B.stories.tsx', status: 'failed', assertionResults: [{ status: 'failed', title: 'S', meta: { storyId: 's' }, failureMessages: ['x'] }] }] }, index, '/w', 1);
    expect([...r.failed.keys()]).toEqual(['s']);
  });
});

// ---- finding 6: forced colours and the WCAG level ----
describe('forced colours and the WCAG level (finding 6)', () => {
  const input = { root: '/w', configDir: '/w/.storybook', project: 'p', config: LIGHT, viewport: { width: 1280, height: 800 }, modules: { storybookTest: '/m/a.js', playwright: '/m/b.js' } };
  it('emulates forced colours in the browser context of the forced-colours run only', () => {
    expect(storybookVitestConfig({ ...input, forcedColors: true })).toContain("provider: playwright({ contextOptions: { forcedColors: 'active' } })");
    expect(storybookVitestConfig(input)).toContain('provider: playwright()');
  });
  it("reads the preview's runOnly tags, and names the plan's tags it leaves out", () => {
    expect(projectA11yTags("export default { parameters: { a11y: { test: 'error' } } };")).toBe('default');
    expect(projectA11yTags("export default { parameters: { a11y: { test: 'error', options: { runOnly: ['wcag2a', 'wcag2aa'] } } } };")).toEqual(['wcag2a', 'wcag2aa']);
    expect(projectA11yTags("export default { parameters: { a11y: { test: 'error', options: { runOnly: { type: 'tag', values: ['wcag2aaa'] } } } } };")).toEqual(['wcag2aaa']);
    expect(projectA11yTags("import { o } from './o';\nexport default { parameters: { a11y: { test: 'error', options: o } } };")).toBeNull();
    expect(uncheckedTags('default', AA, AA)).toEqual([]);
    expect(uncheckedTags('default', AAA, AA)).toEqual(['wcag2aaa', 'wcag21aaa']);
    expect(uncheckedTags(['wcag2a'], AA, AA)).toEqual(['wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
    expect(uncheckedTags(null, AA, AA)).toBeNull();
  });
  it('makes the forced-colours unit with the forced-colors check', () => {
    const r = storyUnits({ stories: [{ entry: { component: 'B', state: 's', storyId: 's' }, story: story('s', 'S') }], result: runs(['s'], [['s', ['v (color-contrast)']]]), overrides: new Map(), preview: null, config: LIGHT, forcedColors: true, fileOf: () => 'x', why: 'run' });
    expect([...r.keys()]).toEqual([renderedUnitId('web', 'B', 's', LIGHT, 'forced-colors')]);
    expect([...r.values()][0]).toMatchObject({ findings: [{ rule: 'web/storybook-a11y', render: { check: 'forced-colors' } }] });
  });

  // addon-a11y runs axe in the story's page with the project's own parameters, so the kit leaves the colour rules out
  // where it reads the forced run's report
  const index = storyIndex({ v: 5, entries: { s: { type: 'story', id: 's', name: 'S', importPath: './src/B.stories.tsx' } } });
  const reportOf = (failureMessages: string[]) => ({ success: false, testResults: [{ name: '/w/src/B.stories.tsx', status: 'failed', assertionResults: [{ status: 'failed', title: 'S', meta: { storyId: 's' }, failureMessages }] }] });
  const lines = (messages: string[], unjudged?: readonly string[]) => failedStories(reportOf(messages), index, '/w', 1, unjudged).failed.get('s');
  const COLOUR = ['color-contrast', 'color-contrast-enhanced', 'link-in-text-block'];

  it("drops the violations of the rules it isn't told to judge, and keeps every other", () => {
    const mixed = violations('contrast (color-contrast)', 'enhanced (color-contrast-enhanced)', 'links (link-in-text-block)', 'alt (image-alt)');
    expect(lines([mixed], COLOUR)).toEqual(['alt (image-alt)']);
    expect(lines([mixed])).toEqual(['contrast (color-contrast)', 'enhanced (color-contrast-enhanced)', 'links (link-in-text-block)', 'alt (image-alt)']);
    expect(lines([violations('contrast (color-contrast)', 'links (link-in-text-block)')], COLOUR)).toEqual([]);
  });

  it('never loses a failure that is no violation to a dropped one', () => {
    expect(lines([violations('contrast (color-contrast)'), 'Error: the play function threw\n    at play'], COLOUR)).toEqual(['Error: the play function threw']);
    expect(lines([], COLOUR)).toEqual(['the story test failed']);
  });

  it('says on each forced-colours unit it judged that colours were not judged there, and keeps it through the merge', () => {
    const of = (forcedColors: boolean) => storyUnits({ stories: [{ entry: { component: 'B', state: 's', storyId: 's' }, story: story('s', 'S') }], result: runs(['s']), overrides: new Map(), preview: null, config: LIGHT, forcedColors, fileOf: () => 'x', why: 'run' });
    expect([...of(false).values()]).toStrictEqual([{ findings: [] }]);
    const forced = of(true);
    expect([...forced.values()]).toEqual([{ findings: [], notes: [NOTE] }]);
    const unit = renderedUnitId('web', 'B', 's', LIGHT, 'forced-colors');
    expect(mergeStorybookA11y([], forced)).toEqual([{ unit, scope: 'web', stage: 'rendered', outcome: 'pass', findings: [], detail: NOTE }]);
    // a unit the Playwright pass made already keeps its own detail beside it
    expect(mergeStorybookA11y([{ unit, scope: 'web', stage: 'rendered', outcome: 'pass', findings: [], detail: 'test input' }], forced)[0]!.detail).toBe(`test input; ${NOTE}`);
  });
});

// ---- finding 7: one story without a result ----
describe('a story without a result (finding 7)', () => {
  it('is its own unit error, naming its tags; the other stories keep their results', () => {
    const r = storyUnits({
      stories: [{ entry: { component: 'B', state: 'a', storyId: 'a' }, story: story('a', 'A') }, { entry: { component: 'B', state: 'x', storyId: 'x' }, story: story('x', 'X', { tags: ['dev', '!test'] }) }],
      result: runs(['a']), overrides: new Map(), preview: null, config: LIGHT, forcedColors: false, fileOf: () => 'x', why: 'run',
    });
    expect(r.get(renderedUnitId('web', 'B', 'a', LIGHT))).toEqual({ findings: [] });
    expect(r.get(renderedUnitId('web', 'B', 'x', LIGHT))).toEqual({ error: "run has no result for story x: its tags are dev, !test; addon-vitest runs only stories tagged 'test' (a '!test' tag excludes one)" });
  });
  it('mergeStorybookA11y makes that unit an error and keeps its findings', () => {
    const merged = mergeStorybookA11y([{ unit: 'u', scope: 'web', stage: 'rendered', outcome: 'fail', findings: [{ rule: 'web/x', scope: 'web', stage: 'rendered', message: 'test input' }] }], new Map([['u', { error: 'no result' }], ['v', { error: 'no result' }]]));
    expect(merged.map((m) => [m.unit, m.outcome, m.findings.length, m.detail])).toEqual([
      ['u', 'error', 1, 'the Storybook accessibility pass: no result'], ['v', 'error', 0, 'the Storybook accessibility pass: no result'],
    ]);
  });
});

// ---- finding 8: a story file outside the package directory; a reason inside a multi-line override ----
describe('story files and reasons (finding 8)', () => {
  it('reads a story file outside the package directory relative to the repo root', async () => {
    const root = realpathSync(tempDir('izzy-sb-r2-'));
    mkdirSync(path.join(root, 'apps/web'), { recursive: true });
    mkdirSync(path.join(root, 'shared'), { recursive: true });
    writeFileSync(path.join(root, 'shared/B.stories.tsx'), 'export const A = {};\n');
    expect(await storyFile(root, path.join(root, 'apps/web'), '../../shared/B.stories.tsx')).toBe('shared/B.stories.tsx');
    expect(await storyFile(root, path.join(root, 'apps/web'), './src/B.stories.tsx')).toBe('apps/web/src/B.stories.tsx');
    await expect(storyFile(root, path.join(root, 'apps/web'), '../../../outside.stories.tsx')).rejects.toThrow();
  });
  it('takes a reason comment anywhere within a multi-line override', () => {
    const text = ['export const A = { parameters: { a11y: { config: { rules: [', '  {', "    id: 'color-contrast',", '    enabled: false, // izzy-ds: test input', '  },', '] } } } };'].join('\n');
    expect(storyA11yOverrides(text)).toMatchObject([{ marker: 'storybook a11y rule color-contrast disabled', line: 2, reason: 'test input' }]);
  });
});

// ---- finding 9: the story wait fails fast ----
describe('the story wait (finding 9)', () => {
  it('gives every wait its own timeout and says when the page has no Storybook preview', async () => {
    const calls: unknown[] = [];
    const page = {
      waitForFunction: (_fn: unknown, _arg: unknown, opts: unknown) => {
        calls.push(opts);
        return Promise.reject(new Error('Timeout 10000ms exceeded.'));
      },
      evaluate: () => Promise.resolve(''),
    };
    await expect(storyRendered(page as never)).rejects.toThrow(/no Storybook preview on this page: window.__STORYBOOK_PREVIEW__ is absent after 10 s/);
    expect(calls).toEqual([{ polling: 50, timeout: 10_000 }]);
  });
  it('names the internal property when the render phase never ends', async () => {
    const calls: unknown[] = [];
    let n = 0;
    const page = {
      waitForFunction: (_fn: unknown, _arg: unknown, opts: unknown) => {
        calls.push(opts);
        return n++ === 0 ? Promise.resolve({ jsonValue: () => Promise.resolve(true) }) : Promise.reject(new Error('Timeout 30000ms exceeded.'));
      },
      evaluate: () => Promise.resolve(''),
    };
    await expect(storyRendered(page as never)).rejects.toThrow(/currentRender.phase never became finished/);
    expect(calls).toEqual([{ polling: 50, timeout: 10_000 }, { polling: 50, timeout: 30_000 }]);
  });
});

// ---- the run itself, through a fake vitest (findings 4, 5, 7, 10) ----
describe('runStorybookA11y with a fake vitest', () => {
  // test input: a package with the two modules the config imports, a `vitest` whose run writes the given report
  function project(behaviour: { exit: number; sleepMs?: number; report?: unknown }): AdapterContext<WebOptions> {
    const dir = realpathSync(tempDir('izzy-sb-r2-'));
    const put = (rel: string, text: string) => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    };
    put('package.json', '{"name":"fake-app","private":true}\n');
    put('node_modules/@storybook/addon-vitest/package.json', '{"name":"@storybook/addon-vitest","version":"10.6.4","exports":{"./vitest-plugin":"./plugin.js"}}\n');
    put('node_modules/@storybook/addon-vitest/plugin.js', 'export const storybookTest = () => ({});\n');
    put('node_modules/@vitest/browser-playwright/package.json', '{"name":"@vitest/browser-playwright","version":"5.0.3","exports":{".":"./index.js"}}\n');
    put('node_modules/@vitest/browser-playwright/index.js', 'export const playwright = () => ({});\n');
    put('node_modules/vitest/package.json', '{"name":"vitest","version":"5.0.3","bin":{"vitest":"vitest.mjs"}}\n');
    put('node_modules/vitest/vitest.mjs', [
      "import { writeFileSync } from 'node:fs';",
      `const b = ${JSON.stringify(behaviour)};`,
      "const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice('--outputFile='.length);",
      'setTimeout(() => { if (b.report !== undefined) writeFileSync(out, JSON.stringify(b.report)); process.exit(b.exit); }, b.sleepMs ?? 0);',
    ].join('\n'));
    chmodSync(path.join(dir, 'node_modules/vitest/vitest.mjs'), 0o755);
    put('.storybook/preview.tsx', "export default { parameters: { a11y: { test: 'error' } } };\n");
    put('src/B.stories.tsx', 'export const A = {};\n');
    put('storybook-static/index.json', JSON.stringify({ v: 5, entries: { 'b--a': { type: 'story', id: 'b--a', name: 'A', title: 'B', importPath: './src/B.stories.tsx', exportName: 'A', tags: ['dev', 'test'] } } }));
    const options = webOptionsSchema.parse({ rendered: { gallery: { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' }, build: null, serve: null, baseUrl: null, routes: [] } });
    return { root: dir, config: { packageDir: '.', a11yLevel: 'AA' }, options } as unknown as AdapterContext<WebOptions>;
  }
  const entries = [{ component: 'B', state: 'a', storyId: 'b--a' }];
  const passedReport = { success: true, testResults: [{ name: 'src/B.stories.tsx', status: 'passed', assertionResults: [{ status: 'passed', title: 'A', meta: { storyId: 'b--a' } }] }] };
  const idOf = (c: RenderConfig) => renderedUnitId('web', 'B', 'a', c);

  it('passes a story whose test passed, in a run that exited 0', async () => {
    const r = await runStorybookA11y(project({ exit: 0, report: passedReport }), [LIGHT], entries);
    expect(r.get(idOf(LIGHT))).toEqual({ findings: [] });
  });

  it('makes the units an error for exit code 1 with every story passed (finding 5)', async () => {
    const r = await runStorybookA11y(project({ exit: 1, report: passedReport }), [LIGHT], entries);
    expect(r.get(idOf(LIGHT))).toMatchObject({ error: expect.stringMatching(/it exited with 1.*no story test failed/) });
  });

  it('makes a skipped story its unit error (finding 4)', async () => {
    const skipped = { testResults: [{ name: 'src/B.stories.tsx', status: 'skipped', assertionResults: [{ status: 'skipped', title: 'A', meta: { storyId: 'b--a' } }] }] };
    const r = await runStorybookA11y(project({ exit: 0, report: skipped }), [LIGHT], entries);
    expect(r.get(idOf(LIGHT))).toMatchObject({ error: expect.stringMatching(/Vitest reports it skipped/) });
  });

  it('makes a story with no result its unit error, with its tags (finding 7)', async () => {
    const r = await runStorybookA11y(project({ exit: 0, report: { testResults: [] } }), [LIGHT], entries);
    expect(r.get(idOf(LIGHT))).toMatchObject({ error: expect.stringMatching(/no result for story b--a: its tags are dev, test$/) });
  });

  it('stops at one shared deadline for every run, and says so for the runs it left no time for (finding 10)', async () => {
    const started = Date.now();
    const r = await runStorybookA11y(project({ exit: 0, sleepMs: 5_000, report: passedReport }), [LIGHT, DARK], entries, { limits: { runMs: 60_000, passMs: 1_500 } });
    expect(Date.now() - started).toBeLessThan(4_500);
    expect(r.get(idOf(LIGHT))).toMatchObject({ error: expect.stringMatching(/stopped at the Storybook pass's deadline \(1.5 s for every run\)/) });
    expect(r.get(idOf(DARK))).toMatchObject({ error: expect.stringMatching(/didn't start: the Storybook pass ran out of its 1.5 s/) });
  }, 20_000);

  it('runs once more under forced colours at nightly, and notes the AAA tags the preview leaves out (finding 6)', async () => {
    const ctx = project({ exit: 0, report: passedReport });
    (ctx.config as { a11yLevel: string }).a11yLevel = 'AAA';
    const { byUnit, units } = await storybookA11yAt(ctx, { dir: ctx.root } as never, [LIGHT], entries, { a11yTags: AAA, forcedColors: DARK });
    expect([...byUnit.keys()]).toEqual([idOf(LIGHT), renderedUnitId('web', 'B', 'a', DARK, 'forced-colors')]);
    expect(units).toEqual([expect.objectContaining({
      unit: 'web:rendered:storybook-a11y:wcag-level', outcome: 'not-run',
      detail: expect.stringMatching(/leave out the WCAG AAA tags wcag2aaa, wcag21aaa, so their rules weren't checked/),
    })]);
  });

  it('reports a colour violation in the plain run and not in the forced-colours one, which says so', async () => {
    const failed = { success: false, testResults: [{ name: 'src/B.stories.tsx', status: 'failed', assertionResults: [{ status: 'failed', title: 'A', meta: { storyId: 'b--a' }, failureMessages: [violations('contrast (color-contrast)')] }] }] };
    const r = await runStorybookA11y(project({ exit: 1, report: failed }), [LIGHT], entries, { forcedColors: LIGHT });
    expect(r.get(idOf(LIGHT))).toMatchObject({ findings: [{ rule: 'web/storybook-a11y', snippet: 'contrast (color-contrast)' }] });
    expect(r.get(renderedUnitId('web', 'B', 'a', LIGHT, 'forced-colors'))).toEqual({ findings: [], notes: [NOTE] });
  });
});
