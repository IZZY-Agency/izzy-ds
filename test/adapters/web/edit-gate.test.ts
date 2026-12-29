// `izzy-ds check --tier edit` with the registered web adapter: an edited translation catalog is checked wherever it is, and
// with no npm tool (issue #285); a deleted file is named and fails nothing (issue #295). The token documents are the
// test/fixtures/tokens/basic test inputs (prefix fx); the web files and the strings below are test inputs too.
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { runBuild } from '../../../src/build/run-build.js';
import { formatHuman } from '../../../src/check/format.js';
import { runCheck } from '../../../src/check/run.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { formsAreOne } from '../../support/unicode.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';

const CSS = '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n';
const TSX = 'export const A = () => <p>a</p>;\n';
const [EN, FR, PSEUDO] = ['locales/en.json', 'locales/fr.json', 'locales/en-XA.json'];
let root: string;
const at = (rel: string) => path.join(root, rel);
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(at(rel)), { recursive: true });
  writeFileSync(at(rel), text);
};
const configure = (web: Record<string, unknown>) => {
  const config = JSON.parse(readFileSync(at('.izzy-ds/config.json'), 'utf8')) as { locales: string[]; platforms: { web: Record<string, unknown> } };
  config.locales = ['en', 'fr'];
  Object.assign(config.platforms.web, web);
  writeFileSync(at('.izzy-ds/config.json'), JSON.stringify(config, null, 2));
};
const packageJson = (devDependencies: Record<string, string> = {}) => write('package.json', JSON.stringify({ name: 'izzy-ds-test-edit-gate', private: true, type: 'module', devDependencies }));
const withTools = () => symlinkSync(path.join(packageRoot(), 'node_modules'), at('node_modules'), 'dir');
const edit = async (files: string[], rejected?: string[]) => {
  const report = await runCheck({ root, tier: 'edit', scope: { all: false, files, components: [] }, platforms: ['web'], ...(rejected ? { rejected } : {}) }, { readOnly: true, env: {} });
  return { report, results: report.results.map((u): [string, string] => [u.unit, u.outcome]), code: report.evaluation.exitCode };
};
const rules = (r: Awaited<ReturnType<typeof edit>>) => r.report.results.flatMap((u) => u.findings).map((f) => [f.rule, f.file]);
const copy = (file: string, outcome = 'fail'): [string, string] => [`web:source:copy:${file}`, outcome];
const pseudo = (outcome = 'pass'): [string, string] => [`web:source:pseudo-locale:${PSEUDO}`, outcome];
const DELETED: [string, string] = ['web:source:deleted', 'pass'];
const NOT_CHECKED: [string, string] = ['web:source:not-checked', 'error'];
const LEFT_OUT: [string, string] = ['web:source:left-out', 'pass'];
const compats = (r: Awaited<ReturnType<typeof edit>>) => r.results.filter(([u]) => u.startsWith('web:compat'));

