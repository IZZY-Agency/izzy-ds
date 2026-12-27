// A test's limit is a guard against a hang, not a measure of speed (issue #290). The default has STALL_MS in it, the time a
// machine that stalls can add (test/helpers/limits.ts), so a limit of a test's, a hook's or a file's own is never shorter
// than that: a test that needs more than the default takes `limit(ms)`. This reads the limits in the source, since most of
// the slow tests don't run here.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { describe, expect, it } from 'vitest';
import { STALL_MS } from '../helpers/limits.js';
import { filesOfRepo } from '../helpers/repo-files.js';

const HOOKS = new Set(['beforeAll', 'beforeEach', 'afterAll', 'afterEach']);
const TESTS = new Set(['it', 'test', 'describe']);
const isFunction = (n: any) => n?.type === 'ArrowFunctionExpression' || n?.type === 'FunctionExpression';
const plain = (n: any): any => (['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(n?.type) ? plain(n.expression) : n);

function parse(file: string, code: string): any {
  const result = parseSync(file, code, { sourceType: 'module' });
  if (result.errors.some((e) => String(e.severity) === 'Error')) throw new Error(`${file} does not parse: ${result.errors[0]!.message}`);
  return result.program;
}

function each(n: any, visit: (n: any) => void): void {
  if (Array.isArray(n)) return n.forEach((x) => each(x, visit));
  if (n === null || typeof n !== 'object') return;
  if (typeof n.type === 'string') visit(n);
  for (const v of Object.values(n)) if (v !== null && typeof v === 'object') each(v, visit);
}

interface Source {
  file: string;
  consts: Map<string, any>;
  imports: Map<string, { name: string; from: string }>;
  program: any;
}
function sourceOf(file: string, code: string): Source {
  const program = parse(file, code);
  const consts: Source['consts'] = new Map();
  const imports: Source['imports'] = new Map();
  each(program, (n) => {
    if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) consts.set(n.id.name, n.init);
    if (n.type === 'ImportDeclaration' && n.source.value.startsWith('.'))
      for (const s of n.specifiers) if (s.type === 'ImportSpecifier') imports.set(s.local.name, { name: s.imported.name, from: path.posix.join(path.posix.dirname(file), n.source.value).replace(/\.js$/, '.ts') });
  });
  return { file, consts, imports, program };
}

/** Each limit in `code` shorter than STALL_MS, or that this can't work out: its line and what the source says. */
export function lowLimits(file: string, code: string, read = (f: string) => readFileSync(f, 'utf8')): { line: number; text: string }[] {
  const main = sourceOf(file, code);
  /** What `name` stands for in `src`, and the source that says it. */
  const named = (name: string, src: Source): { node: any; src: Source } | undefined => {
    const at = src.imports.get(name); // before the consts, which are those of every scope: one inside a test may have its name
    if (at) return named(at.name, sourceOf(at.from, read(at.from)));
    return src.consts.has(name) ? { node: src.consts.get(name), src } : undefined;
  };
  /** The least `raw` can be, in milliseconds; undefined when that can't be worked out. `given`: a function's arguments. */
  const value = (raw: any, src: Source, given = new Map<string, number | undefined>()): number | undefined => {
    const n = plain(raw);
    const of = (x: any) => value(x, src, given);
    if (n?.type === 'Literal' && typeof n.value === 'number') return n.value;
    if (n?.type === 'Identifier') {
      if (given.has(n.name)) return given.get(n.name);
      const at = named(n.name, src);
      return at && value(at.node, at.src);
    }
    if (n?.type === 'MemberExpression' && !n.computed && n.object.type === 'Identifier') {
      const at = named(n.object.name, src);
      const own = at && plain(at.node)?.properties?.find((p: any) => p.key?.name === n.property.name);
      return own && value(own.value, at.src);
    }
    if (n?.type === 'ConditionalExpression' || n?.type === 'BinaryExpression') {
      const [a, b] = n.type === 'ConditionalExpression' ? [of(n.consequent), of(n.alternate)] : [of(n.left), of(n.right)];
      if (a === undefined || b === undefined) return undefined;
      if (n.type === 'ConditionalExpression') return Math.min(a, b);
      return n.operator === '*' ? a * b : n.operator === '+' ? a + b : undefined;
    }
    if (n?.type !== 'CallExpression') return undefined;
    if (n.callee.type === 'MemberExpression' && n.callee.object.name === 'Math' && n.callee.property.name === 'max') {
      const known = n.arguments.map(of).filter((x: number | undefined) => x !== undefined);
      return known.length === 0 ? undefined : Math.max(...known); // never less than the one that is known
    }
    const fn = n.callee.type === 'Identifier' ? named(n.callee.name, src) : undefined;
    if (fn?.node.type !== 'ArrowFunctionExpression' || fn.node.body.type === 'BlockStatement') return undefined;
    const params = fn.node.params.map((p: any, i: number) => (p.type === 'AssignmentPattern' ? [p.left.name, n.arguments[i] ? of(n.arguments[i]) : value(p.right, fn.src)] : [p.name, of(n.arguments[i])]));
    return value(fn.node.body, fn.src, new Map(params));
  };
  /** The first name of `it`, `it.each(…)(…)`, `describe.skipIf(…)`, or of a const made from one. */
  const root = (n: any): string | undefined => {
    if (n?.type === 'MemberExpression') return root(n.object);
    if (n?.type === 'CallExpression') return root(n.callee);
    if (n?.type === 'TaggedTemplateExpression') return root(n.tag);
    if (n?.type === 'ConditionalExpression') return root(n.consequent);
    if (n?.type !== 'Identifier') return undefined;
    return TESTS.has(n.name) || HOOKS.has(n.name) ? n.name : main.consts.has(n.name) ? root(main.consts.get(n.name)) : undefined;
  };
  const low: { line: number; text: string }[] = [];
  const judge = (n: any) => {
    const ms = value(n, main);
    if (ms === undefined || ms < STALL_MS) low.push({ line: code.slice(0, n.start).split('\n').length, text: code.slice(n.start, n.end) });
  };
  const judgeOption = (n: any, key: string): void => {
    const options = n?.type === 'Identifier' ? plain(named(n.name, main)?.node) : plain(n);
    const own = options?.type === 'ObjectExpression' ? options.properties.find((p: any) => p.type === 'Property' && (p.key.name ?? p.key.value) === key)?.value : undefined;
    if (own !== undefined) judge(own);
  };
  each(main.program, (n) => {
    if (n.type !== 'CallExpression') return;
    const args = n.arguments;
    if (n.callee.type === 'MemberExpression' && n.callee.property.name === 'setConfig') {
      judgeOption(args[0], 'testTimeout');
      judgeOption(args[0], 'hookTimeout');
    } else if (n.callee.type === 'Identifier' && HOOKS.has(n.callee.name)) {
      if (args.length > 1) judge(args[1]);
    } else {
      // a title, then the options and the test, or the test and its limit
      const fn = args.findIndex(isFunction);
      if (fn > 1) judgeOption(args[1], 'timeout');
      else if (fn === 1 && args.length > 2 && TESTS.has(root(n.callee) ?? '')) judge(args[2]);
    }
  });
  return low;
}

describe("a test's own limit", () => {
  it('is never shorter than what a stall can add', () => {
    const files = filesOfRepo('test').filter((f) => f.endsWith('.test.ts') && !f.startsWith('test/fixtures/'));
    expect(files.length).toBeGreaterThan(500);
    const found = files.flatMap((f) => lowLimits(f, readFileSync(f, 'utf8')).map((l) => `${f}:${l.line}: ${l.text}`));
    expect(found, 'set none, or take limit(ms) from test/helpers/limits.ts').toEqual([]);
  });

  it.each([
    ["a number after the test", "it('x', () => {}, 30_000);", ['30_000']],
    ['an option', "it('x', { timeout: 3000 }, () => {});", ['3000']],
    ['a name made from it, and a describe', "const posix = it.skipIf(a); posix('x', () => {}, 2); posix('x', { timeout: 3000 }, () => {}); describe.skipIf(a)('y', { timeout: 1 }, () => {});", ['2', '3000', '1']],
    ['each', "it.each([1])('x', () => {}, 2 * 1_000);", ['2 * 1_000']],
    ['a const, and options in a const', "const SLOW = 20_000; const O = { timeout: SLOW }; it('x', () => {}, SLOW); it('y', O, () => {});", ['SLOW', 'SLOW']],
    ['the lower of two', "it('x', () => {}, a ? 10_000 : 90_000);", ['a ? 10_000 : 90_000']],
    ['a hook', 'beforeAll(async () => {}, 59_999);', ['59_999']],
    ["a file's own", 'vi.setConfig({ testTimeout: 30_000, hookTimeout: 120_000 });', ['30_000']],
    ['one it cannot work out', "it('x', () => {}, much());", ['much()']],
    ['a limit() that is not the shared one', "const limit = (n) => n; it('x', () => {}, limit(1));", ['limit(1)']],
    ['a const of a helper', "import { LOW } from '../helpers/low.js'; it('x', () => {}, LOW);", ['LOW']],
  ])('is found: %s', (_what, code, texts) => {
    // test inputs: sources that are never run, and the helper one of them imports
    expect(lowLimits('test/repo/input.test.ts', code, () => 'export const LOW = 1_000;').map((l) => l.text)).toEqual(texts);
  });

  it.each([
    ['none', "it('x', () => {});"],
    ['the shared limit', "import { limit } from '../helpers/limits.js'; const SLOW = limit(20_000); it('x', () => {}, SLOW); beforeAll(() => {}, limit(30_000));"],
    ['a longer number', "describe('x', { timeout: 60_000 }, () => {});"],
    ['one that is long enough whatever the rest', "const least = (n, each = 2) => Math.max(1_800_000, count(n) * each); it('x', () => {}, least(3));"],
    ['a const of an object', "const WAITS = { all: 90_000 }; it('x', () => {}, 2 * WAITS.all);"],
    ['a number for another function', "stopped('x', () => {}, 2);"],
    ['the wait of something else', "vi.waitFor(() => {}, { timeout: 5_000 }); setTimeout(() => {}, 100); const hook = { timeout: 30 };"],
  ])('is left alone: %s', (_what, code) => {
    expect(lowLimits('test/repo/input.test.ts', code)).toEqual([]);
  });
});
