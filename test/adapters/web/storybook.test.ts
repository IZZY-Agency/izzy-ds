// Plan 4 Task 13: the Storybook path's pure parts. The Storybook build and the Vitest run are in storybook.slow.test.ts.
// Every story text below is a test input.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { failedStories, failureLines, projectA11yEnforced, storyA11yOverrides, storybookVitestConfig, storyIndex } from '../../../src/adapters/web/rendered/storybook-a11y.js';
import { applyIzzyDsGlobals } from '../../../src/adapters/web/storybook.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { mergeStorybookA11y, storybookA11yAt } from '../../../src/adapters/web/rendered/run-rendered.js';
import { previewEnforcesA11y } from '../../../src/adapters/web/rendered/storybook-a11y.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import type { CheckUnitResult, Finding, RenderConfig } from '../../../src/core/types.js';
import { CONTRAST, CONTRAST_URL, matcherMessage } from '../../support/addon-a11y-message.js';
import { tempDir } from '../../helpers/temp.js';

const repo = path.join(import.meta.dirname, '../../..');

describe('storyA11yOverrides', () => {
  const stories = [
    "import type { Meta } from '@storybook/react-vite';",
    'export default { title: "Components/Button" };',
    '',
    '// izzy-ds: test input',
    "export const Todo = { parameters: { a11y: { test: 'todo' } } };",
    'export const Off = {',
    '  parameters: {',
    "    a11y: { test: 'off' }, // izzy-ds: off for a reason",
    '  },',
    '};',
    'export const Disabled = { parameters: { a11y: { disable: true } } };',
    'export const Rule = {',
    '  parameters: {',
    '    a11y: {',
    '      // izzy-ds: rule off, test input',
    "      config: { rules: [{ id: 'color-contrast', enabled: false }] },",
    '    },',
    '  },',
    '};',
    'export const Fine = { parameters: { a11y: { test: "error" } } };',
    'export const NoA11y = {};',
  ].join('\n');
  const found = storyA11yOverrides(stories);
  const byExport = (name: string) => found.filter((o) => o.exportName === name);

  it('finds each of the four overrides with its marker and rules', () => {
    expect(found.map((o) => [o.exportName, o.marker, o.rules])).toEqual([
      ['Todo', 'storybook a11y.test todo', '*'],
      ['Off', 'storybook a11y.test off', '*'],
      ['Disabled', 'storybook a11y.disable', '*'],
      ['Rule', 'storybook a11y rule color-contrast disabled', ['color-contrast']],
    ]);
  });

  it('spans the story export, and reports the line of the override and its text', () => {
    expect(byExport('Todo')[0]).toMatchObject({ from: 5, to: 5, line: 5, text: "test: 'todo'" });
    expect(byExport('Off')[0]).toMatchObject({ from: 6, to: 10, line: 8, text: "test: 'off'" });
    expect(byExport('Disabled')[0]).toMatchObject({ from: 11, to: 11, line: 11, text: 'disable: true' });
    expect(byExport('Rule')[0]).toMatchObject({ from: 12, to: 19, line: 16, text: "{ id: 'color-contrast', enabled: false }" });
  });

  it('reads the reason from an `// izzy-ds:` comment on the line above or on the same line', () => {
    expect(byExport('Todo')[0]!.reason).toBe('test input'); // the line above
    expect(byExport('Off')[0]!.reason).toBe('off for a reason'); // the same line
    expect(byExport('Rule')[0]!.reason).toBe('rule off, test input'); // the line above the override, inside the story
    expect(byExport('Disabled')[0]).not.toHaveProperty('reason'); // none
  });

  it('gives a comment that is not an `// izzy-ds:` one, or sits two lines away, no say', () => {
    const text = [
      'export default {};',
      '// izzy-ds: too far',
      '',
      "export const A = { parameters: { a11y: { test: 'todo' } } };",
      '// a plain comment',
      "export const B = { parameters: { a11y: { test: 'todo' } } };",
      "export const C = { parameters: { a11y: { test: 'todo' } } }; // izzy-ds:",
      "export const D = { parameters: { a11y: { test: 'todo' } } }; // izzy-ds:   ",
      'export const X = {}; // izzy-ds: belongs to X, not to the story below',
      "export const E = { parameters: { a11y: { test: 'todo' } } };",
    ].join('\n');
    expect(storyA11yOverrides(text).map((o) => o.reason)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('spans the whole file for a meta-level override', () => {
    const text = ['const meta = {', "  title: 'Components/Button',", "  parameters: { a11y: { test: 'off' } },", '};', 'export default meta;', 'export const A = {};'].join('\n');
    const [o] = storyA11yOverrides(text);
    expect(o).toMatchObject({ marker: 'storybook a11y.test off', from: 1, to: 6, line: 3 });
    expect(o!.exportName).toBeUndefined();
    const inline = storyA11yOverrides("export default { parameters: { a11y: { disable: true } } };\nexport const A = {};\n");
    expect(inline[0]).toMatchObject({ marker: 'storybook a11y.disable', from: 1, to: 3 });
  });

  it('leaves out what is no override', () => {
    expect(storyA11yOverrides("export const A = { parameters: { a11y: { test: 'error' } } };")).toEqual([]);
    expect(storyA11yOverrides('export const A = { parameters: { a11y: { disable: false } } };')).toEqual([]);
    expect(storyA11yOverrides("export const A = { parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: true }] } } } };")).toEqual([]);
    expect(storyA11yOverrides("export const A = { args: { test: 'todo' }, parameters: { other: { test: 'todo' } } };")).toEqual([]);
    expect(storyA11yOverrides("// a11y: { test: 'todo' }\nexport const A = { name: \"a11y: { test: 'todo' }\" };")).toEqual([]);
    expect(storyA11yOverrides('')).toEqual([]);
  });

  it('reports every rule of a rules list that is turned off, one override each', () => {
    const text = "export const A = { parameters: { a11y: { config: { rules: [{ id: 'color-contrast', enabled: false }, { id: 'region', enabled: false }, { id: 'label', enabled: true }] } } } };";
    expect(storyA11yOverrides(text).map((o) => [o.marker, o.rules])).toEqual([
      ['storybook a11y rule color-contrast disabled', ['color-contrast']],
      ['storybook a11y rule region disabled', ['region']],
    ]);
  });

  it('reads TSX and the `satisfies` and `as` forms, and a story written as a function', () => {
    const text = [
      "import type { StoryObj } from '@storybook/react-vite';",
      'export default { title: "X" } satisfies object;',
      "export const A: StoryObj = { parameters: { a11y: { test: 'todo' } } } as const;",
      "export function B() { return <div className=\"x\" />; }",
      "B.parameters = { a11y: { test: 'off' } };",
    ].join('\n');
    expect(storyA11yOverrides(text).map((o) => [o.exportName, o.marker])).toEqual([
      ['A', 'storybook a11y.test todo'],
      ['B', 'storybook a11y.test off'], // `B.parameters = …` covers story B (round 2: it covered the whole file)
    ]);
  });

  it('accepts a template literal without substitutions as the value', () => {
    expect(storyA11yOverrides('export const A = { parameters: { a11y: { test: `todo` } } };').map((o) => o.marker)).toEqual(['storybook a11y.test todo']);
  });
});

describe('projectA11yEnforced', () => {
  it("is true for parameters: { a11y: { test: 'error' } }", () => {
    expect(projectA11yEnforced("const preview = { parameters: { a11y: { test: 'error' } } };\nexport default preview;")).toBe(true);
    expect(projectA11yEnforced('export default { parameters: { controls: {}, a11y: { test: "error", config: {} } } };')).toBe(true);
    expect(projectA11yEnforced("export const parameters = { a11y: { test: 'error' } };")).toBe(true);
    expect(projectA11yEnforced('export default { parameters: { a11y: { test: `error` } } } satisfies Preview;')).toBe(true);
  });

  it("is false for 'todo', 'off', no a11y, no test, and an a11y that is disabled", () => {
    expect(projectA11yEnforced("export default { parameters: { a11y: { test: 'todo' } } };")).toBe(false);
    expect(projectA11yEnforced("export default { parameters: { a11y: { test: 'off' } } };")).toBe(false);
    expect(projectA11yEnforced('export default { parameters: { controls: {} } };')).toBe(false);
    expect(projectA11yEnforced('export default { parameters: { a11y: {} } };')).toBe(false);
    expect(projectA11yEnforced('export default {};')).toBe(false);
    expect(projectA11yEnforced('')).toBe(false);
    expect(projectA11yEnforced("export default { parameters: { a11y: { test: 'error', disable: true } } };")).toBe(false);
  });

  it('is false when the setting is not the project-wide parameters', () => {
    expect(projectA11yEnforced("export default { decorators: [], globalTypes: { a11y: { test: 'error' } } };")).toBe(false);
    expect(projectA11yEnforced("export default { parameters: { other: { a11y: { test: 'error' } } } };")).toBe(false);
    expect(projectA11yEnforced("// parameters: { a11y: { test: 'error' } }\nexport default {};")).toBe(false);
    expect(projectA11yEnforced("export default { parameters: { a11y: { test: 'errors' } } };")).toBe(false);
    expect(projectA11yEnforced("export default { parameters: { a11y: { test: 'error ' } } };")).toBe(false);
  });

  it('is false for text it cannot parse, instead of throwing', () => {
    expect(projectA11yEnforced('export default {{{')).toBe(false);
  });
});

describe('applyIzzyDsGlobals', () => {
  const stub = () => {
    const setAttribute = vi.fn();
    const removeAttribute = vi.fn();
    return { doc: { documentElement: { setAttribute, removeAttribute } } as unknown as Document, setAttribute, removeAttribute };
  };

  it('sets data-brand, data-theme, dir and lang on <html>', () => {
    const { doc, setAttribute, removeAttribute } = stub();
    applyIzzyDsGlobals({ izzyTheme: 'dark', izzyDir: 'rtl', izzyBrand: 'izzy', locale: 'en-XA' }, doc);
    expect(Object.fromEntries(setAttribute.mock.calls)).toEqual({ 'data-brand': 'izzy', 'data-theme': 'dark', dir: 'rtl', lang: 'en-XA' });
    expect(removeAttribute).toHaveBeenCalledWith('data-contrast'); // dark has none
  });

  it('sets data-theme="dark" and data-contrast="more" for dark-high-contrast', () => {
    const { doc, setAttribute } = stub();
    applyIzzyDsGlobals({ izzyTheme: 'dark-high-contrast', izzyDir: 'ltr', izzyBrand: 'izzy', locale: 'en' }, doc);
    expect(Object.fromEntries(setAttribute.mock.calls)).toMatchObject({ 'data-theme': 'dark', 'data-contrast': 'more' });
  });

  it('removes data-contrast for light, so a story that follows a high-contrast one is not left in it', () => {
    const { doc, setAttribute, removeAttribute } = stub();
    applyIzzyDsGlobals({ izzyTheme: 'light', izzyDir: 'ltr', izzyBrand: 'izzy', locale: 'en' }, doc);
    expect(setAttribute.mock.calls.map((c) => c[0])).not.toContain('data-contrast');
    expect(removeAttribute).toHaveBeenCalledWith('data-contrast');
  });

  it('leaves an attribute alone whose global is absent or not a string, and refuses an unknown appearance', () => {
    const { doc, setAttribute, removeAttribute } = stub();
    applyIzzyDsGlobals({ izzyDir: 5, locale: undefined }, doc);
    expect(setAttribute).not.toHaveBeenCalled();
    expect(removeAttribute).not.toHaveBeenCalled();
    expect(() => applyIzzyDsGlobals({ izzyTheme: 'sepia' }, doc)).toThrow(/not an appearance/);
  });

  it('imports nothing but the appearance module (browser-safe)', () => {
    const text = readFileSync(path.join(repo, 'src/adapters/web/storybook.ts'), 'utf8');
    const specifiers = [...text.matchAll(/^import[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    expect(specifiers).toEqual(['./tokens/appearance.js']);
  });
});

describe('storybookVitestConfig', () => {
  const input = {
    root: '/work/app', configDir: '/work/app/.storybook', project: 'izzy-ds-fx-dark', viewport: { width: 640, height: 400 },
    config: { brand: 'fx', appearance: 'dark', direction: 'rtl', textSize: 'largest', locale: 'en-XA' } as const,
    modules: { storybookTest: '/work/app/node_modules/@storybook/addon-vitest/dist/vitest-plugin/index.js', playwright: '/work/app/node_modules/@vitest/browser-playwright/dist/index.js' },
  };
  const text = storybookVitestConfig(input);

  it('imports only by absolute path, never a bare specifier', () => {
    const specifiers = [...text.matchAll(/\bfrom\s+(['"])([^'"]+)\1/g)].map((m) => m[2]!);
    expect(specifiers.sort()).toEqual([input.modules.playwright, input.modules.storybookTest].sort());
    for (const s of specifiers) expect(path.isAbsolute(s)).toBe(true);
    expect(text).not.toMatch(/\bimport\s*\(|\brequire\s*\(/);
  });

  it("is a plain `export default` whose root is the package directory, with one project of the given name", async () => {
    const mod = (await import(`data:text/javascript,${encodeURIComponent(text.replace(/^import .*$/gm, (l) => (/storybookTest/.test(l) ? 'const storybookTest = (o) => ({ name: "sb", options: o });' : 'const playwright = () => "pw";')))}`)) as {
      default: { root: string; test: { projects: { plugins: { options: Record<string, unknown> }[]; test: { name: string; browser: Record<string, unknown> } }[] } };
    };
    const config = mod.default;
    expect(config.root).toBe('/work/app');
    expect(config.test.projects).toHaveLength(1);
    const project = config.test.projects[0]!;
    expect(project.test.name).toBe('izzy-ds-fx-dark');
    expect(project.test.browser).toEqual({ enabled: true, headless: true, provider: 'pw', instances: [{ browser: 'chromium', viewport: { width: 640, height: 400 } }] });
    expect(project.plugins[0]!.options).toEqual({
      configDir: '/work/app/.storybook',
      initialGlobals: { izzyBrand: 'fx', izzyTheme: 'dark', izzyDir: 'rtl', locale: 'en-XA' },
    });
    expect(Object.keys((project.plugins[0]!.options as { initialGlobals: object }).initialGlobals).sort()).toEqual(['izzyBrand', 'izzyDir', 'izzyTheme', 'locale']);
  });

  it("extends the project's own Vite config when it has one (the React plugin's optimizeDeps reach the browser run), and otherwise extends none", () => {
    const withVite = storybookVitestConfig({ ...input, viteConfig: '/work/app/vite.config.ts' });
    expect(withVite).toContain('extends: "/work/app/vite.config.ts",');
    expect(text).not.toContain('extends');
  });

  it('quotes a path that holds a quote or a backslash', () => {
    const odd = storybookVitestConfig({ ...input, root: "/work/it's \\ here", configDir: "/work/it's \\ here/.storybook" });
    expect(() => new Function(odd.replace(/^import .*$/gm, '').replace('export default', 'return'))).not.toThrow();
  });
});

describe('the fixture decorator', () => {
  it('is a byte copy of the template, at the path Task 15 plans it', () => {
    const template = readFileSync(path.join(repo, 'templates/web/storybook/izzy-ds.decorator.tsx'));
    const copy = readFileSync(path.join(repo, 'test/fixtures/web-react/.storybook/izzy-ds.decorator.tsx'));
    expect(copy.equals(template)).toBe(true);
  });

  it('imports applyIzzyDsGlobals from izzy-ds/web/storybook', () => {
    const text = readFileSync(path.join(repo, 'templates/web/storybook/izzy-ds.decorator.tsx'), 'utf8');
    expect(text).toContain("import { applyIzzyDsGlobals } from 'izzy-ds/web/storybook';");
    expect(text).toContain('applyIzzyDsGlobals(context.globals)');
  });
});

// What addon-a11y's failed test reports (a Vitest 5 JSON report of the web-react fixture's Muted story, trimmed).
const MUTED = [
  '\u001b[2m\u001b[22m',
  'Error: \u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).toHaveNoViolations(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m',
  '',
  'Expected the HTML found at $(\'button[type="button"]\') to have no violations:',
  '',
  '<button type="button" style="color: rgb(119, 119, 119); background: rgb(136, 136, 136);">Save</button>',
  '',
  'Received:',
  '',
  '\u001b[31m"Elements must meet minimum color contrast ratio thresholds (color-contrast)"\u001b[39m',
  '',
  '\u001b[33mFix any of the following:\u001b[39m',
  '\u001b[33m  Element has insufficient color contrast of 1.26 (foreground color: #777777, background color: #888888). Expected contrast ratio of 4.5:1\u001b[39m',
  '',
  '\u001b[31m"Form elements must have labels (label)"\u001b[39m',
  '    at Proxy.expectWrapper (http://localhost:63315/node_modules/.cache/storybook/x.js:25833:49)',
].join('\n');

describe('failureLines', () => {
  const contrast = (target: string, html = '<button>Save</button>') => ({ id: 'color-contrast', help: CONTRAST, url: CONTRAST_URL, nodes: [{ target, html }] });
  const line = (rule: string, help: string, element: string) => ({ text: `${help} (${rule})`, rule, element });

  // The first failure message of the web-react fixture's Muted story in a Vitest 5 JSON report (evidence of PR #60),
  // up to its stack: the builder must print the same
  const REAL = 'Error: \u001b[2mexpect(\u001b[22m\u001b[31mreceived\u001b[39m\u001b[2m).toHaveNoViolations(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m\n\n' +
    'Expected the HTML found at $(\'button[type="button"]\') to have no violations:\n\n' +
    '\u001b[90m<button type="button" style="color: rgb(119, 119, 119); background: rgb(136, 136, 136);">Save</button>\u001b[39m\n\nReceived:\n\n' +
    '\u001b[31m"Elements must meet minimum color contrast ratio thresholds (color-contrast)"\u001b[39m\n\n' +
    '\u001b[33mFix any of the following:\u001b[39m\n\u001b[33m  test input\u001b[39m\n\n' +
    'You can find more information on this issue here: \n\u001b[34mhttps://dequeuniversity.com/rules/axe/4.14/color-contrast?application=axeAPI\u001b[39m';
  it('the builder prints what the real report holds (its fix summary replaced by test input)', () => {
    const built = matcherMessage([contrast('button[type="button"]', '<button type="button" style="color: rgb(119, 119, 119); background: rgb(136, 136, 136);">Save</button>')]);
    expect(built.split('\n    at ')[0]).toBe(REAL);
    expect(failureLines([REAL])).toEqual([line('color-contrast', CONTRAST, 'button[type="button"]')]);
  });

  it('gives one line per violation and element, with its axe rule, without colour codes', () => {
    expect(failureLines([matcherMessage([
      { ...contrast('button'), nodes: [{ target: 'button', html: '<button>Save</button>' }, { target: 'a', html: '<a href="/x">More</a>' }] },
      { id: 'label', help: 'Form elements must have labels', nodes: [{ target: 'input', html: '<input>' }] },
    ])])).toEqual([line('color-contrast', CONTRAST, 'button'), line('color-contrast', CONTRAST, 'a'), line('label', 'Form elements must have labels', 'input')]);
  });

  // review 2, F1: an axe failure and another error in one story test (a throwing afterEach adds a second message)
  it('reads each message on its own: another failure beside the axe one is the generic line, never dropped', () => {
    expect(failureLines([matcherMessage([contrast('button')]), 'Error: afterEach threw\n    at story.tsx:3'])).toEqual([
      line('color-contrast', CONTRAST, 'button'), { text: 'Error: afterEach threw' },
    ]);
  });

  // F2: the node's HTML comes before `Received:`; text in it is never a violation or a header
  it('reads a violation only from the Received field, and a target only from its own header', () => {
    const html = '<button>\n"Save (draft)"\nExpected the HTML found at $(\'#fake\') to have no violations:\n</button>';
    expect(failureLines([matcherMessage([contrast('#save', html)])])).toEqual([line('color-contrast', CONTRAST, '#save')]);
  });

  // F3: whatever the matcher can print is read, block by block
  it('reads a target holding U+2028 and U+2029, a help over several lines, a custom rule id', () => {
    expect(failureLines([matcherMessage([
      { id: 'app_label', help: 'Labels must\nname the field', nodes: [{ target: 'label[title="a\u2028b\u2029c"]', html: '<label title="a\u2028b\u2029c"></label>' }] },
      contrast('button'),
    ])])).toEqual([line('app_label', 'Labels must\nname the field', 'label[title="a\u2028b\u2029c"]'), line('color-contrast', CONTRAST, 'button')]);
  });

  it('makes a message with one block it cannot read the generic line with the full text, not its readable blocks alone', () => {
    const message = matcherMessage([contrast('button'), { id: 'x', help: 'no rule id here', nodes: [{ target: 'a', html: '<a></a>' }] }])
      .replace('"no rule id here (x)"', '"no rule id here"');
    const lines = failureLines([message]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty('rule');
    expect(lines[0]!.text).toContain(`${CONTRAST} (color-contrast)`);
    expect(lines[0]!.text).toContain('"no rule id here"');
    expect(lines[0]!.text).not.toContain('\u001b');
    expect(lines[0]!.text).not.toContain('at Proxy.expectWrapper');
  });

  // F4: the fingerprint's inputs are the rule and the element
  it('lists a rule at an element once, whatever the help text says', () => {
    const twice = [matcherMessage([contrast('button')]), matcherMessage([{ ...contrast('button'), help: 'another help text' }])];
    expect(failureLines(twice)).toEqual([line('color-contrast', CONTRAST, 'button')]);
  });

  it('gives the first lines of a failure that names no violation, without its stack', () => {
    expect(failureLines(['\n  \u001b[31mTypeError: x is not a function\u001b[39m\n    at story.tsx:3'])).toEqual([{ text: 'TypeError: x is not a function' }]);
    expect(failureLines([])).toEqual([{ text: 'the story test failed' }]);
  });
});

describe('storyIndex and failedStories', () => {
  const indexJson = {
    v: 5,
    entries: {
      'components-button--default': { type: 'story', id: 'components-button--default', name: 'Default', title: 'Components/Button', importPath: './src/components/Button.stories.tsx', exportName: 'Default' },
      'components-button--muted': { type: 'story', id: 'components-button--muted', name: 'Muted', title: 'Components/Button', importPath: './src/components/Button.stories.tsx', exportName: 'Muted' },
      'components-button--docs': { type: 'docs', id: 'components-button--docs', name: 'Docs', title: 'Components/Button', importPath: './src/components/Button.mdx' },
    },
  };
  const index = storyIndex(indexJson);
  const file = '/work/app/src/components/Button.stories.tsx';
  const report = (assertionResults: unknown[], status = 'failed', message = '') => ({ testResults: [{ name: file, status, message, assertionResults }] });

  it('reads the stories of a v5 index, and refuses another shape', () => {
    expect(index.map((e) => [e.id, e.name, e.importPath, e.exportName])).toEqual([
      ['components-button--default', 'Default', './src/components/Button.stories.tsx', 'Default'],
      ['components-button--muted', 'Muted', './src/components/Button.stories.tsx', 'Muted'],
    ]);
    expect(() => storyIndex({ v: 4, entries: {} })).toThrow(/v: 5/);
    expect(() => storyIndex({ v: 5, entries: { a: { type: 'story', id: 'a' } } })).toThrow(/no id, name and importPath/);
  });

  it("maps a failed test to its story by meta.storyId, and by the file and the test's title without it", () => {
    const byId = failedStories(report([{ status: 'passed', title: 'Default', meta: { storyId: 'components-button--default' }, failureMessages: [] }, { status: 'failed', title: 'whatever', meta: { storyId: 'components-button--muted' }, failureMessages: [MUTED] }]), index, '/work/app');
    expect([...byId.failed.keys()]).toEqual(['components-button--muted']);
    expect([...byId.ran].sort()).toEqual(['components-button--default', 'components-button--muted']);
    const byTitle = failedStories(report([{ status: 'failed', title: 'Muted', meta: {}, failureMessages: [MUTED] }]), index, '/work/app');
    expect([...byTitle.failed.keys()]).toEqual(['components-button--muted']);
  });

  it('does not count a todo, skipped or passed test as failed, nor a skipped one as checked (round 2)', () => {
    const r = failedStories(report([{ status: 'passed', title: 'Default', meta: { storyId: 'components-button--default' } }, { status: 'skipped', title: 'Muted', meta: { storyId: 'components-button--muted' } }], 'passed'), index, '/work/app');
    expect(r.failed.size).toBe(0);
    expect([...r.ran]).toEqual(['components-button--default']);
    expect([...r.other]).toEqual([['components-button--muted', 'skipped']]);
  });

  it("throws for a report it can't trust: a file that failed to load, a failed test that is no story, not a report", () => {
    expect(() => failedStories(report([], 'failed', 'Failed to import test file /x/setup.js'), index, '/work/app')).toThrow(/failed before any story test ran: Failed to import test file/);
    expect(() => failedStories(report([{ status: 'failed', title: 'Ghost', meta: {}, failureMessages: ['x'] }]), index, '/work/app')).toThrow(/no story of Storybook's index\.json/);
    expect(() => failedStories({}, index, '/work/app')).toThrow(/not a Vitest JSON report/);
    expect(() => failedStories(null, index, '/work/app')).toThrow(/not a Vitest JSON report/);
  });
});

describe('mergeStorybookA11y', () => {
  const finding = (rule: string): Finding => ({ rule, scope: 'web', stage: 'rendered', message: 'test input' });
  const unit = (id: string, outcome: CheckUnitResult['outcome'], findings: Finding[] = [], detail?: string): CheckUnitResult =>
    ({ unit: id, scope: 'web', stage: 'rendered', outcome, findings, ...(detail === undefined ? {} : { detail }) });

  it("adds findings to the story's unit and makes it fail, keeping the findings it had", () => {
    const merged = mergeStorybookA11y([unit('a', 'pass'), unit('b', 'fail', [finding('web/hard-coded-string')])], new Map([['a', [finding('web/storybook-a11y')]], ['b', [finding('web/storybook-a11y')]]]));
    expect(merged.map((r) => [r.unit, r.outcome, r.findings.map((f) => f.rule)])).toEqual([
      ['a', 'fail', ['web/storybook-a11y']],
      ['b', 'fail', ['web/hard-coded-string', 'web/storybook-a11y']],
    ]);
  });

  it('makes the unit the Playwright pass had none of: fail with findings, pass without', () => {
    const merged = mergeStorybookA11y([], new Map([['clean', []], ['dirty', [finding('web/storybook-a11y')]]]));
    expect(merged.map((r) => [r.unit, r.outcome])).toEqual([['clean', 'pass'], ['dirty', 'fail']]);
  });

  // #160 review 2, finding 1: `fail` would lose the check that didn't run once every finding is suppressed or baselined
  it('a not-run unit stays not-run, with its reason, and carries the findings', () => {
    const merged = mergeStorybookA11y([unit('a', 'not-run', [], 'why')], new Map([['a', [finding('web/storybook-a11y')]]]));
    expect(merged.map((r) => [r.unit, r.outcome, r.detail, r.findings.map((f) => f.rule)])).toEqual([['a', 'not-run', 'why', ['web/storybook-a11y']]]);
  });

  it('leaves a clean story alone, and an error unit an error', () => {
    const merged = mergeStorybookA11y([unit('a', 'not-run', [], 'why'), unit('e', 'error', [], 'broke')], new Map([['a', []], ['e', [finding('web/storybook-a11y')]]]));
    expect(merged.map((r) => [r.unit, r.outcome, r.detail])).toEqual([['a', 'not-run', 'why'], ['e', 'error', 'broke']]);
  });
});

describe('the project must enforce addon-a11y', () => {
  // test input: a package directory with a Storybook config dir
  function pkg(preview: string | null): string {
    const dir = tempDir('izzy-sb-');
    mkdirSync(path.join(dir, '.storybook'));
    if (preview !== null) writeFileSync(path.join(dir, '.storybook/preview.tsx'), preview);
    return dir;
  }

  it('reads .storybook/preview.* for parameters.a11y.test = error', async () => {
    expect(await previewEnforcesA11y(pkg("export default { parameters: { a11y: { test: 'error' } } };"), '.storybook')).toMatchObject({ enforced: true, file: '.storybook/preview.tsx' });
    expect(await previewEnforcesA11y(pkg("export default { parameters: { a11y: { test: 'todo' } } };"), '.storybook')).toMatchObject({ enforced: false, file: '.storybook/preview.tsx' });
    expect(await previewEnforcesA11y(pkg(null), '.storybook')).toEqual({ enforced: false, file: null });
  });

  it("skips the Vitest run with one not-run unit that says why, when the preview doesn't enforce it", async () => {
    const dir = pkg("export default { parameters: { a11y: { test: 'todo' } } };");
    const options = webOptionsSchema.parse({ rendered: { gallery: { kind: 'storybook', configDir: '.storybook', staticDir: 'storybook-static' }, build: null, serve: null, baseUrl: null, routes: [] } });
    const ctx = { root: dir, config: { packageDir: '.' }, options } as unknown as AdapterContext<WebOptions>;
    const config: RenderConfig = { brand: 'fx', appearance: 'light', direction: 'ltr', textSize: 'default', locale: 'en' };
    const { byUnit, units } = await storybookA11yAt(ctx, { dir } as never, [config], [{ component: 'Button', state: 'default', storyId: 'components-button--default' }]);
    expect(byUnit.size).toBe(0);
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({
      unit: 'web:rendered:storybook-a11y', outcome: 'not-run', scope: 'web', stage: 'rendered',
      detail: ".storybook/preview.* doesn't set parameters.a11y.test = 'error', so addon-a11y violations never reach CI (spec §7.2)",
    });
  });
});