beforeEach(async () => {
  root = await copyFixture('basic');
  packageJson();
  configure({ source: ['src/**/*.{css,scss,tsx,ts}'], generated: ['tokens-dist/**'], components: [], options: { i18n: { catalogs: [{ path: 'locales/{locale}.json' }] } } });
  write('src/a.css', CSS);
  write('src/A.tsx', TSX);
  write(EN, '{ "saved": "Saved!" }\n');
  write(FR, '{ "saved": "Enregistré !" }\n');
  await runBuild(root, await loadConfig(root));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('a changed file the source stage leaves out, on web (issue #328)', () => {
  const rows: [string, string, string][] = [
    ['a note', 'src/README.md', 'it is no stylesheet, template or script'],
    ['a picture', 'src/logo.png', 'it is no stylesheet, template or script'],
    ['a script under node_modules', 'src/node_modules/p/a.js', 'it lies in a node_modules folder, which the check never enters'],
    ['a generated stylesheet', 'src/gen/a.css', 'platforms.web.generated leaves it out'],
    ["the kit's own stylesheet", 'tokens-dist/css/tokens.css', 'izzy-ds generates the file at this path, and the freshness check compares it'],
  ];
  it.each(rows)('%s alone: it is named with the reason, no tool is asked for, exit 0; beside a catalog both are said', async (_kind, file, why) => {
    configure({ source: ['src/**/*', 'tokens-dist/**/*'], generated: ['src/gen/**'] });
    if (!file.startsWith('tokens-dist/')) write(file, 'test input\n');
    const alone = await edit([file]);
    expect(alone.results).toEqual([LEFT_OUT]);
    expect(alone.report.results[0]!.advice).toBe(`the source stage leaves these changed paths out, so it checked none of them by itself: "${file}" (${why})`);
    expect(alone.code).toBe(0);
    expect((await edit([file, FR])).results).toEqual([LEFT_OUT, copy(FR)]);
  });

  it('a catalog and a kind izzy-ds reports as unsupported are not left out', async () => {
    configure({ source: ['src/**/*', 'locales/*'] });
    write('src/a.sass', 'a\n'); // test input
    expect((await edit([FR])).results).toEqual([copy(FR)]);
    expect((await edit(['src/a.sass'])).results).not.toContainEqual(LEFT_OUT);
  });

  // review 1 of #357, finding 6: Tailwind is there and no stylesheet imports it, so the file is held back and no compile is the reason
  it('a generated stylesheet alone that the absent tools hold back is named as not checked', async () => {
    configure({ source: ['src/**/*.css'], generated: ['src/gen/**'] });
    packageJson({ tailwindcss: '4.0.0' });
    write('src/gen/theme.css', CSS);
    const r = await edit(['src/gen/theme.css']);
    expect([r.results, r.code]).toEqual([[...compats(r), NOT_CHECKED], 2]);
    expect(r.report.results.at(-1)!.detail).toContain(': "src/gen/theme.css"; fix');
  });

  // finding 4
  it('a folder named like a file keeps its answer, which names it', async () => {
    configure({ source: ['src/**/*'], options: {} });
    write('src/README.md/a.txt', 'test input\n');
    const r = await edit(['src/README.md']);
    expect([r.results, r.report.results[0]!.detail, r.code]).toEqual([[['web:source:none', 'not-run']], 'adapter returned no results for these changed paths: "src/README.md"', 1]);
  });
});

// The globs `izzy-ds init` writes for web (src/lifecycle/defaults.ts), over a clean file of each kind they match
describe('a clean file under the installed globs at edit, on web (issue #328)', () => {
  const clean: [string, string][] = [ // test inputs
    ['src/c.css', CSS], ['src/c.scss', CSS.replace('/* Test input */', '// Test input')], ['src/c.less', CSS], ['src/C.tsx', TSX], ['src/C.jsx', TSX],
    ['src/c.html', '<p style="color: var(--fx-color-text-default)">a</p>\n'], ['src/C.vue', '<template><p>a</p></template>\n'], ['src/C.svelte', '<p>a</p>\n'], ['src/C.astro', '<p>a</p>\n'],
  ];
  const installed = { source: ['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}'] };
  it.each(clean)('%s: the tools there it has passing units and nothing fails; absent it is refused', async (file, text) => {
    configure(installed);
    write(file, text);
    const absent = await edit([file]);
    expect([absent.results, absent.code]).toEqual([compats(absent), 2]);
    packageJson({ sass: '1.0.0', less: '4.0.0' });
    withTools();
    const r = await edit([file]);
    expect(r.results.filter(([, o]) => o === 'fail' || o === 'error' || o === 'not-run')).toEqual([]);
    expect(r.results.filter(([u, o]) => u.endsWith(`:${file}`) && o === 'pass').length).toBeGreaterThan(0);
    expect(r.code).toBe(0);
  }, 120_000);
});

// no npm tool is installed in these but where a test says so
describe('an edited translation catalog at edit (issue #285)', () => {
  it('outside platforms.web.source it is checked, and no tool is asked for', async () => {
    const r = await edit([FR]);
    expect(r.results).toEqual([copy(FR)]);
    expect(rules(r)).toEqual([['web/copy-exclamation', FR]]);
    expect(r.code).toBe(1);
  });

  it('under platforms.web.source it is the same', async () => {
    configure({ source: ['src/**/*', 'locales/*'] });
    expect((await edit([FR])).results).toEqual([copy(FR)]);
  });

  it('in a project with Sass and Tailwind it starts neither', async () => {
    packageJson({ sass: '1.0.0', tailwindcss: '4.0.0' });
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    write('src/tw.css', "@import 'tailwindcss';\n");
    expect((await edit([FR])).results).toEqual([copy(FR)]);
  });

  it('a clean one passes', async () => {
    write(FR, '{ "saved": "Enregistré" }\n');
    expect(await edit([FR])).toMatchObject({ results: [copy(FR, 'pass')], code: 0 });
  });

  it('the source catalog and the pseudo-locale file bring the pseudo-locale unit, whose line names the command', async () => {
    expect((await edit([PSEUDO])).results).toEqual([pseudo()]);
    expect((await edit([EN])).results).toEqual([copy(EN), pseudo()]);
    write(EN, '{ "saved": "Stored" }\n');
    const r = await edit([EN]);
    expect(r.results).toEqual([copy(EN, 'pass'), pseudo('fail')]);
    expect(formatHuman(r.report)).toMatch(/^FAIL .*locales\/en-XA\.json is not the pseudo-locale of locales\/en\.json; run .*izzy-ds(@\S+)? build/m);
  });

  it('beside a file that needs the tools: the refusals, that file as not checked, and the catalog all the same', async () => {
    const r = await edit(['src/a.css', FR]);
    expect(compats(r).length).toBeGreaterThan(0);
    expect(r.results.filter(([u]) => !u.startsWith('web:compat'))).toEqual([['web:source:not-checked', 'error'], copy(FR)]);
    expect(r.report.results.find((u) => u.unit === 'web:source:not-checked')?.detail).toContain(': "src/a.css"; fix');
    expect(r.code).toBe(2);
    expect((await edit(['src/a.css'])).results).toEqual(compats(r)); // alone: the refusals, as before
  });

  it('a name the config gives and no repo path can hold is said, when it changed', async () => {
    configure({ options: { i18n: { catalogs: [{ path: 'locales/a\u0001{locale}.json' }] } } });
    expect((await edit([], ['locales/a\u0001fr.json'])).results).toEqual([['web:source:copy', 'error']]);
    expect((await edit([], ['locales/b\u0001fr.json'])).results).toEqual([]);
  });

  it.runIf(formsAreOne())('named in the other Unicode form it is found, as is a file that needs the tools', async () => {
    configure({ options: { i18n: { catalogs: [{ path: 'textes/\u00e9/{locale}.json' }] } } });
    write('textes/\u00e9/fr.json', '{ "saved": "Enregistr\u00e9 !" }\n');
    write('src/\u00e9.css', CSS);
    const r = await edit(['textes/e\u0301/fr.json', 'src/e\u0301.css']);
    expect(r.results.filter(([u]) => !u.startsWith('web:compat'))).toEqual([['web:source:not-checked', 'error'], copy('textes/\u00e9/fr.json')]);
  });

  it.skipIf(process.platform === 'win32')('a linked one is checked too', async () => {
    renameSync(at(FR), at('locales/shared.json'));
    symlinkSync('shared.json', at(FR));
    expect((await edit([FR])).results).toEqual([copy(FR)]);
  });

  // a catalog starts the stage, and that asks no tool for a path that would not have started it (review 1 of #327, finding 4)
  it('beside a stylesheet outside platforms.web.source, there or not, no tool is asked for', async () => {
    packageJson({ sass: '1.0.0', tailwindcss: '4.0.0' });
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    write('src/tw.css', "@import 'tailwindcss';\n");
    write(FR, '{ "saved": "Enregistré" }\n');
    write('docs/x.css', CSS);
    expect((await edit(['docs/typo.css', 'docs/x.css'])).results).toEqual([]);
    expect(await edit([FR, 'docs/typo.css', 'docs/x.css'])).toMatchObject({ results: [copy(FR, 'pass')], code: 0 });
  });

  // review 2 of #327, finding 3
  it('the same for a catalog that platforms.web.source matches', async () => {
    const catalog = 'src/locales/fr.json';
    configure({ source: ['src/**/*'], options: { i18n: { catalogs: [{ path: 'src/locales/{locale}.json' }] } } });
    packageJson({ sass: '1.0.0' });
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    write(catalog, '{ "saved": "Enregistré" }\n');
    expect(await edit([catalog, 'docs/typo.css'])).toMatchObject({ results: [copy(catalog, 'pass')], code: 0 });
    // a source file that is edited too still brings the tools for both
    const beside = await edit([catalog, 'docs/typo.css', 'src/a.css']);
    expect(beside.code).toBe(2);
    expect(beside.report.results.find((u) => u.unit === NOT_CHECKED[0])!.detail).toMatch(/: "src\/a\.css"; .* may read .*: "docs\/typo\.css"; fix/);
  });

  // review 2 of #327, finding 2: only the pseudo-locale is no checked language tag, so only it can bring a `..`
  it.each([['check', '.'], ['check', 'app'], ['build', '.'], ['build', 'app']])('a pseudo-locale that climbs out of its folder is refused by the %s (packageDir %s)', async (by, dir) => {
    const inside = (rel: string) => (dir === '.' ? rel : `${dir}/${rel}`);
    const file = at('.izzy-ds/config.json');
    configure({ options: { i18n: { catalogs: [{ path: 'locales/{locale}/strings.json' }], pseudoLocale: '../other' } } });
    writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as object), packageDir: dir }));
    const [source, other] = [inside('locales/en/strings.json'), inside('other/strings.json')];
    if (dir !== '.') write(`${dir}/package.json`, '{ "private": true }');
    write(source, '{ "saved": "Saved" }\n');
    write(other, '{ "test": "input, not a catalog" }\n');
    if (by === 'check') expect((await edit([source])).results.filter(([u]) => u.startsWith('web:'))).toEqual([copy(source, 'pass'), ['web:source:pseudo-locale', 'error']]);
    else expect(await loadConfig(root).then((config) => runBuild(root, config)).then(() => 'built', String)).toContain('locales/../other/strings.json');
    expect(readFileSync(at(other), 'utf8')).toBe('{ "test": "input, not a catalog" }\n');
  });

  it('any other JSON file, and an edit of nothing the platform reads, still starts nothing', async () => {
    write('locales/de.json', '{ "saved": "Gespeichert!" }\n'); // no locale of the project
    expect((await edit(['locales/de.json', 'package.json'])).results).toEqual([]);
  });
});

