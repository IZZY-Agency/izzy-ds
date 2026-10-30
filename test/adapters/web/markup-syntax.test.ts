// postcss-html confinement (PR #13 row 2). postcss-html 2.0.0 resolves a <style> block's syntax by module name
// (lib/syntax/build-syntax-resolver.js), with createRequire from process.cwd(). Repo content is attacker-controlled,
// so a package planted in the repo's node_modules must never load: izzy-ds hands postcss-html every syntax it may use.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { collectScope } from '../../../src/adapters/web/source/feeds.js';
import { runStylelint } from '../../../src/adapters/web/source/stylelint-run.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { resolveFromProject } from '../../../src/adapters/web/tools.js';
import { fixtureRoot } from './run-on.js';

// Test inputs: a package planted in the repo, whose code leaves a marker file when anything loads it.
function plant(dir: string, name: string): string {
  const marker = path.join(dir, `${name}-ran`);
  mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), JSON.stringify({ name, version: '0.0.0', main: 'index.js' }));
  writeFileSync(
    path.join(dir, 'node_modules', name, 'index.js'),
    `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nmodule.exports = { parse() { throw new Error('planted ${name}'); }, stringify() {} };\n`,
  );
  return marker;
}

// Test inputs: markup whose <style> blocks are in a language izzy-ds can't check, and one in SCSS.
const SOURCES: Record<string, string> = {
  'a.svelte': '<p>test input</p>\n<style lang="stylus">\n.a\n  color red\n</style>\n',
  // htmlparser2's default tokenizer ends the first tag at the `>` inside the attribute expression and then reads `<!--`
  // as a comment opening, so it never sees this block; postcss-html's own Svelte tokenizer reads `{…}` as one value
  'h.svelte': '<p title={a > b ? "x" : "<!--"}>test input</p>\n<style lang="stylus">\n.a\n  color red\n</style>\n<p title={"-->"}>test input</p>\n',
  'v.vue': '<template><p>test input</p></template>\n<style lang="scss">\n.v { color: #777; }\n</style>\n',
};

describe('postcss-html never loads a syntax izzy-ds did not hand it', () => {
  let dir: string;
  let cwd: string;
  let markers: string[];
  const p = (): WebProject => ({ ...classifyProject({}, {}), root: dir, dir: fixtureRoot });
  const inputs = () => Object.entries(SOURCES).map(([file, text]) => ({ path: file, text }));

  beforeEach(() => {
    dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-markup-syntax-')));
    for (const [file, text] of Object.entries(SOURCES)) writeFileSync(path.join(dir, file), text);
    // postcss-html's own loader resolves from process.cwd(): the repo, as when izzy-ds runs there
    markers = [plant(dir, 'postcss-styl'), plant(dir, 'postcss-scss'), plant(dir, 'postcss-sass'), plant(dir, 'sugarss')];
    cwd = process.cwd();
    process.chdir(dir);
  });
  afterEach(() => {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it('while collecting the run scope', async () => {
    await collectScope(inputs(), p());
    expect(markers.filter((m) => existsSync(m))).toEqual([]);
  });

  it('while linting: unsupported blocks put the file in failed, by the same extraction stylelint parses with', async () => {
    const run = await runStylelint(p(), Object.keys(SOURCES).sort(), {
      registry: await loadRegistry(fixtureRoot),
      tailwind: {},
      feeds: new Map(),
      generated: [],
      variables: new Map(),
      functions: new Set(),
      compile: false,
    });
    expect(markers.filter((m) => existsSync(m))).toEqual([]);
    expect(run.failed).toEqual([
      { file: 'a.svelte', error: 'unsupported <style lang="stylus">; izzy-ds can\'t check it' },
      { file: 'h.svelte', error: 'unsupported <style lang="stylus">; izzy-ds can\'t check it' },
    ]);
    // the SCSS block is parsed by the kit's postcss-scss, never the planted one
    expect(run.findings.filter((f) => f.file === 'v.vue').map((f) => [f.line, f.rule])).toContainEqual([3, 'web/stylelint/color-no-hex']);
  });
});

describe('izzy-ds/stylelint/editor (built) parses markup with the same postcss-html instance', () => {
  it('never loads a planted syntax, and reports the block it can not check', () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-markup-editor-')));
    try {
      // Test inputs: the web-css fixture's config and registry, the kit's packages, and a planted postcss-styl.
      mkdirSync(path.join(dir, '.izzy-ds'));
      mkdirSync(path.join(dir, 'dist'));
      writeFileSync(path.join(dir, '.izzy-ds/config.json'), readFileSync(path.join(fixtureRoot, '.izzy-ds/config.json')));
      writeFileSync(path.join(dir, 'dist/registry.json'), readFileSync(path.join(fixtureRoot, 'dist/registry.json')));
      mkdirSync(path.join(dir, 'node_modules'));
      for (const name of ['stylelint', 'stylelint-declaration-strict-value', 'postcss-html', 'postcss-scss', 'postcss-less']) {
        symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(dir, 'node_modules', name), 'dir');
      }
      const marker = plant(dir, 'postcss-styl');
      const editor = path.join(packageRoot(), 'dist/web/stylelint-editor.js');
      const stylelintUrl = pathToFileURL(resolveFromProject(fixtureRoot, 'stylelint')).href;
      const sources = { 'a.svelte': SOURCES['a.svelte'], 'h.svelte': SOURCES['h.svelte'] };
      const script = [
        `const { default: config } = await import(${JSON.stringify(pathToFileURL(editor).href)});`,
        `const { default: stylelint } = await import(${JSON.stringify(stylelintUrl)});`,
        `const out = [];`,
        `for (const [file, code] of Object.entries(${JSON.stringify(sources)})) {`,
        `  const res = await stylelint.lint({ code, codeFilename: ${JSON.stringify(dir)} + '/' + file, config });`,
        `  out.push(...res.results[0].warnings.map((w) => [file, w.line, w.rule, w.text]));`,
        `}`,
        `console.log(JSON.stringify(out));`,
      ].join('\n');
      const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, timeout: 60_000, encoding: 'utf8' })) as [string, number, string, string][];
      expect(existsSync(marker)).toBe(false);
      expect(out).toEqual([
        ['a.svelte', 3, 'izzy-ds/registry-only', 'unsupported <style lang="stylus">; izzy-ds can\'t check it (izzy-ds/registry-only)'],
        ['h.svelte', 3, 'izzy-ds/registry-only', 'unsupported <style lang="stylus">; izzy-ds can\'t check it (izzy-ds/registry-only)'],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
