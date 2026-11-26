// Hardening round 2, row 11: postcss-less's `parse` is its parser plus a walk that searches the whole text for each node's
// source (quadratic); izzy-ds does the walk by arithmetic (linearLessSyntax). The tree must be the same to the byte: its JSON
// (every node, raw and position), its stringification, on every Less file of the fixtures and on stylesheets of every shape
// that makes postcss-less read part of the text with a new tokenizer (`//` comments). Every stylesheet below is a test input.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { linearLessSyntax, loadSyntaxOf, MAX_LESS_CHARS, MAX_LESS_RETOKENIZATION, quotedCommentLines, withLessLimit, type KitSyntax } from '../../../src/adapters/web/source/stylelint-config.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const require = createRequire(import.meta.url);
const real = require('postcss-less') as KitSyntax;
// an Input's id is random
const json = (root: unknown) => JSON.stringify(root).replace(/<input css [\w-]+>/g, '<input css>');
const same = (text: string, from = '/repo/a.less') => {
  const a = real.parse(text, { from, map: false });
  const b = linear.parse(text, { from, map: false });
  expect(json(b)).toBe(json(a));
  expect(b.toString()).toBe(a.toString());
  return a;
};
let linear: KitSyntax;

const SHAPES: Record<string, (k: number) => string> = {
  blocks: (k) => '.a:hover { transition: all 1s; @v: 1s; }\n'.repeat(k),
  inlineComments: (k) => '// a note\n.a { color: red; } // trailing\n'.repeat(k),
  commentsInside: (k) => '.a {\n  // one\n  color: red; // two\n  .b { // three\n    margin: 1px;\n  }\n}\n'.repeat(k),
  // an apostrophe in a `//` comment makes the tokenizer read to the end of the line as one string: postcss-less then
  // retokenizes the rest of the text with a new Input, and the nodes after it need their positions moved
  quotedComments: (k) => "// don't do this\n.a { color: red; } // it's here\n.b { // \"x\"\n  margin: 1px;\n}\n".repeat(k),
  quotedCommentsCrlf: (k) => "// don't\r\n.a { c: d; }\r\n".repeat(k),
  mixins: (k) => '.m(); .n { .m(); }\n'.repeat(k),
  vars: (k) => '@v: 1px; // v\n'.repeat(k),
  nest: (k) => `${'.a { // x\n'.repeat(k)}${'}'.repeat(k)}\n`,
  urls: (k) => 'a { background: url(//example.invalid/x.png); b: "//"; }\n'.repeat(k),
  crlf: (k) => '// a\r\n.a { c: d; }\r\n'.repeat(k),
  unicode: (k) => '// é😀\n.a::before { content: "é😀"; }\n'.repeat(k),
};

describe('the linear walk gives postcss-less\'s own tree', async () => {
  linear = linearLessSyntax(real, require('postcss-less/lib/LessParser'), require('postcss/lib/input'));
  it.each(Object.keys(SHAPES))('%s', (name) => {
    for (const k of [1, 2, 7, 60]) same(SHAPES[name]!(k));
  });
  it('every Less file of the repository', () => {
    const files = execFileSync('git', ['ls-files', '*.less'], { cwd: repoRoot, encoding: 'utf8' }).trim().split('\n').filter(Boolean);
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) same(readFileSync(path.join(repoRoot, f), 'utf8'), path.join(repoRoot, f));
  });
  it('the empty source, a source of comments, a source ending in a comment', () => {
    for (const t of ['', '// only\n', '/* a */ // b', '.a { c: d } // end']) same(t);
  });
  it('the kit loads it: a 400,000-character Less source parses in linear time, past the old limit', async () => {
    const syntax = await loadSyntaxOf(repoRoot, 'less');
    const text = SHAPES.inlineComments!(Math.round(400_000 / 38));
    expect(text.length).toBeGreaterThan(300_000);
    const started = process.cpuUsage();
    const root = syntax.parse(text, { from: '/repo/a.less' });
    const used = process.cpuUsage(started);
    expect(root.nodes.length).toBeGreaterThan(1000);
    expect((used.user + used.system) / 1000).toBeLessThan(1500); // postcss-less's own parse takes about 4 s here
    expect(json(root)).toBe(json(real.parse(text, { from: '/repo/a.less', map: false })));
  }, 60_000);
});

describe('without the parser and input files, postcss-less\'s own parse stays behind a limit', () => {
  it('refuses a source over MAX_LESS_CHARS, with the file, the size and the reason; reads one at it', () => {
    const limited = withLessLimit(real);
    expect(() => limited.parse(`${'a'.repeat(MAX_LESS_CHARS + 1)}`, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less is 524,289 characters, over izzy-ds's limit of 524,288 for this postcss-less: its parse looks each node's source up in the whole text, which takes quadratic time \(about 15 s at the limit\)/);
    expect(() => limited.parse(`/*${'x'.repeat(MAX_LESS_CHARS - 4)}*/`)).not.toThrow();
  }, 30_000);
});

describe('quoted comments: postcss-less\'s parser retokenizes and copies the rest of the text at each', () => {
  const unit = SHAPES.quotedComments!(1); // 2 of its 3 lines have an unclosed quote after a `//`
  it('counts the lines with a quote after a `//` in one pass', () => {
    expect(quotedCommentLines(unit.repeat(10))).toBe(20); // `// "x"` closes on its line: no string token runs past it
    expect(quotedCommentLines('a { b: url("http://x"); }\n// plain\n.a { c: d; } // it\'s\nb: "a // b" // "c"\n.a { c: \'x\n// "a\\"b"\n// \\" it\'s\n')).toBe(2); // none: a `//` inside a string, a quote that closes, an unclosed quote with no `//` before it, an escaped quote inside a string; two: `// it's` and `// \" it's` (an escaped quote, then an unclosed one)
    expect(quotedCommentLines(`// ${'// '.repeat(100_000)}"x`)).toBe(1); // a long line of `//` is read once
  });
  it('refuses a source whose lines times characters pass the limit, with the lines, the characters and the reason', async () => {
    const syntax = await loadSyntaxOf(repoRoot, 'less');
    const text = unit.repeat(Math.ceil(150_000 / unit.length));
    expect(quotedCommentLines(text) * text.length).toBeGreaterThan(MAX_LESS_RETOKENIZATION);
    expect(() => syntax.parse(text, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less has [\d,]+ lines with an unclosed quote after a \/\/, in [\d,]+ characters: postcss-less retokenizes and copies the rest of the text at each/);
  });
  it('reads one under it, and a long source with none', async () => {
    const syntax = await loadSyntaxOf(repoRoot, 'less');
    const text = unit.repeat(Math.floor(40_000 / unit.length));
    expect(quotedCommentLines(text) * text.length).toBeLessThan(MAX_LESS_RETOKENIZATION);
    expect(syntax.parse(text, { from: '/repo/a.less' }).nodes.length).toBeGreaterThan(100);
    expect(syntax.parse(SHAPES.blocks!(9000), { from: '/repo/a.less' }).nodes.length).toBe(9000);
  }, 30_000);
});