describe('a deleted file at edit, on web (issue #295)', () => {
  it.each(['src/a.css', 'src/A.tsx', FR])('%s alone is named and fails nothing, and no tool is asked for', async (file) => {
    rmSync(at(file));
    const r = await edit([file]);
    expect(r.results).toEqual([DELETED]);
    expect(r.report.results[0]!.advice).toContain(`: "${file}"`);
    expect(r.code).toBe(0);
  });

  it('beside a catalog both are said', async () => {
    rmSync(at('src/a.css'));
    expect((await edit(['src/a.css', FR])).results).toEqual([DELETED, copy(FR)]);
  });

  // the config lists them, so their absence is a finding
  it('the pseudo-locale file or the source catalog, deleted, is named and still fails', async () => {
    rmSync(at(PSEUDO));
    expect(await edit([PSEUDO])).toMatchObject({ results: [DELETED, pseudo('fail')], code: 1 });
    rmSync(at(EN));
    expect(await edit([EN])).toMatchObject({ results: [DELETED, ['web:source:pseudo-locale', 'error']], code: 2 });
  });

  // the config may spell a path with `./` or `//`, and an edit never does (review 1 of #327, finding 3)
  it.each(['locales/{locale}.json', 'locales/./{locale}.json', './locales//{locale}.json'])('the same where the config says %s', async (spelled) => {
    configure({ options: { i18n: { catalogs: [{ path: spelled }] } } });
    expect(await edit([PSEUDO])).toMatchObject({ results: [pseudo()], code: 0 });
    expect(await edit([EN])).toMatchObject({ results: [copy(EN), pseudo()] });
    rmSync(at(PSEUDO));
    expect(await edit([PSEUDO])).toMatchObject({ results: [DELETED, pseudo('fail')], code: 1 });
    await runBuild(root, await loadConfig(root));
    expect(await edit([PSEUDO])).toMatchObject({ results: [pseudo()], code: 0 });
    rmSync(at(EN));
    expect(await edit([EN])).toMatchObject({ results: [DELETED, ['web:source:pseudo-locale', 'error']], code: 2 });
  });

  // a deleted stylesheet or script can be what another file imports, which only the compile of that file tells
  describe('that a compile may have read', () => {
    it.each([
      ['a Sass partial', 'src/_part.scss', { 'src/main.scss': "@use './part';\n.b {\n  color: part.$c;\n}\n" }],
      ['a stylesheet a Tailwind entry imports', 'src/a.css', { 'src/tw.css': "@import 'tailwindcss';\n@import './a.css';\n" }],
      ['a plugin a Tailwind entry loads', 'src/plugin.ts', { 'src/tw.css': "@import 'tailwindcss';\n@plugin './plugin.ts';\n" }],
    ])('%s: the tools are asked for, and what lost it is judged', async (_what, file, more) => {
      packageJson({ sass: '1.0.0', tailwindcss: '4.0.0' });
      for (const [rel, text] of Object.entries(more)) write(rel, text);
      rmSync(at(file), { force: true });
      const absent = await edit([file]);
      expect(compats(absent).length).toBeGreaterThan(0);
      expect(absent.results).toEqual([DELETED, ...compats(absent), NOT_CHECKED]);
      expect(absent.report.results.at(-1)!.detail).toContain(`a stylesheet that is compiled may read these paths, so they need the tools: "${file}"`);
      withTools();
      const r = await edit([file]);
      expect(r.results[0]).toEqual(DELETED);
      expect(r.results.slice(1).map(([, outcome]) => outcome)).toContain('error');
    }, 120_000);

    // a compile reads more than the stylesheets the stage judges: Sass its own list of kinds, Less a file of any name (review 1
    // of #327, finding 1)
    it.each([
      ['an indented Sass partial', 'src/_part.sass', 'src/main.scss', "@use './part';\n.b {\n  color: part.$c;\n}\n"],
      ['a file of any name Less imports', 'src/part.txt', 'src/main.less', "@import (less) './part.txt';\n.b {\n  color: @c;\n}\n"],
    ])('%s: the entry that lost it is an error, beside the advice', async (_what, file, entry, text) => {
      configure({ source: ['src/**/*'] });
      packageJson({ sass: '1.0.0', less: '4.0.0' });
      write(entry, text);
      withTools();
      const r = await edit([file]);
      expect(r.results).toEqual([DELETED, [`web:source:stylelint:${entry}`, 'error']]);
      expect(r.report.results[0]!.advice).toContain(`: "${file}"`);
      expect(r.code).toBe(2);
    }, 120_000);

    // review 2 of #327, finding 4
    it('a file of an unknown kind is not where Tailwind has no entry; where a compile may read it, the report says so', async () => {
      configure({ source: ['src/**/*'] });
      write('src/README.md', 'test input\n');
      packageJson({ tailwindcss: '4.0.0' });
      expect(await edit(['src/README.md'])).toMatchObject({ results: [LEFT_OUT], code: 0 }); // issue #328
      write('src/tw.css', "@import 'tailwindcss';\n");
      const held = await edit(['src/README.md']);
      expect(held.results).toEqual([...compats(held), NOT_CHECKED]);
      expect(held.report.results.at(-1)!.detail).toMatch(/were not checked, as .*: "src\/README\.md"; a stylesheet that is compiled may read these paths, so they need the tools: "src\/README\.md"/);
      write('src/tw2.css', "@import 'tailwindcss';\n"); // two, and none named: the check compiles neither
      expect((await edit(['src/README.md'])).results).toEqual([LEFT_OUT]);
      configure({ options: { tailwindEntry: 'src/tw.css' } });
      expect((await edit(['src/README.md'])).results).toContainEqual(NOT_CHECKED);
    });

    it('a template beside them is not', async () => {
      packageJson({ sass: '1.0.0', tailwindcss: '4.0.0' });
      write('src/main.scss', '.b {\n  color: red;\n}\n');
      write('src/tw.css', "@import 'tailwindcss';\n");
      rmSync(at('src/A.tsx'));
      expect((await edit(['src/A.tsx'])).results).toEqual([DELETED]);
    });
  });
});

