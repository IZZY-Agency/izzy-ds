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
import { threadCpuMs } from '../../helpers/cpu.js';
import { lessRetokenizedChars, linearLessSyntax, loadSyntaxOf, MAX_LESS_CHARS, MAX_LESS_RETOKENIZATION, verifiedLess, withLessLimit, type KitSyntax } from '../../../src/adapters/web/source/stylelint-config.js';
import { limit } from '../../helpers/limits.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const require = createRequire(import.meta.url);
const real = require('postcss-less') as KitSyntax;
const postcssApi = require('postcss') as typeof import('postcss');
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
  // round 3, finding 3: the quoted comments the parser retokenizes after, every way a quote can close later
  quoteClosesLater: (k) => "// it's\n.a { c: d; }\n.b { e: f; }\n// here's the close\n".repeat(k),
  quoteClosesInAString: (k) => "// don't\n.a::before { content: 'x'; }\n".repeat(k),
  quoteNeverCloses: (k) => `${'.a { c: d; }\n'.repeat(k)}// don't\n.b { e: f; }\n`,
  quotesOfBothKinds: (k) => '// "a\n.a { c: d; } // "b\n// \'c\n.b { e: f; } // \'d\n'.repeat(k),
  quotedCommentsInBlocks: (k) => `${'.a {\n  // don\'t\n  c: d; // it\'s\n  .b { // won\'t\n    e: f;\n  }\n'.repeat(k)}${'}'.repeat(k)}\n`,
  quotedCommentsCrlfMixed: (k) => "// don't\r\n.a { c: d; }\n// it's\r\n".repeat(k),
  slashStarComments: (k) => "//* it's */\n.a { c: d; }\n//* that's */ .b { e: f; }\n".repeat(k),
  // an inline source map in the rest: a chunk's Input then has a map, so it is made by Input's own constructor
  quotedCommentsWithAMap: (k) => `${"// don't\n.a { c: d; } // it's\n".repeat(k)}/*# sourceMappingURL=data:application/json;base64,${Buffer.from('{"version":3,"sources":["a.less"],"names":[],"mappings":"AAAA"}').toString('base64')} */\n`,
  quotedCommentsAfterABom: (k) => `\uFEFF${"// don't\n.a { c: d; } // it's\n".repeat(k)}`,
  quotedCommentAtTheEnd: (k) => `${'.a { c: d; }\n'.repeat(k)}// it's'`,
};

describe('the linear walk gives postcss-less\'s own tree', async () => {
  linear = linearLessSyntax(real, require('postcss-less/lib/LessParser'), require('postcss/lib/input'), require('postcss/lib/tokenize'));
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
    const started = threadCpuMs(); // this thread's CPU, not every thread's (round 3, finding 5)
    const root = syntax.parse(text, { from: '/repo/a.less' });
    const used = threadCpuMs() - started;
    expect(root.nodes.length).toBeGreaterThan(1000);
    expect(used).toBeLessThan(1500); // postcss-less's own parse takes about 4 s here
    expect(json(root)).toBe(json(real.parse(text, { from: '/repo/a.less', map: false })));
  }, 60_000);
});

