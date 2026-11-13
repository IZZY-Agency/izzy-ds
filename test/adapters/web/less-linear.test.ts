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
import { linearLessSyntax, loadSyntaxOf, MAX_LESS_CHARS, withLessLimit, type KitSyntax } from '../../../src/adapters/web/source/stylelint-config.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const require = createRequire(import.meta.url);
const real = require('postcss-less') as KitSyntax;
const same = (text: string, from = '/repo/a.less') => {
  const a = real.parse(text, { from, map: false });
  const b = linear.parse(text, { from, map: false });
  expect(JSON.stringify(b)).toBe(JSON.stringify(a));
  expect(b.toString()).toBe(a.toString());
  return a;
};
let linear: KitSyntax;

const SHAPES: Record<string, (k: number) => string> = {
  blocks: (k) => '.a:hover { transition: all 1s; @v: 1s; }\n'.repeat(k),
  inlineComments: (k) => '// a note\n.a { color: red; } // trailing\n'.repeat(k),
  commentsInside: (k) => '.a {\n  // one\n  color: red; // two\n  .b { // three\n    margin: 1px;\n  }\n}\n'.repeat(k),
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
    expect(JSON.stringify(root)).toBe(JSON.stringify(real.parse(text, { from: '/repo/a.less', map: false })));
  }, 60_000);
});

describe('without the parser and input files, postcss-less\'s own parse stays behind a limit', () => {
  it('refuses a source over MAX_LESS_CHARS, with the file, the size and the reason; reads one at it', () => {
    const limited = withLessLimit(real);
    expect(() => limited.parse(`${'a'.repeat(MAX_LESS_CHARS + 1)}`, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less is 524,289 characters, over izzy-ds's limit of 524,288 for this postcss-less: its parse looks each node's source up in the whole text, which takes quadratic time \(about 15 s at the limit\)/);
    expect(() => limited.parse(`/*${'x'.repeat(MAX_LESS_CHARS - 4)}*/`)).not.toThrow();
  }, 30_000);
});