// Adapter.filesForTools and AdapterContext.noTools, asked of the adapter itself
describe('which files of a scope need a tool on web', () => {
  const ctxOf = async (files: string[], noTools?: true): Promise<AdapterContext<WebOptions>> => {
    const config = await loadConfig(root);
    return {
      root, config, options: webOptionsSchema.parse(config.platforms.web!.options), registry: await loadRegistry(root), specs: [], tier: 'edit',
      scope: { all: false, files, components: [] }, readOnly: true, ...(noTools ? { noTools } : {}),
    };
  };
  const needs = async (...files: string[]) => webAdapter.filesForTools!(await ctxOf(files));

  it('those the walk takes; a catalog, a file no glob matches and a file of no kind it knows need none', async () => {
    configure({ source: ['src/**/*', 'locales/*'] });
    write('src/readme.txt', 'test input\n');
    write('docs/x.css', CSS);
    expect(await needs('src/a.css', 'src/A.tsx', 'src/readme.txt', 'docs/x.css', 'src/gone.css', FR, EN)).toEqual(['src/a.css', 'src/A.tsx']);
  });

  it('with a compile in the project, also a stylesheet the walk does not take and a file `prepend` names', async () => {
    configure({ generated: ['tokens-dist/**', 'src/gen/**'], options: { preprocessor: { prepend: ['styles/vars.scss'] } } });
    write('src/gen/_g.scss', '$c: red;\n');
    write('styles/vars.scss', '$d: red;\n');
    expect(await needs('src/gen/_g.scss', 'styles/vars.scss')).toEqual([]);
    write('src/main.scss', "@use './gen/g';\n.b {\n  color: g.$c;\n}\n");
    expect(await needs('src/gen/_g.scss', 'styles/vars.scss', FR)).toEqual(['src/gen/_g.scss', 'styles/vars.scss']);
  });

  it('a Sass block of a template is a compile too, and a file `prepend` names counts whatever its kind', async () => {
    configure({ source: ['src/**/*'], generated: ['tokens-dist/**', 'src/gen/**'], options: { preprocessor: { prepend: ['styles/vars.sass'] } } });
    write('src/gen/_g.scss', '$c: red;\n');
    write('src/B.vue', '<template><p>b</p></template>\n<style lang="scss">\n.b {\n  color: red;\n}\n</style>\n');
    expect(await needs('src/gen/_g.scss', 'styles/vars.sass')).toEqual(['src/gen/_g.scss', 'styles/vars.sass']);
  });

  it('a script that is gone counts only under a source glob and with a Tailwind entry to load it', async () => {
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    expect(await needs('src/gone.ts')).toEqual([]);
    packageJson({ tailwindcss: '4.0.0' });
    write('src/tw.css', "@import 'tailwindcss';\n");
    expect(await needs('src/gone.ts', 'vite.config.ts')).toEqual(['src/gone.ts']);
  });

  it('what a compile reads by any name: Less and a Tailwind entry do, Sass its own kinds only; a catalog never is', async () => {
    configure({ source: ['src/**/*'], options: { i18n: { catalogs: [{ path: 'src/i18n/{locale}.json' }] } } });
    const asked = ['src/gone.txt', 'src/gone.sass', 'src/gone.tsx', 'src/gone.vue', 'src/i18n/fr.json', 'docs/gone.txt'];
    expect(await needs(...asked)).toEqual([]);
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    write('src/C.vue', '<template><p>c</p></template>\n<style>\n.c {\n  color: red;\n}\n</style>\n');
    expect(await needs(...asked)).toEqual(['src/gone.sass']);
    write('src/B.vue', '<template><p>b</p></template>\n<style lang="less">\n.b {\n  color: red;\n}\n</style>\n');
    expect(await needs(...asked)).toEqual(['src/gone.txt', 'src/gone.sass']);
    rmSync(at('src/B.vue'));
    rmSync(at('src/main.scss'));
    write('src/main.less', '.b {\n  color: red;\n}\n');
    expect(await needs(...asked)).toEqual(['src/gone.txt', 'src/gone.sass']);
    rmSync(at('src/main.less'));
    packageJson({ tailwindcss: '4.0.0' });
    write('src/tw.css', "@import 'tailwindcss';\n");
    expect(await needs(...asked)).toEqual(['src/gone.txt', 'src/gone.sass']);
  });

  it('a file no source glob matches counts once a changed path of the source set stands beside it, and not beside a catalog', async () => {
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    const outside = ['docs/x.css', 'docs/_p.sass'];
    expect(await needs(...outside, FR)).toEqual([]);
    expect(await needs(...outside, 'src/gone.tsx')).toEqual(outside);
    expect(await webAdapter.filesForTools!({ ...(await ctxOf([...outside, FR])), rejected: ['src/a\\b.css'] })).toEqual(outside);
  });

  // the stage says it has no entry, and the one that is gone may be why; but nothing is compiled that could read it
  it('where Tailwind has no entry a stylesheet that is gone needs the tools, and no compile is given as the reason', async () => {
    packageJson({ tailwindcss: '4.0.0' });
    expect(await needs('src/gone.css')).toEqual(['src/gone.css']);
    expect(await webAdapter.filesForCompile!(await ctxOf(['src/gone.css']))).toEqual([]);
  });

  it('a catalog the source globs take counts as a source path only where it is a kind of file the stage knows', async () => {
    configure({ source: ['src/**/*'], options: { i18n: { catalogs: [{ path: 'src/i18n/{locale}.json' }, { path: 'src/i18n/{locale}.js' }] } } });
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    expect(await needs('src/i18n/fr.json', 'docs/x.css')).toEqual([]);
    expect(await needs('src/i18n/fr.js', 'docs/x.css')).toEqual(['docs/x.css']); // it is not there, and is a script all the same
    write('src/i18n/fr.js', '["test input"]\n');
    expect(await needs('src/i18n/fr.js', 'docs/x.css')).toEqual(['src/i18n/fr.js', 'docs/x.css']);
    if (process.platform === 'win32') return;
    write('shared/fr.json', '{}\n');
    symlinkSync('../../shared/fr.json', at('src/i18n/fr.json'));
    expect(await needs('src/i18n/fr.json', 'docs/x.css')).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('the same beside a link the stage names: one a glob matches, and one to a folder', async () => {
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    write('docs/x.css', CSS);
    symlinkSync('a.css', at('src/linked.css'));
    symlinkSync('../docs', at('src/dir'));
    for (const link of ['src/linked.css', 'src/dir']) expect(await needs(link, 'docs/x.css'), link).toEqual(['docs/x.css']);
  });

  it.skipIf(process.platform === 'win32')('a link is no file for a tool, whatever is compiled', async () => {
    write('src/main.scss', '.b {\n  color: red;\n}\n');
    symlinkSync('a.css', at('src/linked.css'));
    expect(await needs('src/linked.css')).toEqual([]);
  });

  it('the stage told to start no tool gives a source file an error, and a catalog its unit', async () => {
    const units = await webAdapter.run(await ctxOf(['src/a.css', FR], true), 'source');
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([copy(FR), ['web:source:src/a.css', 'error']]);
    expect(units[1]!.detail).toContain('run the check again');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('told so, it still names a link and a folder it could not list', async () => {
    write('src/locked/b.css', CSS);
    symlinkSync('a.css', at('src/linked.css'));
    chmodSync(at('src/locked'), 0o311);
    try {
      expect((await edit(['src/locked/b.css', 'src/linked.css'])).results).toEqual([['web:source:link:src/linked.css', 'error'], ['web:source:unread:src/locked', 'error']]);
    } finally {
      chmodSync(at('src/locked'), 0o755);
    }
  });
});
