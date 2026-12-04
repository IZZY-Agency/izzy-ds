// The adoption scan on real parsers (owner ruling, 2026-12-04): one test per review-2 finding the parsers end or the
// scan's own logic now handles (T04, T06, T08-T14), each from the finding's own input, and the "does not parse" policy.
// Every file written here is a test input, not a real project.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectWebScan, webScan } from '../../../src/adapters/web/scan.js';
import { readStyles } from '../../../src/adapters/web/scan/styles.js';
import { tempDir } from '../../helpers/temp.js';

function project(files: Record<string, string>): string {
  const dir = realpathSync(tempDir('izzy-web-scan-parsers-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ASTRO = '{"dependencies":{"astro":"7.4.2"}}';
const values = async (files: Record<string, string>) => (await collectWebScan(project({ 'package.json': ASTRO, ...files }))).values.map((v) => [v.value, v.line]);

describe('T04: a custom property with comments before its colon and braces in its value', () => {
  it('is read whole, and the work grows linearly with both counts', () => {
    const css = (n: number) => `:root { --x${' /**/'.repeat(n)}: ${'{a}'.repeat(n)}; }`;
    const steps = (n: number) => {
      const counter = { n: 0 };
      const read = readStyles(css(n), 'css', 0, counter);
      expect(read.ok && read.declarations.map((d) => [d.prop, d.value.length])).toEqual([['--x', 3 * n]]);
      return counter.n;
    };
    expect(steps(8000) / steps(2000)).toBeLessThan(4.5);
  });
});

describe('T06: an SCSS `//` comment inside a value', () => {
  it('adds no value, and the value after it keeps its line', async () => {
    expect(await values({ 'a.scss': '.a { margin: 4px // old value was 20px\n 6px; }\n' })).toEqual([['4px', 1], ['6px', 2]]);
  });
  it('the same in Less, where postcss-less leaves the comment in the value', async () => {
    expect(await values({ 'a.less': '.a { margin: 4px // old value was 20px\n 6px; }\n' })).toEqual([['4px', 1], ['6px', 2]]);
  });
  it('a stylelint-disable in such a comment is a directive', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.scss': '.a { margin: 4px // stylelint-disable-line\n; }\n' }));
    expect(facts.markers).toEqual(new Map([['stylelint-disable', 1]]));
  });
});

describe('T08: SCSS nested properties are composed', () => {
  it('font: { family; size } is font-family and font-size', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.scss': '.a { font: { family: Arial; size: 15px; } }\n' }));
    expect(facts.values.map((v) => [v.type, v.value])).toEqual([['fontFamily', 'Arial'], ['dimension', '15px']]);
  });
  it('margin: { left } is a physical margin-left by name; stylelint sees `left`', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.scss': '.a { margin: 2px { left: 4px; } }\n' }));
    expect(facts.physicalByFile).toEqual(new Map([['a.scss', 1]]));
    expect(facts.layoutByProperty).toEqual(new Map([['left', 1]]));
  });
});

describe('T10: a Less merge and an interpolated name take their group from the property stem', () => {
  it('padding+ and padding-#{$side} are space values', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.less': '.a { padding+: 4px; }\n', 'b.scss': '.a { padding-#{$side}: 4px; }\n' }));
    expect(facts.rawByFile).toEqual(new Map([['a.less', new Map([['space', 1]])], ['b.scss', new Map([['space', 1]])]]));
    expect(facts.values.map((v) => [v.file, v.value])).toEqual([['a.less', '4px'], ['b.scss', '4px']]);
  });
});

describe('T11: an interpolation with spaces in a property name', () => {
  it('padding-#{if($rtl, right, left)}: 8px is read', async () => {
    expect(await values({ 'a.scss': '.a { padding-#{if($rtl, right, left)}: 8px }\n' })).toEqual([['8px', 1]]);
  });
});

describe('T13: a BOM before the first rule', () => {
  it('@page and @theme are still at-rules, and lines and offsets are the file’s', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.css': '﻿@page { margin-left: 1cm }\n', 'b.css': '﻿@theme {\n  --c: #fff;\n}\n' }));
    expect(facts.layoutByProperty).toEqual(new Map());
    expect(facts.physicalByFile).toEqual(new Map([['a.css', 1]]));
    expect(facts.tokenFiles.get('b.css')).toEqual({ root: 0, theme: 1, other: 0, preprocessor: 0, unvalued: 0 });
    expect(facts.values.map((v) => [v.file, v.name, v.value, v.line])).toEqual([['a.css', undefined, '1cm', 1], ['b.css', '--c', '#fff', 2]]);
  });
});

describe('T14: root-ness through conditional at-rules', () => {
  it('a token in @media inside :root is a :root token; one in a nested rule is not', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.css': ':root { @media (prefers-color-scheme: dark) { --ink: #fff } .x { --y: #000 } }\n' }));
    expect(facts.tokenFiles.get('a.css')).toEqual({ root: 1, theme: 0, other: 1, preprocessor: 0, unvalued: 0 });
  });
  it('flags are carried down: deep nesting stays linear', () => {
    const nested = (n: number) => `:root{${'@media (min-width: 1px){'.repeat(n)}--x:#fff;${'}'.repeat(n)}}`;
    const steps = (n: number) => {
      const counter = { n: 0 };
      const read = readStyles(nested(n), 'css', 0, counter);
      expect(read.ok && read.declarations.map((d) => d.inRoot)).toEqual([true]);
      return counter.n;
    };
    expect(steps(4000) / steps(1000)).toBeLessThan(4.5);
  });
});

describe('a file a parser refuses is not read (T09, T12)', () => {
  it('T09: Less each() with a ruleset argument: named, none of its figures count, the figures are a lower bound', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.less': '/* stylelint-disable */\n.a { each(1 2, { margin-left: 4px; }); }\n', 'b.css': '.b { margin-left: 1px }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.notParsed).toEqual([{ file: 'a.less', line: 2, message: 'Unknown word each' }]);
    expect(facts.physicalByFile).toEqual(new Map([['b.css', 1]]));
    expect(facts.markers).toEqual(new Map());
    const { markdown } = await webScan(dir);
    expect(markdown).toMatch(/^1 style or markup file was not read because a parser refused it \(listed under "Not read: does not parse"\); every figure below is a lower bound\./);
    expect(markdown).toContain('### Not read: does not parse\n\n- a.less, line 2: Unknown word each\n');
  });
  it('T12: an unclosed url( loses the whole file, never half of it', async () => {
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.css': '.bad { background: url(a b; }\n.good { margin-left: 8px; }\n' }));
    expect(facts.notParsed).toEqual([{ file: 'a.css', line: 1, message: 'Unclosed bracket' }]);
    expect(facts.physicalByFile).toEqual(new Map());
    expect(facts.values).toEqual([]);
  });
  it('one refused <style> block refuses its markup file, at the file’s line; its HTML comments count for nothing', async () => {
    const html = '<!-- stylelint-disable -->\n<style>.a { margin-left: 1px }</style>\n<style lang="scss">\n.b { color: red\n</style>\n';
    const facts = await collectWebScan(project({ 'package.json': ASTRO, 'a.vue': html }));
    expect(facts.notParsed).toEqual([{ file: 'a.vue', line: 4, message: 'Unclosed block' }]);
    expect(facts.physicalByFile).toEqual(new Map());
    expect(facts.markers).toEqual(new Map());
  });
  it('a parser message is project text: escaped in the report', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.scss': '.a { color: red; }\n<b>www.example.com</b> }\n' });
    const { markdown } = await webScan(dir);
    const line = /^- a\.scss, line \d+: (.*)$/m.exec(markdown)?.[1];
    expect(line).toBeDefined();
    expect(line).not.toMatch(/(?<!\\)<|www\.example/);
  });
});
