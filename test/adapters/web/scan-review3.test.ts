// Review round 3 of the web adoption scan (PR #44): one test per finding the coordinator assigned to fix (R01, R04,
// R05, R09), each from the finding's own input. Every file written here is a test input, not a real project.
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { collectWebScan } from '../../../src/adapters/web/scan.js';
import { tempDir } from '../../helpers/temp.js';

function project(files: Record<string, string>, dir = realpathSync(tempDir('izzy-web-scan-r3-'))): string {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ASTRO = '{"dependencies":{"astro":"7.4.2"}}';
const scan = (files: Record<string, string>) => collectWebScan(project({ 'package.json': ASTRO, ...files }));

describe('R01: a Less string holding `//` and `#{`', () => {
  it('is read; the scan neither throws nor refuses the file', async () => {
    const facts = await scan({ 'a.less': '.a { content: "https://example.test/#{fragment"; }\n.b { margin-left: 1px }\n' });
    expect(facts.notParsed).toEqual([]);
    expect(facts.physicalByFile).toEqual(new Map([['a.less', 1]]));
  });
});

describe('R04: containment and lines across the Less restart', () => {
  it('a sourceMappingURL naming a file outside the project opens nothing, in CSS, SCSS and Less', () => {
    const root = realpathSync(tempDir('izzy-web-scan-r3-map-'));
    const outside = project({ 'x.css.map': '{"version":3,"sources":["x.css"],"mappings":"AAAA"}' }, path.join(root, 'outside'));
    const annotation = (rel: string) => `/*# sourceMappingURL=${rel} */\n`;
    const dir = project({
      'package.json': ASTRO,
      'a.css': `.a { margin-left: 1px }\n${annotation('../outside/x.css.map')}`,
      'b.scss': `.b { margin-left: 1px }\n${annotation(path.join(outside, 'x.css.map'))}`,
      // a quote in a `//` comment makes postcss-less restart on a new Input of the rest of the text
      'c.less': `// It's ordinary\n.c { margin-left: 1px }\n${annotation('../outside/x.css.map')}`,
      'd.less': `// It's ordinary\n.d { margin-left: 1px }\n${annotation(path.join(outside, 'x.css.map'))}`,
    }, path.join(root, 'project'));
    const child = spawnSync(process.execPath, [fileURLToPath(new URL('./scan-map-child.mjs', import.meta.url)), dir, outside], { encoding: 'utf8', timeout: 60_000 });
    expect(child.stderr).toBe('');
    const out = JSON.parse(child.stdout.trim().split('\n').at(-1)!);
    expect(out.touched).toEqual([]);
    expect(out.notParsed).toEqual([]);
    expect(out.physical).toEqual({ 'a.css': 1, 'b.scss': 1, 'c.less': 1, 'd.less': 1 });
  });
  it('an error after the Less restart is on the file’s line', async () => {
    const facts = await scan({ 'a.less': "\n\n// It's ordinary\n.a { color: red; }\n.b { content: 'icon'; }\n.bad {\n" });
    expect(facts.notParsed).toEqual([{ file: 'a.less', line: 6, message: 'Unclosed block' }]);
  });
  it('an error line counts a lone CR as a line end, as the scan does', async () => {
    const facts = await scan({ 'a.css': '.a {}\r.b {\n' });
    expect(facts.notParsed).toEqual([{ file: 'a.css', line: 2, message: 'Unclosed block' }]);
  });
});

describe('R05: a `//` comment inside an SCSS or Less value never gives values', () => {
  const both = [['4px', 1], ['6px', 2]];
  it('after a BOM', async () => {
    expect((await scan({ 'a.scss': '﻿.a { margin: 4px // old value was 20px\n 6px; }\n' })).values.map((v) => [v.value, v.line])).toEqual(both);
  });
  it('in the compact form, SCSS and Less', async () => {
    expect((await scan({ 'a.scss': '.a { margin: 4px// old 20px\n 6px; }\n' })).values.map((v) => [v.value, v.line])).toEqual(both);
    expect((await scan({ 'a.less': '.a { margin: 4px// old 20px\n 6px; }\n' })).values.map((v) => [v.value, v.line])).toEqual(both);
  });
  it('but `//` in a string or an unquoted url() is no comment', async () => {
    const facts = await scan({ 'a.scss': '.a { background: url(//cdn.example/a.png) 4px 2px; margin: "//" 6px; }\n' });
    expect(facts.values.map((v) => v.value)).toEqual(['6px']);
  });
});

describe('R09: descriptors of @font-face, @font-palette-values, @counter-style and @property are not usages', () => {
  it('a face’s font-family names it: no raw use, no imported value', async () => {
    const facts = await scan({
      'a.css': [
        '@font-face { font-family: "Inter"; src: url(inter.woff2); font-weight: 400; font-style: normal; size-adjust: 90%; }',
        '@font-palette-values --brand { font-family: Bixa; override-colors: 0 red, 1 #00f; }',
        '@counter-style thumbs { system: cyclic; symbols: "\\1F44D"; pad: 2 "0"; }',
        '@property --gap { syntax: "<length>"; inherits: false; initial-value: 4px; }',
        '',
      ].join('\n'),
    });
    expect(facts.rawByFile).toEqual(new Map());
    expect(facts.values).toEqual([]);
  });
  it('a font-family property in a rule still counts', async () => {
    const facts = await scan({ 'a.css': '@font-face { font-family: "Inter"; }\n.a { font-family: "Inter", sans-serif; }\n' });
    expect(facts.values.map((v) => [v.type, v.value, v.line])).toEqual([['fontFamily', '"Inter", sans-serif', 2]]);
  });
});