describe('without the parser and input files, postcss-less\'s own parse stays behind a limit', () => {
  it('refuses a source over MAX_LESS_CHARS, with the file, the size and the reason; reads one at it', () => {
    const limited = withLessLimit(real);
    expect(() => limited.parse(`${'a'.repeat(MAX_LESS_CHARS + 1)}`, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less is 524,289 characters, over izzy-ds's limit of 524,288 for this postcss-less: its parse looks each node's source up in the whole text, which takes quadratic time \(about 15 s at the limit\)/);
    expect(() => limited.parse(`/*${'x'.repeat(MAX_LESS_CHARS - 4)}*/`)).not.toThrow();
  }, limit(30_000));
});

describe('quoted comments: the parser reads the rest of the text after each as a slice, never a copy (round 3, finding 3)', () => {
  // the review's input: a 600 KB theme with 850 lines like this, which the old limit refused
  const theme = (lines: number, chars: number) => {
    const note = '.x { color: red; } // don\'t override\n';
    const plain = '.y { margin: 1px; }\n';
    const every = Math.max(1, Math.floor((chars / plain.length - lines) / lines));
    return Array.from({ length: lines }, () => note + plain.repeat(every)).join('');
  };
  it('reads the review\'s 600 KB theme of 850 quoted comments: the same tree as postcss-less\'s own parse', async () => {
    const syntax = await loadSyntaxOf(repoRoot, 'less');
    const text = theme(850, 600_000);
    expect(text.length).toBeGreaterThan(590_000);
    expect(lessRetokenizedChars(text).lines).toBe(849); // the last comment's quote never closes
    const root = syntax.parse(text, { from: '/repo/a.less' });
    expect(json(root)).toBe(json(real.parse(text, { from: '/repo/a.less', map: false })));
  }, 120_000);
  it('reads 14,000 quoted comments in 400 KB in linear time, which postcss-less\'s own parse runs out of memory on', async () => {
    const syntax = await loadSyntaxOf(repoRoot, 'less');
    const unit = "// don't\n.a { c: d; } // it's\n";
    const cpu = (text: string) => {
      syntax.parse(text, { from: '/repo/a.less' }); // the warm-up
      const started = threadCpuMs(); // this thread's CPU, not every thread's (round 3, finding 5)
      const root = syntax.parse(text, { from: '/repo/a.less' });
      const used = threadCpuMs() - started;
      return { ms: used, nodes: root.nodes.length };
    };
    const small = cpu(unit.repeat(3_500));
    const large = cpu(unit.repeat(14_000));
    expect(large.nodes).toBe(14_000 * 3);
    expect(large.ms).toBeLessThan(Math.max(100, small.ms * 8)); // 4 times the text: linear, never 16 times
  }, 120_000);
});

describe('a postcss-less the linear parse is not verified on keeps its own parse, behind the limits (round 3, finding 7)', () => {
  const LessParser = require('postcss-less/lib/LessParser');
  const { isInlineComment } = require('postcss-less/lib/nodes/inline-comment');
  it('stands in only for 6.x, with the parser functions it was verified on', () => {
    expect(verifiedLess('6.0.0', LessParser, isInlineComment)).toBe(true);
    expect(verifiedLess('6.1.4', LessParser, isInlineComment)).toBe(true);
    expect(verifiedLess('5.0.0', LessParser, isInlineComment)).toBe(false);
    expect(verifiedLess('7.0.0', LessParser, isInlineComment)).toBe(false);
    expect(verifiedLess('', LessParser, isInlineComment)).toBe(false);
    expect(verifiedLess('6.0.0', LessParser, function isInlineComment() { return false; })).toBe(false);
    expect(verifiedLess('6.0.0', LessParser, undefined)).toBe(false);
    class Changed extends LessParser { other(token: unknown) { super.other(token); } }
    expect(verifiedLess('6.0.0', Changed as unknown as typeof LessParser, isInlineComment)).toBe(false);
  });
  it('loads the linear parse for the repository\'s postcss-less 6.0.0, and its own parse, behind the limits, for one that says 5.0.0', async () => {
    const { cp, mkdir, readFile, rm, writeFile } = await import('node:fs/promises');
    const { tempDir } = await import('../../helpers/temp.js');
    // the repository's own postcss-less and postcss, copied into a project: one as it is, one that says it is 5.0.0
    const project = async (version: string | null) => {
      const dir = tempDir('izzy-less-gate-');
      await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'less-gate', private: true }));
      await mkdir(path.join(dir, '.izzy-ds'));
      await writeFile(path.join(dir, '.izzy-ds/config.json'), '{}'); // the repo, whose node_modules izzy-ds reads
      for (const name of ['postcss-less', 'postcss', 'nanoid', 'picocolors', 'source-map-js']) {
        await cp(path.join(repoRoot, 'node_modules', name), path.join(dir, 'node_modules', name), { recursive: true });
      }
      if (version !== null) {
        const manifest = path.join(dir, 'node_modules/postcss-less/package.json');
        await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), version }));
      }
      return dir;
    };
    const text = "// don't\n.a { c: d; } // it's\n".repeat(Math.ceil((MAX_LESS_CHARS + 1) / 30)); // past the fallback's size limit
    const verified = await project(null);
    const other = await project('5.0.0');
    try {
      expect((await loadSyntaxOf(verified, 'less')).parse(text, { from: '/repo/a.less' }).nodes.length).toBeGreaterThan(1000);
      await expect((async () => (await loadSyntaxOf(other, 'less')).parse(text, { from: '/repo/a.less' }))()).rejects.toThrow(/over izzy-ds's limit of 524,288 for this postcss-less/);
    } finally {
      await rm(verified, { recursive: true, force: true });
      await rm(other, { recursive: true, force: true });
    }
  }, 60_000);
  it('counts the characters its own parse copies for quoted comments: the rest of the text after each one, in one pass', () => {
    expect(lessRetokenizedChars("// it's\n.a { c: d; } // it's\n")).toEqual({ lines: 1, chars: 22 }); // from the line break on // the second never closes
    expect(lessRetokenizedChars("// it's\nabc\n// it's\n")).toEqual({ lines: 1, chars: 13 });
    // none: a quote that closes on its line, a `//` in a string, in a block comment, or in an unquoted url(), a quote with no `//`
    expect(lessRetokenizedChars('// "x"\nb: "a // b\'c"\n/* see http://x.invalid/it\'s */\na { b: url(//x.invalid/it\'s.png); }\n.a { c: \'x\n\'; }\n// it\'s\n').lines).toBe(0);
    // a quoted url() is a string: a `//` in it is no comment either, and the comment after it is one
    expect(lessRetokenizedChars('a { b: url("//x.invalid/a.png"); } // it\'s\n.a { c: d; } // it\'s\n').lines).toBe(1);
    expect(lessRetokenizedChars(`// ${'// '.repeat(100_000)}"x`).lines).toBe(0); // a long line of `//` is read once
  });
  it('refuses a source whose copies would pass MAX_LESS_RETOKENIZATION, with the comments, the characters and the reason', () => {
    const limited = withLessLimit(real);
    const text = "// don't\n.a { c: d; } // it's\n".repeat(Math.ceil(300_000 / 30));
    const { chars } = lessRetokenizedChars(text);
    expect(chars).toBeGreaterThan(MAX_LESS_RETOKENIZATION);
    expect(() => limited.parse(text, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less has [\d,]+ comments with a quote that closes on a later line, for which this postcss-less's own parse copies [\d,]+ characters of the rest of the text/);
  });
  it('refuses at the limit\'s edge: the copies of 3,700 two-comment units are over it, of 3,600 under it', () => {
    const stub = withLessLimit({ ...real, parse: () => postcssApi.root() } as KitSyntax);
    const unit = "// don't\n.a { c: d; } // it's\n";
    expect(lessRetokenizedChars(unit.repeat(3_700)).chars).toBeGreaterThan(MAX_LESS_RETOKENIZATION);
    expect(() => stub.parse(unit.repeat(3_700), { from: '/repo/a.less' })).toThrow(/comments with a quote that closes on a later line/);
    expect(lessRetokenizedChars(unit.repeat(3_600)).chars).toBeLessThan(MAX_LESS_RETOKENIZATION);
    expect(stub.parse(unit.repeat(3_600), { from: '/repo/a.less' }).type).toBe('root');
  });
  it('reads one under it, and a long source with none', () => {
    const limited = withLessLimit(real);
    const text = "// don't\n.a { c: d; } // it's\n".repeat(Math.floor(40_000 / 30));
    expect(lessRetokenizedChars(text).chars).toBeLessThan(MAX_LESS_RETOKENIZATION);
    expect(limited.parse(text, { from: '/repo/a.less' }).nodes.length).toBeGreaterThan(100);
    expect(limited.parse(SHAPES.blocks!(9000), { from: '/repo/a.less' }).nodes.length).toBe(9000);
  }, limit(30_000));
});
