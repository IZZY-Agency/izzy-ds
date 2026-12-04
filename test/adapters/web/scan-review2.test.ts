// Review round 2 of the web adoption scan (PR #44): one test per finding the coordinator assigned (T02, T03, T15-T20),
// each from the finding's own input. Every file written here is a test input, not a real project.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectWebScan, webScan } from '../../../src/adapters/web/scan.js';
import { tempDir } from '../../helpers/temp.js';

function project(files: Record<string, string>): string {
  const dir = realpathSync(tempDir('izzy-web-scan-r2-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ASTRO = '{"dependencies":{"astro":"7.4.2"}}';
const routing = (markdown: string) => /^- Astro `i18n` routing: (.*)$/m.exec(markdown)?.[1];

describe('T02: no project-sized spread into a call', () => {
  it('a <style> block of 200,000 comments is read', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.html': `<style>${'/**/'.repeat(200_000)}.a{margin-left:1px}</style>\n` });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map([['a.html', 1]]));
  });
});

describe('T03: nested var() fallbacks in one pass', () => {
  const nested = (n: number) => `${'var(--theme, '.repeat(n)}4px${')'.repeat(n)}`;
  // imported in each test: the module is new in round 2, so the other tests' RED runs without it
  const load = async () => (await import('../../../src/adapters/web/scan/fallbacks.js')).literalFallbacks;
  it('finds the terminal fallback once, at its offset', async () => {
    const literalFallbacks = await load();
    const found: { value: string; offset: number }[] = [];
    literalFallbacks(nested(3), (_type, value, offset) => found.push({ value, offset }));
    expect(found).toEqual([{ value: '4px', offset: 3 * 'var(--theme, '.length }]);
  });
  it('steps grow linearly with the nesting depth', async () => {
    const literalFallbacks = await load();
    const steps = (n: number) => {
      const counter = { n: 0 };
      literalFallbacks(nested(n), () => undefined, counter);
      return counter.n;
    };
    const a = steps(500);
    expect(a).toBeGreaterThan(0);
    expect(steps(2000) / a).toBeLessThan(4.5);
  });
});

describe('T15: a named value is one value of its type', () => {
  it('--card-insets: 4px 8px is no named dimension; --border: 1px solid red is no shadow', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': ':root { --card-insets: 4px 8px; --border: 1px solid red; --one: 4px; --shadow: 0 1px 2px #000, inset 0 0 0 1px red }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.values.map((v) => [v.name, v.type, v.value])).toEqual([
      ['--one', 'dimension', '4px'],
      ['--shadow', 'shadow', '0 1px 2px #000, inset 0 0 0 1px red'],
    ]);
    expect(facts.tokenFiles.get('a.css')?.unvalued).toBe(2);
  });
});

describe('T16: font-family stacks by their grammar', () => {
  it('a family named like a colour is a font, and a single unquoted family is imported', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { font-family: Red, sans-serif }\n.b { font-family: Inter }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.values).toEqual([
      { type: 'fontFamily', value: 'Red, sans-serif', file: 'a.css', line: 1 },
      { type: 'fontFamily', value: 'Inter', file: 'a.css', line: 2 },
    ]);
    expect(facts.rawByFile.get('a.css')).toEqual(new Map([['typography', 2]]));
  });
});

describe('T17: the legacy `_` and `*` property hacks, as PostCSS hands them to stylelint', () => {
  it('_margin-left and *padding-right are layout-mapping findings, not physical declarations by name', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { _margin-left: 4px; *padding-right: 2px; _transition: width 1s }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.layoutByProperty).toEqual(new Map([['margin-left', 1], ['padding-right', 1], ['width', 1]]));
    expect(facts.physicalByFile).toEqual(new Map());
  });
});

describe('T18: generated folders are pruned by segment at every depth, dot-folders under them included', () => {
  it('a suppression file under a nested dist is not reported', async () => {
    const dir = project({ 'package.json': ASTRO, 'packages/app/dist/.impeccable/config.json': '{}', 'packages/app/.astro/x.css': '.a{margin-left:1px}' });
    const facts = await collectWebScan(dir);
    expect(facts.suppressionFiles).toEqual([]);
    expect(facts.physicalByFile).toEqual(new Map());
  });
});

describe('T19: a mutable or changed binding is undetermined', () => {
  it('a let binding reassigned before export', async () => {
    const dir = project({
      'package.json': ASTRO,
      'astro.config.mjs': "let config = {};\nconfig = { i18n: { locales: ['en'], defaultLocale: 'en' } };\nexport default config;\n",
    });
    expect(routing((await webScan(dir)).markdown)).toMatch(/^undetermined: astro\.config\.mjs/);
  });
  it('a const object changed after it is declared', async () => {
    const dir = project({
      'package.json': ASTRO,
      'astro.config.mjs': "const config = {};\nconfig.i18n = { locales: ['en'], defaultLocale: 'en' };\nexport default config;\n",
    });
    expect(routing((await webScan(dir)).markdown)).toMatch(/^undetermined: astro\.config\.mjs/);
  });
  it('a const object used only by the export is read', async () => {
    const dir = project({ 'package.json': ASTRO, 'astro.config.mjs': "const config = { i18n: { locales: ['en'], defaultLocale: 'en' } };\nexport default config;\n" });
    expect(routing((await webScan(dir)).markdown)).toBe('configured in astro.config.mjs');
  });
});

describe('T20: a config the scan did not read is undetermined', () => {
  it('past the file budget', async () => {
    const dir = project({ 'package.json': ASTRO, 'astro.config.mjs': "export default { i18n: { locales: ['en'], defaultLocale: 'en' } };\n" });
    expect(routing((await webScan(dir, { maxFiles: 1 })).markdown)).toMatch(/^undetermined: astro\.config\.mjs \(not read/);
  });
  it('over the size cap', async () => {
    const dir = project({ 'package.json': ASTRO, 'astro.config.mjs': `// ${'x'.repeat(300)}\nexport default {};\n` });
    expect(routing((await webScan(dir, { maxFileBytes: 100 })).markdown)).toMatch(/^undetermined: astro\.config\.mjs \(not read/);
  });
});
