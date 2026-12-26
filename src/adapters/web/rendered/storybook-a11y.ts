// The Storybook path's accessibility pass (Plan 4 Task 13, spec §7.2): addon-a11y through addon-vitest, never Playwright
// axe. The kit runs Storybook's own Vitest plugin once per rendering (a generated config at the repo root), maps each
// failed story test to the story's component unit, and reports every override that would hide a violation, because under
// `todo` and `off` addon-a11y gives CI no output (Storybook docs, "Automate with CI").
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe, removeTreeSafe, resolveInside, sha256, toRepoPath, writeFileSafe } from '../../../core/safe-fs.js';
import type { Finding, RenderConfig } from '../../../core/types.js';
import { withHint } from '../../../check/hints.js';
import { renderedUnitId } from '../../../check/units.js';
import type { WebOptions } from '../options.js';
import { lineOf, lineStarts } from '../source/lines.js';
import type { Suppression } from '../source/suppressions.js';
import { isNode, parseScript, type Node, type ScriptComment } from '../source/templates/jsx.js';
import { binOf, resolveFromProject } from '../tools.js';
import type { GalleryEntry } from './gallery.js';
import { viewportFor } from './matrix.js';
import { newRun } from './run-folder.js';
import { afterError, ANSI, spawnRunner, tail } from './spawn-runner.js';

// ---- parsing ----

// A story or preview file: TSX first (stories are mostly TSX), TS for what only TS reads (`<T>x` casts).
function parseAny(text: string): { program: Node; comments: ScriptComment[] } {
  try {
    return parseScript(text, 'tsx');
  } catch (err) {
    try {
      return parseScript(text, 'ts');
    } catch {
      throw err;
    }
  }
}

// `x as T`, `x satisfies T`, `x!` and `(x)` are the node inside.
function unwrap(n: Node | null | undefined): Node | null {
  let cur: Node | null | undefined = n;
  while (cur && (cur.type === 'TSAsExpression' || cur.type === 'TSSatisfiesExpression' || cur.type === 'TSNonNullExpression' || cur.type === 'ParenthesizedExpression' || cur.type === 'TSTypeAssertion')) {
    cur = cur.expression as Node;
  }
  return cur ?? null;
}

const keyName = (p: Node): string | null => {
  if (p.type !== 'Property' || p.computed === true) return null;
  const k = p.key as Node;
  if (k.type === 'Identifier') return k.name as string;
  if (k.type === 'Literal' && typeof k.value === 'string') return k.value;
  return null;
};

function propsOf(obj: Node | null): Node[] {
  return obj !== null && obj.type === 'ObjectExpression' ? (obj.properties as Node[]).filter((p) => p.type === 'Property') : [];
}
const propOf = (obj: Node | null, name: string): Node | null => propsOf(obj).find((p) => keyName(p) === name) ?? null;
const valueOf = (p: Node | null): Node | null => (p === null ? null : unwrap(p.value as Node));

/** A string literal or a template literal without substitutions. */
function stringOf(n: Node | null): string | null {
  if (n === null) return null;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'TemplateLiteral' && (n.expressions as Node[]).length === 0) return (n.quasis as Node[])[0]?.value?.cooked ?? null;
  return null;
}
const isTrue = (n: Node | null): boolean => n !== null && n.type === 'Literal' && n.value === true;
const isFalse = (n: Node | null): boolean => n !== null && n.type === 'Literal' && n.value === false;

/** Every node below `n`, `n` first. */
function* nodes(n: unknown): Generator<Node> {
  if (Array.isArray(n)) {
    for (const x of n) yield* nodes(x);
  } else if (isNode(n)) {
    yield n;
    for (const [k, v] of Object.entries(n)) if (k !== 'parent' && typeof v === 'object' && v !== null) yield* nodes(v);
  }
}

// The objects a story or preview sets as `parameters`: `parameters: { … }`, `X.parameters = { … }`, and (a preview)
// `export const parameters = { … }`.
function* parametersObjects(root: Node): Generator<Node> {
  for (const n of nodes(root)) {
    let v: Node | null = null;
    if (n.type === 'Property' && keyName(n) === 'parameters') v = valueOf(n);
    else if (n.type === 'AssignmentExpression' && n.left?.type === 'MemberExpression' && n.left.computed !== true && n.left.property?.name === 'parameters') v = unwrap(n.right as Node);
    else if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && n.id.name === 'parameters') v = unwrap(n.init as Node);
    if (v !== null && v.type === 'ObjectExpression') yield v;
  }
}

// ---- story overrides ----

/** A `Suppression` that also names the story export it covers, the override's own line and its source text. */
export interface StoryOverride extends Suppression {
  exportName?: string; // absent for a file-level override (the meta, a helper object): it covers every story of the file
  line: number; // the override's line
  text: string; // the override as written, e.g. `test: 'todo'`
}

const REASON = /^\s*izzy-ds:[ \t]*(.*?)\s*$/;
/** The marker of a value the parser can't read, so it can't tell whether it hides a violation. */
export const UNANALYSABLE = 'storybook a11y unanalysable';

/**
 * The overrides that would hide an addon-a11y violation, in source order, each a `Suppression` that needs a reason:
 * - `a11y.test` `'todo'` or `'off'`, `a11y.disable: true`, a `config.rules` entry with `enabled: false` (one per rule) or
 *   with any setting besides `id` and `enabled`, `a11y.options`, `a11y.context`, any other `a11y` or `a11y.config` key,
 *   and `globals.a11y` (`manual`);
 * - `storybook a11y unanalysable: <what>` for a value that is not a plain literal where an override could hide: a
 *   `parameters`, `a11y`, `config`, `rules` or `globals` value that is an identifier, a call or a member; a spread or a
 *   computed key in them; an `a11y.test`, `disable`, rule `id` or `enabled` that is not a literal; a story that spreads,
 *   or is, an object that is no story of this file, or that a call other than CSF factories' `meta.story()` builds.
 * A story that spreads, or is, another story of the file (`{ ...Primary, args }`) inherits that story's overrides. One in a
 * story's declarator covers that story (from/to are the declarator's lines); one in `X.parameters = …` covers story X;
 * one anywhere else (the meta, a helper object) covers the whole file. The reason is spec §7.5's form for tools without
 * their own reason syntax: a `// izzy-ds: <reason>` comment within the override's lines, or alone on the line above.
 * With `preview`, an `a11y.options` that only sets `runOnly` to a list of tags is no override: the WCAG-level check
 * (`projectA11yTags`) reads it. Throws for text that isn't TSX or TS.
 */
export function storyA11yOverrides(text: string, opts: { preview?: boolean } = {}): StoryOverride[] {
  const { program, comments } = parseAny(text);
  const starts = lineStarts(text);
  const fileLines = starts.length;
  const lineAt = (offset: number) => lineOf(starts, offset);
  const lastLine = (n: Node) => lineAt(Math.max(n.start, n.end - 1));

  const reasons = new Map<number, { reason: string; alone: boolean }>();
  for (const c of comments) {
    if (c.type !== 'Line') continue;
    const m = REASON.exec(c.value);
    if (m === null || m[1] === '') continue;
    const line = lineAt(c.start);
    reasons.set(line, { reason: m[1]!, alone: text.slice(starts[line - 1]!, c.start).trim() === '' });
  }
  const reasonFor = (from: number, to: number): string | undefined => {
    for (let l = from; l <= to; l++) {
      const r = reasons.get(l);
      if (r !== undefined) return r.reason;
    }
    const above = reasons.get(from - 1);
    return above?.alone === true ? above.reason : undefined;
  };

  // the top-level declarations: which names are exported stories, and each one's initialiser
  const declared = new Map<string, Node | null>();
  const exported = new Set<string>();
  for (const statement of program.body as Node[]) {
    const isExport = statement.type === 'ExportNamedDeclaration';
    const decl = isExport ? (statement.declaration as Node | null) : statement;
    if (decl?.type === 'VariableDeclaration') {
      for (const d of decl.declarations as Node[]) {
        if (d.id?.type !== 'Identifier') continue;
        declared.set(d.id.name as string, unwrap(d.init as Node | null));
        if (isExport) exported.add(d.id.name as string);
      }
    } else if (decl?.type === 'FunctionDeclaration' && decl.id?.type === 'Identifier') {
      declared.set(decl.id.name as string, null);
      if (isExport) exported.add(decl.id.name as string);
    } else if (decl?.type === 'ClassDeclaration' && decl.id?.type === 'Identifier') {
      declared.set(decl.id.name as string, null);
    }
    if (isExport) {
      for (const s of (statement.specifiers as Node[] | undefined) ?? []) {
        const name = (s.exported as Node | undefined)?.name ?? (s.exported as Node | undefined)?.value;
        if (typeof name === 'string') exported.add(name);
      }
    }
  }
  for (const s of program.body as Node[]) {
    if (s.type !== 'ImportDeclaration') continue;
    for (const spec of s.specifiers as Node[]) if (spec.local?.type === 'Identifier') declared.set(spec.local.name as string, null);
  }

  type Where = { exportName: string | undefined; span: { from: number; to: number } };
  const fileWide: Where = { exportName: undefined, span: { from: 1, to: fileLines } };
  const own = new Map<string, StoryOverride[]>(); // per exported story, before inheritance
  const inherits = new Map<string, Set<string>>(); // story -> the stories it spreads or is
  const fileLevel: StoryOverride[] = [];

  const add = (w: Where, marker: string, rules: '*' | string[], at: Node) => {
    const line = lineAt(at.start);
    const reason = reasonFor(line, lastLine(at));
    const o: StoryOverride = { marker, rules, ...w.span, ...(w.exportName === undefined ? {} : { exportName: w.exportName }), line, text: text.slice(at.start, at.end), ...(reason === undefined ? {} : { reason }) };
    if (w.exportName === undefined) fileLevel.push(o);
    else own.set(w.exportName, [...(own.get(w.exportName) ?? []), o]);
  };
  const opaque = (w: Where, what: string, at: Node) => add(w, `${UNANALYSABLE}: ${what}`, '*', at);
  const isObj = (n: Node | null): n is Node & { type: 'ObjectExpression' } => n !== null && n.type === 'ObjectExpression';
  const isBool = (n: Node | null) => isTrue(n) || isFalse(n);
  // A string key, a literal computed key (`['a11y']`) included; null for a key that is computed from a value.
  const keyOf = (p: Node): string | null => {
    if (p.computed === true) return stringOf(unwrap(p.key as Node));
    return keyName(p);
  };
  // each property of a literal object, a spread or a computed key from a value reported as unanalysable
  const members = (w: Where, obj: Node, where: string): { key: string; prop: Node }[] => {
    const out: { key: string; prop: Node }[] = [];
    for (const p of obj.properties as Node[]) {
      if (p.type !== 'Property') {
        opaque(w, `a spread in ${where}`, p);
        continue;
      }
      const key = keyOf(p);
      if (key === null) opaque(w, `a computed key in ${where}`, p);
      else out.push({ key, prop: p });
    }
    return out;
  };

  const rulesOf = (w: Where, v: Node | null, at: Node) => {
    if (v === null || v.type !== 'ArrayExpression') return opaque(w, 'a11y.config.rules is not a literal list', at);
    for (const el of v.elements as (Node | null)[]) {
      if (el === null) continue;
      const rule = unwrap(el);
      if (rule === null || el.type === 'SpreadElement' || !isObj(rule)) {
        opaque(w, 'an a11y.config.rules entry is not a literal object', el);
        continue;
      }
      const m = members(w, rule, 'an a11y.config.rules entry');
      const id = m.find((x) => x.key === 'id');
      const idValue = id === undefined ? null : stringOf(valueOf(id.prop));
      if (idValue === null) {
        opaque(w, 'an a11y.config.rules entry has no literal id', rule);
        continue;
      }
      const enabled = m.find((x) => x.key === 'enabled');
      const enabledValue = enabled === undefined ? null : valueOf(enabled.prop);
      if (enabled !== undefined && !isBool(enabledValue)) opaque(w, `a11y rule ${idValue}'s enabled is not a literal`, enabled.prop);
      else if (enabled !== undefined && isFalse(enabledValue)) add(w, `storybook a11y rule ${idValue} disabled`, [idValue], rule);
      else if (m.some((x) => x.key !== 'id' && x.key !== 'enabled')) add(w, `storybook a11y rule ${idValue} configured`, [idValue], rule);
    }
  };
  const configOf = (w: Where, v: Node | null, at: Node) => {
    if (!isObj(v)) return opaque(w, 'a11y.config is not a literal object', at);
    for (const { key, prop } of members(w, v, 'a11y.config')) {
      if (key === 'rules') rulesOf(w, valueOf(prop), prop);
      else add(w, `storybook a11y.config.${key}`, '*', prop);
    }
  };
  // `{ runOnly: [tags] }` or `{ runOnly: { type: 'tag', values: [tags] } }`, and nothing else
  const tagsOnly = (v: Node | null): boolean => {
    if (!isObj(v) || (v.properties as Node[]).length !== 1) return false;
    const p = (v.properties as Node[])[0]!;
    return p.type === 'Property' && keyOf(p) === 'runOnly' && runOnlyTags(valueOf(p)) !== null;
  };
  const a11yOf = (w: Where, v: Node | null, at: Node) => {
    if (!isObj(v)) return opaque(w, 'parameters.a11y is not a literal object', at);
    for (const { key, prop } of members(w, v, 'parameters.a11y')) {
      const value = valueOf(prop);
      if (key === 'test') {
        const mode = stringOf(value);
        if (mode === null) opaque(w, 'a11y.test is not a literal', prop);
        else if (mode === 'todo' || mode === 'off') add(w, `storybook a11y.test ${mode}`, '*', prop);
      } else if (key === 'disable') {
        if (!isBool(value)) opaque(w, 'a11y.disable is not a literal', prop);
        else if (isTrue(value)) add(w, 'storybook a11y.disable', '*', prop);
      } else if (key === 'config') configOf(w, value, prop);
      else if (key === 'options' && opts.preview === true && tagsOnly(value)) continue;
      else add(w, `storybook a11y.${key}`, '*', prop);
    }
  };
  const parametersOf = (w: Where, v: Node | null, at: Node) => {
    if (!isObj(v)) return opaque(w, 'parameters is not a literal object', at);
    for (const { key, prop } of members(w, v, 'parameters')) if (key === 'a11y') a11yOf(w, valueOf(prop), prop);
  };
  const globalsOf = (w: Where, v: Node | null, at: Node) => {
    if (!isObj(v)) return opaque(w, 'globals is not a literal object', at);
    for (const { key, prop } of members(w, v, 'globals')) if (key === 'a11y') add(w, 'storybook globals.a11y', '*', prop);
  };

  // A story's own object (CSF 3), CSF factories' `meta.story({ … })`, or another story by name.
  // `spreadsOnly`: a local helper object a story spreads, whose parameters the file-level walk already reports
  const storyOf = (w: Where & { exportName: string }, init: Node | null, at: Node, spreadsOnly = false, seen = new Set<Node>()) => {
    if (init === null || seen.has(init)) return;
    seen.add(init);
    if (init.type === 'Identifier') {
      if (exported.has(init.name as string)) inherits.set(w.exportName, new Set([...(inherits.get(w.exportName) ?? []), init.name as string]));
      else if (!declared.has(init.name as string) || declared.get(init.name as string) === null) opaque(w, `the story is ${init.name as string}, which this file doesn't declare`, at);
      else storyOf(w, declared.get(init.name as string)!, at, true, seen);
      return;
    }
    if (init.type === 'CallExpression') {
      const callee = unwrap(init.callee as Node);
      const factory = callee?.type === 'MemberExpression' && callee.computed !== true && (callee.property as Node)?.name === 'story';
      if (!factory) return opaque(w, 'the story is built by a call', at);
      for (const arg of init.arguments as Node[]) {
        const a = unwrap(arg);
        if (isObj(a)) storyOf(w, a, at, spreadsOnly, seen);
        else opaque(w, "a meta.story() argument is not a literal object", arg);
      }
      return;
    }
    if (!isObj(init)) return; // a CSF 2 function: its parameters come by assignment
    for (const p of init.properties as Node[]) {
      if (p.type === 'SpreadElement') {
        const arg = unwrap(p.argument as Node);
        if (arg?.type === 'Identifier' && exported.has(arg.name as string)) {
          inherits.set(w.exportName, new Set([...(inherits.get(w.exportName) ?? []), arg.name as string]));
        } else if (arg?.type === 'Identifier' && declared.get(arg.name as string)?.type === 'ObjectExpression') {
          storyOf(w, declared.get(arg.name as string)!, p, true, seen);
        } else opaque(w, 'the story spreads an object this file does not declare', p);
        continue;
      }
      if (p.type !== 'Property') continue;
      const key = keyOf(p);
      if (key === null) opaque(w, 'a computed key in the story', p);
      else if (spreadsOnly) continue;
      else if (key === 'parameters') parametersOf(w, valueOf(p), p);
      else if (key === 'globals') globalsOf(w, valueOf(p), p);
    }
  };

  // `X.parameters = …`, `X.parameters.a11y = …`, `X.globals = …`, and anything deeper
  const assignment = (n: Node) => {
    const chain: string[] = [];
    let cur: Node | null = n.left as Node;
    while (cur?.type === 'MemberExpression') {
      const prop = cur.computed === true ? stringOf(unwrap(cur.property as Node)) : (cur.property as Node)?.name as string | undefined;
      chain.unshift(prop ?? '\0computed');
      cur = unwrap(cur.object as Node);
    }
    const i = chain.findIndex((k) => k === 'parameters' || k === 'globals' || k === '\0computed');
    if (i === -1) return;
    const story = i === 0 && cur?.type === 'Identifier' && exported.has(cur.name as string) ? cur.name as string : undefined;
    const w: Where = story === undefined ? fileWide : { exportName: story, span: { from: lineAt(n.start), to: lastLine(n) } };
    const right = unwrap(n.right as Node);
    const path = chain.slice(i).join('.');
    if (path === 'parameters') parametersOf(w, right, n);
    else if (path === 'parameters.a11y') a11yOf(w, right, n);
    else if (path === 'globals') globalsOf(w, right, n);
    else if (chain[i] === 'parameters' || chain[i] === 'globals') {
      if (path.startsWith('parameters.a11y.') || path === 'globals.a11y' || path.startsWith('globals.a11y.') || chain.includes('\0computed')) {
        opaque(w, `an assignment to ${path.replace('\0computed', '[…]')}`, n);
      }
    } else opaque(w, 'an assignment through a computed key', n);
  };

  // `export default meta`: the meta is that declaration
  const metaStatement = (program.body as Node[]).find((s) => s.type === 'ExportDefaultDeclaration');
  const metaName = unwrap(metaStatement?.declaration as Node | null)?.type === 'Identifier' ? unwrap(metaStatement!.declaration as Node)!.name as string : undefined;
  const spans = new Map<string, { from: number; to: number }>();
  const walk = (n: Node) => {
    for (const x of nodes(n)) {
      if (x.type === 'AssignmentExpression' && x.left?.type === 'MemberExpression') assignment(x);
      else if (x.type === 'Property' && keyOf(x) === 'parameters') parametersOf(fileWide, valueOf(x), x);
      else if (x.type === 'Property' && keyOf(x) === 'globals') globalsOf(fileWide, valueOf(x), x);
    }
  };

  for (const statement of program.body as Node[]) {
    const decl = statement.type === 'ExportNamedDeclaration' ? (statement.declaration as Node | null) : null;
    if (decl?.type === 'VariableDeclaration') {
      for (const d of decl.declarations as Node[]) {
        if (d.id?.type !== 'Identifier') continue;
        const w = { exportName: d.id.name as string, span: { from: lineAt(d.start), to: lastLine(d) } };
        spans.set(w.exportName, w.span);
        storyOf(w, unwrap(d.init as Node | null), d);
      }
      continue;
    }
    if (decl?.type === 'FunctionDeclaration' && decl.id?.type === 'Identifier') {
      spans.set(decl.id.name as string, { from: lineAt(decl.start), to: lastLine(decl) });
      continue;
    }
    if (statement.type === 'VariableDeclaration' && metaName !== undefined) {
      for (const d of statement.declarations as Node[]) {
        if (d.id?.type === 'Identifier' && d.id.name === metaName) storyOf({ exportName: '\0meta', span: fileWide.span }, unwrap(d.init as Node | null), d);
        else walk(d);
      }
      continue;
    }
    if (statement.type === 'ExportDefaultDeclaration') {
      const meta = unwrap(statement.declaration as Node);
      if (meta?.type === 'Identifier') continue; // `export default meta`: its declaration is read below
      // the meta covers the file; read as a story's object, with the file as its scope (`preview.meta({ … })`,
      // `definePreview({ … })`: the object arguments)
      const w = { exportName: '\0meta', span: fileWide.span };
      if (isObj(meta)) storyOf(w, meta, statement);
      else if (meta?.type === 'CallExpression') for (const a of meta.arguments as Node[]) (isObj(unwrap(a)) ? storyOf(w, unwrap(a), a) : walk(a));
      else if (meta !== null) walk(meta);
      continue;
    }
    // anything else: its parameters and globals, wherever they are, and every assignment to them
    walk(statement);
  }
  // the meta's overrides cover the file
  for (const o of own.get('\0meta') ?? []) {
    const { exportName: _drop, ...rest } = o;
    void _drop;
    fileLevel.push({ ...rest, from: 1, to: fileLines });
  }
  own.delete('\0meta');

  // a story that spreads or is another story inherits its overrides, with its own export name and span
  const resolved = (name: string, seen: Set<string>): StoryOverride[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    const mine = own.get(name) ?? [];
    const inherited = [...(inherits.get(name) ?? [])].flatMap((other) => resolved(other, seen));
    return [...mine, ...inherited];
  };
  const out: StoryOverride[] = [...fileLevel];
  for (const name of new Set([...own.keys(), ...inherits.keys()])) {
    const span = spans.get(name);
    for (const o of resolved(name, new Set())) {
      out.push(o.exportName === name ? o : { ...o, exportName: name, ...(span === undefined ? {} : { from: span.from, to: span.to }) });
    }
  }
  return out.sort((a, b) => a.line - b.line || (a.exportName ?? '').localeCompare(b.exportName ?? ''));
}

/**
 * The tags of an axe `runOnly` written as a literal: `['wcag2a', …]`, `{ type: 'tag', values: [...] }` (or `'tags'`).
 * Null for anything else (rules, a value the parser can't read).
 */
function runOnlyTags(v: Node | null): string[] | null {
  const list = (a: Node | null): string[] | null => {
    if (a === null || a.type !== 'ArrayExpression') return null;
    const out: string[] = [];
    for (const el of a.elements as (Node | null)[]) {
      const s = stringOf(unwrap(el));
      if (s === null) return null;
      out.push(s);
    }
    return out;
  };
  if (v === null) return null;
  if (v.type === 'ArrayExpression') return list(v);
  const single = stringOf(v);
  if (single !== null) return [single];
  if (v.type !== 'ObjectExpression') return null;
  const type = stringOf(valueOf(propOf(v, 'type')));
  if (type !== 'tag' && type !== 'tags') return null;
  return list(valueOf(propOf(v, 'values')));
}

/**
 * Whether `.storybook/preview.*` sets `parameters.a11y.test = 'error'`, so addon-a11y violations fail the Vitest run: the
 * project-wide parameters, with `a11y.disable` not true. Text that doesn't parse is not enforcing anything.
 */
export function projectA11yEnforced(previewText: string): boolean {
  let program: Node;
  try {
    program = parseAny(previewText).program;
  } catch {
    return false;
  }
  for (const parameters of parametersObjects(program)) {
    const a11y = valueOf(propOf(parameters, 'a11y'));
    if (a11y === null || a11y.type !== 'ObjectExpression') continue;
    if (stringOf(valueOf(propOf(a11y, 'test'))) === 'error' && !isTrue(valueOf(propOf(a11y, 'disable')))) return true;
  }
  return false;
}

// ---- the generated Vitest config ----

export interface StorybookVitestInput {
  root: string; // absolute <root>/<packageDir>: the config's `root`
  configDir: string; // absolute
  project: string;
  config: RenderConfig;
  viewport: { width: number; height: number };
  modules: { storybookTest: string; playwright: string }; // absolute paths from resolveFromProject(<packageDir>, …)
  // The project's own Vite config (absolute), when it has one: the project extends it, as Storybook's Vitest recipe has it
  // extend the app's, so the framework plugin the project adds (React's, with the dependencies it pre-bundles) applies.
  viteConfig?: string;
}

/**
 * The Vitest config of one rendering: a plain `export default` (no `defineConfig`, so nothing to resolve by name) with one
 * browser-mode project that runs Storybook's stories as tests in Playwright's Chromium, the four globals pinned
 * (`initialGlobals`). The config sits at the repo root, where no tool is installed, so it imports the plugin and the
 * provider by the absolute paths in `modules`.
 */
export function storybookVitestConfig(input: StorybookVitestInput): string {
  const q = (s: string) => JSON.stringify(s);
  const { config, viewport } = input;
  return [
    '// generated by izzy-ds (the rendered stage); rewritten on every run',
    `import { storybookTest } from ${q(input.modules.storybookTest)};`,
    `import { playwright } from ${q(input.modules.playwright)};`,
    '',
    'export default {',
    `  root: ${q(input.root)},`,
    '  test: {',
    '    projects: [',
    '      {',
    ...(input.viteConfig === undefined ? [] : [`        extends: ${q(input.viteConfig)},`]),
    '        plugins: [',
    '          storybookTest({',
    `            configDir: ${q(input.configDir)},`,
    `            initialGlobals: { izzyBrand: ${q(config.brand)}, izzyTheme: ${q(config.appearance)}, izzyDir: ${q(config.direction)}, locale: ${q(config.locale)} },`,
    '          }),',
    '        ],',
    '        test: {',
    `          name: ${q(input.project)},`,
    `          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium', viewport: { width: ${viewport.width}, height: ${viewport.height} } }] },`,
    '        },',
    '      },',
    '    ],',
    '  },',
    '};',
    '',
  ].join('\n');
}

// ---- Vitest's report ----

/** A story of Storybook's `index.json`: where it is written, what Vitest calls it, and its tags. */
export interface StoryIndexEntry {
  id: string;
  name: string;
  importPath: string; // './src/components/Button.stories.tsx', relative to the package directory
  exportName?: string;
  tags?: string[];
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The stories of a Storybook v5 `index.json`. */
export function storyIndex(index: unknown): StoryIndexEntry[] {
  if (!isObject(index) || index.v !== 5 || !isObject(index.entries)) throw new Error('Storybook index.json: expected { v: 5, entries }');
  const out: StoryIndexEntry[] = [];
  for (const e of Object.values(index.entries)) {
    if (!isObject(e) || e.type !== 'story') continue;
    if (typeof e.id !== 'string' || typeof e.name !== 'string' || typeof e.importPath !== 'string') {
      throw new Error(`Storybook index.json: a story entry has no id, name and importPath: ${JSON.stringify(e)}`);
    }
    const tags = Array.isArray(e.tags) ? e.tags.filter((t): t is string => typeof t === 'string') : undefined;
    out.push({ id: e.id, name: e.name, importPath: e.importPath, ...(typeof e.exportName === 'string' ? { exportName: e.exportName } : {}), ...(tags === undefined ? {} : { tags }) });
  }
  return out;
}

// addon-a11y's failure message is vitest-axe's toHaveNoViolations (bundled in the installed addon's matchers chunk): the
// matcher hint, then a block per violation and node, `Expected the HTML found at $('<target>') to have no violations:`,
// the node's HTML in grey, `Received:`, the violation `"<help> (<rule id>)"` as pretty-format quotes a string, in red,
// the fix summary in yellow and, when axe gives one, the help URL in blue. Blocks of one violation are joined by a blank
// line, violations by a line of eight U+2500. chalk wraps every line of a coloured text in its own codes, so a coloured
// field is lines that each open and close its colour: text in the HTML is never read as a header or a violation.
const MATCHER_HINT = 'expect(received).toHaveNoViolations(expected)';
const painted = (code: number): string => `\\u001b\\[${code}m[^\\u001b]*\\u001b\\[39m(?:\\r?\\n\\u001b\\[${code}m[^\\u001b]*\\u001b\\[39m)*`;
const MATCHER_BLOCK = new RegExp(
  `Expected the HTML found at \\$\\('([^]+?)'\\) to have no violations:\\n\\n${painted(90)}\\n\\nReceived:\\n\\n(${painted(31)})\\n\\n` +
  `${painted(33)}\\n\\n(?:You can find more information on this issue here: \\n${painted(34)})?`, 'y');
const BLOCK_BREAK = /\n\n(?:\u2500{8}\n\n)?(?=Expected the HTML found at )/y;
// pretty-format's quoted string: `"` and `\` escaped; the rule id is the last parenthesised word
const RECEIVED = /^"((?:[^"\\]|\\["\\])*)"$/;
const HELP_AND_RULE = /^([^]+) \(([^()\s]+)\)$/;

/** One line a failed story test reports: a violation (its axe rule and element), or a failure the kit can't read as one. */
export interface FailureLine {
  text: string;
  rule?: string; // the axe rule id of a violation
  element?: string; // the element's target, as the message names it
}

const uncoloured = (text: string): string => text.replace(ANSI, '');
/** A message without colour codes and without the stack Vitest appends to it. */
const withoutStack = (message: string): string =>
  uncoloured(message).split('\n').filter((l) => !/^\s+at /.test(l)).join('\n').trim();

/** Every block of a matcher failure, or null when any part of the message isn't one (then nothing in it is trusted). */
function matcherBlocks(message: string): FailureLine[] | null {
  const hintEnd = message.indexOf('\n\n');
  if (hintEnd === -1 || uncoloured(message.slice(0, hintEnd)).trim().replace(/^\w*Error: /, '') !== MATCHER_HINT) return null;
  const blocks: FailureLine[] = [];
  let at = hintEnd + 2;
  for (;;) {
    MATCHER_BLOCK.lastIndex = at;
    const m = MATCHER_BLOCK.exec(message);
    if (m === null) return null;
    const received = RECEIVED.exec(uncoloured(m[2]!));
    const parts = received === null ? null : HELP_AND_RULE.exec(received[1]!.replace(/\\(["\\])/g, '$1'));
    if (parts === null) return null;
    blocks.push({ text: `${parts[1]!} (${parts[2]!})`, rule: parts[2]!, element: m[1]! });
    at = MATCHER_BLOCK.lastIndex;
    BLOCK_BREAK.lastIndex = at;
    if (BLOCK_BREAK.exec(message) === null) break;
    at = BLOCK_BREAK.lastIndex;
  }
  // what follows the last block is only blank lines and Vitest's stack
  return message.slice(at).split('\n').every((l) => l.trim() === '' || /^\s+at /.test(l)) ? blocks : null;
}

/**
 * What a failed story test reports, each failure message read on its own. A message that is addon-a11y's matcher
 * failure, read completely, gives a line per violation and element, its rule and target the finding's identity (design
 * 7.5), so each rule at each element is listed once. Every other message (an error beside it, such as a throwing
 * afterEach, or a matcher message with one block the kit can't read) gives one line with its full text and no rule:
 * the story's generic finding, which names no element and so can't be accepted, so a failure is never dropped or hidden
 * behind an accepted violation.
 */
export function failureLines(failureMessages: string[]): FailureLine[] {
  const violations = new Map<string, FailureLine>();
  const other: string[] = [];
  for (const message of failureMessages) {
    const blocks = matcherBlocks(message);
    if (blocks === null) {
      const text = withoutStack(message);
      if (text !== '') other.push(text);
      continue;
    }
    for (const b of blocks) {
      const key = JSON.stringify([b.rule, b.element]);
      if (!violations.has(key)) violations.set(key, b);
    }
  }
  const lines = [...violations.values()];
  if (other.length > 0 || lines.length === 0) lines.push({ text: other.length > 0 ? [...new Set(other)].join('\n\n') : 'the story test failed' });
  return lines;
}

/** What one Vitest run says of the stories: the failed ones with `failureLines`, the ones it checked, and any other status. */
export interface StoryRuns {
  failed: Map<string, FailureLine[]>;
  ran: Set<string>; // passed or failed: addon-a11y checked the story
  other: Map<string, string>; // skipped, pending, todo, disabled: no check ran
}

const firstLine = (m: unknown) => (typeof m === 'string' && m !== '' ? m.replace(ANSI, '').split('\n')[0]! : 'no message');

/**
 * The stories Vitest's JSON report says failed, with `failureLines` of each, and the ids of every story it checked: a
 * story counts as checked only when its test `passed` or `failed`. A story is the one named by the result's
 * `meta.storyId`, else by the file's import path and the test's title. Throws for a report it can't trust: not a Vitest
 * JSON report, a file that failed (to load, or in a hook) with no story test failing in it, a failed test that names no
 * story of the index, or a run that failed (`exitCode` 1, `success: false`, failed suites or tests) with no story test
 * failing to explain it.
 */
export function failedStories(report: unknown, index: StoryIndexEntry[], dir: string, exitCode?: number | null): StoryRuns {
  if (!isObject(report) || !Array.isArray(report.testResults)) throw new Error("not a Vitest JSON report (no 'testResults')");
  const byId = new Map(index.map((e) => [e.id, e]));
  const byPath = new Map(index.map((e) => [`${path.resolve(dir, e.importPath)}\0${e.name}`, e]));
  const failed = new Map<string, FailureLine[]>();
  const ran = new Set<string>();
  const other = new Map<string, string>();
  let failedTests = 0;
  for (const file of report.testResults as unknown[]) {
    if (!isObject(file)) continue;
    const name = typeof file.name === 'string' ? file.name : '(unnamed file)';
    const assertions = Array.isArray(file.assertionResults) ? (file.assertionResults as unknown[]) : [];
    if (file.status === 'failed' && assertions.length === 0) throw new Error(`${name} failed before any story test ran: ${firstLine(file.message)}`);
    let failedHere = 0;
    for (const a of assertions) {
      if (!isObject(a)) continue;
      const meta = isObject(a.meta) ? a.meta : {};
      const story = (typeof meta.storyId === 'string' ? byId.get(meta.storyId) : undefined) ??
        (typeof a.title === 'string' ? byPath.get(`${name}\0${a.title}`) : undefined);
      if (a.status === 'failed') failedHere++;
      if (story === undefined) {
        if (a.status === 'failed') throw new Error(`Vitest reports a failed test ${JSON.stringify(a.title)} in ${name} that is no story of Storybook's index.json`);
        continue;
      }
      if (a.status === 'passed' || a.status === 'failed') {
        ran.add(story.id);
        other.delete(story.id);
      } else if (!ran.has(story.id)) other.set(story.id, typeof a.status === 'string' ? a.status : 'without a status');
      if (a.status === 'failed') failed.set(story.id, failureLines(Array.isArray(a.failureMessages) ? (a.failureMessages as string[]) : []));
    }
    if (file.status === 'failed' && failedHere === 0) throw new Error(`${name} failed, but none of its story tests did: ${firstLine(file.message)}`);
    failedTests += failedHere;
  }
  if (failedTests === 0) {
    const why = [
      ...(exitCode === 1 ? ['it exited with 1'] : []),
      ...(report.success === false ? ['its report says success: false'] : []),
      ...(typeof report.numFailedTestSuites === 'number' && report.numFailedTestSuites > 0 ? [`${report.numFailedTestSuites} suites failed`] : []),
      ...(typeof report.numFailedTests === 'number' && report.numFailedTests > 0 ? [`${report.numFailedTests} tests failed`] : []),
    ];
    if (why.length > 0) throw new Error(`the run failed (${why.join(', ')}), but no story test failed to explain it`);
  }
  return { failed, ran, other };
}

// ---- the findings of one run ----

/** A component unit's part of the Storybook pass: its findings, or why the pass can't say (an error). */
export type StoryA11yResult = { findings: Finding[] } | { error: string };

export interface StoryRunInput {
  stories: { entry: GalleryEntry; story: StoryIndexEntry }[];
  result: StoryRuns;
  overrides: ReadonlyMap<string, StoryOverride[]>; // by the story's importPath
  preview: { file: string; overrides: StoryOverride[] } | null; // the preview's own overrides cover every story
  config: RenderConfig;
  fileOf: (story: StoryIndexEntry) => string; // the story file, repo-relative
  why: string; // the run, for messages
}

/** The unit id of a story in one rendering. */
const storyUnitId = (entry: GalleryEntry, config: RenderConfig) => renderedUnitId('web', entry.component, entry.state, config);

/**
 * Each story's unit in one Vitest run: `web/storybook-a11y/<axe rule>` for each violation at each element addon-a11y
 * names in a story whose test failed (`web/storybook-a11y` for a failure that names no violation), and
 * `web/storybook-a11y-override` for each override that covers it (its file's, by export name; every one of the file when
 * the index gives no export name; and the preview's). A story Vitest didn't check (no result, or a status other than
 * passed and failed) is that unit's error, naming its tags. Throws when two stories map to one unit: neither may hide the
 * other's findings.
 */
export function storyUnits(input: StoryRunInput): Map<string, StoryA11yResult> {
  const { config, result } = input;
  const out = new Map<string, StoryA11yResult>();
  const from = new Map<string, string>();
  for (const { entry, story } of input.stories) {
    const id = storyUnitId(entry, config);
    const before = from.get(id);
    if (before !== undefined) throw new Error(`stories ${before} and ${story.id} both map to unit ${id}; give one another title or export name`);
    from.set(id, story.id);
    if (!result.ran.has(story.id)) {
      const status = result.other.get(story.id);
      const tags = story.tags ?? [];
      const hint = status !== undefined ? `Vitest reports it ${status}, so addon-a11y didn't check it`
        : withHint(tags.length === 0 ? 'index.json gives it no tags' : `its tags are ${tags.join(', ')}`, tags.includes('test') ? '' : "addon-vitest runs only stories tagged 'test' (a '!test' tag excludes one)");
      out.set(id, { error: `${input.why} has no result for story ${story.id}: ${hint}` });
      continue;
    }
    const render = (): NonNullable<Finding['render']> => ({ component: entry.component, state: entry.state, config });
    const findings: Finding[] = [];
    for (const line of result.failed.get(story.id) ?? []) {
      findings.push({
        rule: line.rule === undefined ? 'web/storybook-a11y' : `web/storybook-a11y/${line.rule}`, scope: 'web', stage: 'rendered',
        file: input.fileOf(story), snippet: line.text, render: { ...render(), ...(line.element === undefined ? {} : { element: line.element }) },
        message: `addon-a11y reports a violation in this story, with parameters.a11y.test set to 'error': ${line.text}`,
      });
    }
    const covering = [
      ...(input.overrides.get(story.importPath) ?? []).filter((o) => o.exportName === undefined || story.exportName === undefined || o.exportName === story.exportName)
        .map((o) => ({ o, file: input.fileOf(story) })),
      ...(input.preview?.overrides ?? []).map((o) => ({ o, file: input.preview!.file })),
    ];
    for (const { o, file } of covering) {
      findings.push({
        rule: 'web/storybook-a11y-override', scope: 'web', stage: 'rendered', file, line: o.line, snippet: o.text, render: render(),
        message: `${o.marker}: this override can keep addon-a11y's violations out of CI, so it needs a reason (a \`// izzy-ds: <reason>\` comment within it or on the line above)`,
        suppression: { marker: o.marker, ...(o.reason === undefined ? {} : { reason: o.reason }) },
      });
    }
    out.set(id, { findings });
  }
  return out;
}

// ---- the WCAG level ----

/**
 * The axe tags `.storybook/preview.*` has addon-a11y run: the tags of `parameters.a11y.options.runOnly` as a literal,
 * `'default'` without a `runOnly` (axe's default rules), or null when the parser can't tell (a value that isn't a plain
 * literal, a `runOnly` of rules).
 */
export function projectA11yTags(previewText: string): string[] | 'default' | null {
  let program: Node;
  try {
    program = parseAny(previewText).program;
  } catch {
    return null;
  }
  for (const parameters of parametersObjects(program)) {
    const a11yProp = propOf(parameters, 'a11y');
    if (a11yProp === null) continue;
    const a11y = valueOf(a11yProp);
    if (a11y === null || a11y.type !== 'ObjectExpression') return null;
    const options = propOf(a11y, 'options');
    if (options === null) return (a11y.properties as Node[]).some((p) => p.type !== 'Property') ? null : 'default';
    const o = valueOf(options);
    if (o === null || o.type !== 'ObjectExpression' || (o.properties as Node[]).some((p) => p.type !== 'Property')) return null;
    const runOnly = propOf(o, 'runOnly');
    return runOnly === null ? 'default' : runOnlyTags(valueOf(runOnly));
  }
  return 'default';
}

/**
 * The plan's WCAG tags addon-a11y doesn't run, given the preview's `projectA11yTags` and the tags axe's default rules
 * cover: the missing ones, or null when the preview can't tell.
 */
export function uncheckedTags(tags: string[] | 'default' | null, planTags: readonly string[], axeDefault: readonly string[]): string[] | null {
  if (tags === null) return null;
  const covered = new Set(tags === 'default' ? axeDefault : tags);
  return planTags.filter((t) => !covered.has(t));
}

// ---- the run ----

const RUN_TIMEOUT_MS = 600_000; // one rendering's Vitest run
const PASS_TIMEOUT_MS = 1_800_000; // the whole pass, every rendering's run together
const RUN_GRACE_MS = 10_000; // Vitest closes its browser on SIGTERM; SIGKILL after this
const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cts', 'vite.config.cjs'];

const safePart = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
/** A file-name-safe key for one rendering, unique through the hash of its five parts. */
function configKey(c: RenderConfig): string {
  const parts = [c.brand, c.appearance, c.direction, c.textSize, c.locale];
  return `${parts.map(safePart).join('-')}-${sha256(parts.join('\0')).slice('sha256:'.length, 'sha256:'.length + 8)}`;
}
// An absolute path as an `import` specifier: the path itself on POSIX, a file URL where a drive letter would not parse.
const specifier = (abs: string) => (path.sep === '/' ? abs : pathToFileURL(abs).href);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function existingFile(dir: string, names: string[]): Promise<string | null> {
  for (const name of names) {
    try {
      await readTextSafe(dir, name);
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return null;
}

const PREVIEWS = ['preview.tsx', 'preview.ts', 'preview.jsx', 'preview.js', 'preview.mts', 'preview.mjs', 'preview.cts', 'preview.cjs'];

/**
 * Whether the project's `.storybook/preview.*` sets `parameters.a11y.test = 'error'` (`projectA11yEnforced`), with the
 * file it read and its text. With none, addon-a11y violations never reach CI, and the Vitest run is skipped (spec §7.2).
 */
export async function previewEnforcesA11y(packageDir: string, configDir: string): Promise<{ enforced: boolean; file: string | null; text?: string }> {
  const found = await existingFile(packageDir, PREVIEWS.map((n) => `${configDir}/${n}`));
  if (found === null) return { enforced: false, file: null };
  const text = await readTextSafe(packageDir, found);
  return { enforced: projectA11yEnforced(text), file: found, text };
}

/**
 * A story file of index.json (`importPath`, relative to the package directory, `./` and `../` included) as a path relative
 * to the repo root, where it must be: a monorepo's stories may sit outside the package directory.
 */
export async function storyFile(root: string, dir: string, importPath: string): Promise<string> {
  const rel = toRepoPath(root, path.resolve(dir, importPath));
  await resolveInside(root, rel);
  return rel;
}

export interface StorybookA11yOptions {
  limits?: { runMs: number; passMs: number }; // tests only
}

/**
 * Runs Storybook's Vitest plugin once per rendering and reports, keyed by component unit id, each story's `storyUnits`.
 * A run that fails (doesn't start, times out, writes no report or one it can't trust), or one the pass's shared deadline
 * leaves no time for, is the error of each of its units. Throws (the caller's `web:rendered:storybook-a11y` error unit)
 * for what stops every run: a missing tool or index, a story file it can't read.
 *
 * There is no run under forced colours, as for a states page: axe reads the author's colours, not what is painted under
 * forced colours, and without its colour rules such a run would only repeat what these runs judge (PR #60).
 */
export async function runStorybookA11y(
  ctx: AdapterContext<WebOptions>, configs: RenderConfig[], entries: GalleryEntry[], opts: StorybookA11yOptions = {},
): Promise<Map<string, StoryA11yResult>> {
  const gallery = ctx.options.rendered?.gallery;
  if (gallery === undefined || gallery.kind !== 'storybook') throw new Error('the Storybook accessibility run needs a storybook gallery');
  const { runMs, passMs } = opts.limits ?? { runMs: RUN_TIMEOUT_MS, passMs: PASS_TIMEOUT_MS };
  const deadline = performance.now() + passMs; // by a clock that nobody sets
  const dir = await resolveInside(ctx.root, ctx.config.packageDir);
  const configDir = await resolveInside(dir, gallery.configDir);
  const index = storyIndex(JSON.parse(await readTextSafe(dir, `${gallery.staticDir}/index.json`)) as unknown);
  const byId = new Map(index.map((e) => [e.id, e]));
  const stories = entries.flatMap((entry) => {
    if (entry.storyId === undefined) return [];
    const story = byId.get(entry.storyId);
    if (story === undefined) throw new Error(`Storybook's index.json has no story ${entry.storyId}`);
    return [{ entry, story }];
  });
  const out = new Map<string, StoryA11yResult>();
  if (stories.length === 0 || configs.length === 0) return out;

  const modules = {
    storybookTest: specifier(resolveFromProject(dir, '@storybook/addon-vitest/vitest-plugin', ctx.root)),
    playwright: specifier(resolveFromProject(dir, '@vitest/browser-playwright', ctx.root)),
  };
  const vitest = await binOf(dir, 'vitest', undefined, ctx.root);
  const viteConfig = await existingFile(dir, VITE_CONFIGS);
  const viteConfigPath = viteConfig === null ? undefined : await resolveInside(dir, viteConfig);
  const files = new Map<string, string>(); // importPath -> repo-relative
  const overrides = new Map<string, StoryOverride[]>();
  for (const importPath of new Set(stories.map((s) => s.story.importPath))) {
    const file = await storyFile(ctx.root, dir, importPath);
    files.set(importPath, file);
    overrides.set(importPath, storyA11yOverrides(await readTextSafe(ctx.root, file)));
  }
  const fileOf = (story: StoryIndexEntry) => files.get(story.importPath)!;
  const previewFound = await previewEnforcesA11y(dir, gallery.configDir);
  const preview = previewFound.file === null || previewFound.text === undefined ? null
    : { file: toRepoPath(ctx.root, path.join(dir, previewFound.file)), overrides: storyA11yOverrides(previewFound.text, { preview: true }) };

  const set = (results: Map<string, StoryA11yResult>) => {
    for (const [id, r] of results) {
      if (out.has(id)) throw new Error(`two stories map to unit ${id}`);
      out.set(id, r);
    }
  };
  const failAll = (config: RenderConfig, error: string) => {
    const results = new Map<string, StoryA11yResult>();
    for (const { entry } of stories) results.set(storyUnitId(entry, config), { error });
    set(results);
  };

  // a folder of this call's own: a process that outlived an earlier run, which answers without it, still has that run's paths
  const folder = newRun().dir;
  try {
    for (const config of configs) {
      const key = configKey(config);
      const why = `Storybook's Vitest run (${renderedUnitId('web', 'x', 'y', config).slice('web:rendered:x/y@'.length)})`;
      const configFile = `${folder}/vitest.${key}.config.mjs`;
      const reportFile = `${folder}/vitest.${key}.json`;
      const didNotStart = `${why} didn't start: the Storybook pass ran out of its ${passMs / 1000} s`;
      if (deadline - performance.now() <= 0) { // before the write too: one that fails would lose the results there are
        failAll(config, didNotStart);
        continue;
      }
      await writeFileSafe(ctx.root, configFile, storybookVitestConfig({
        root: dir, configDir, project: `izzy-ds-${key}`, config, viewport: viewportFor(config), modules,
        ...(viteConfigPath === undefined ? {} : { viteConfig: viteConfigPath }),
      }));
      // and again right before the start: writing the config took time too
      const left = deadline - performance.now();
      if (left <= 0) {
        failAll(config, didNotStart);
        continue;
      }
      const limit = Math.min(runMs, left);
      const ran = await spawnRunner(
        [process.execPath, vitest, 'run', '--config', path.join(ctx.root, configFile), '--reporter=json', `--outputFile=${path.join(ctx.root, reportFile)}`],
        dir,
        { STORYBOOK_DISABLE_TELEMETRY: '1' },
        RUN_GRACE_MS,
        limit,
      );
      try {
        if (ran.timedOut) {
          const pass = `the Storybook pass's deadline (${passMs / 1000} s for every run)`;
          if (ran.notStopped !== null) throw new Error(`${why} didn't finish ${limit < runMs ? `by ${pass}` : `in ${runMs / 1000} s`} and could not be stopped: ${ran.notStopped}`);
          throw new Error(limit < runMs ? `${why} was stopped at ${pass}` : `${why} didn't finish in ${runMs / 1000} s`);
        }
        if (ran.error !== null) throw new Error(`${why} ${afterError(ran)}`);
        if (ran.code !== 0 && ran.code !== 1) {
          throw new Error(`${why} exited with ${ran.code ?? 'a signal'}${tail(ran.stderr || ran.stdout, 8) === '' ? '' : `: ${tail(ran.stderr || ran.stdout, 8)}`}`);
        }
        let report: unknown;
        try {
          report = JSON.parse(await readTextSafe(ctx.root, reportFile));
        } catch (err) {
          throw new Error(`${why} wrote no readable report${tail(ran.stderr || ran.stdout, 6) === '' ? '' : `: ${tail(ran.stderr || ran.stdout, 6)}`} (${errorText(err)})`, { cause: err });
        }
        let result: StoryRuns;
        try {
          result = failedStories(report, index, dir, ran.code);
        } catch (err) {
          throw new Error(`${why}: ${errorText(err)}${tail(ran.stderr, 4) === '' ? '' : `: ${tail(ran.stderr, 4)}`}`, { cause: err });
        }
        set(storyUnits({ stories, result, overrides, preview, config, fileOf, why }));
      } catch (err) {
        if (/both map to unit|two stories map to unit/.test(errorText(err))) throw err;
        failAll(config, withHint(errorText(err), ran.notStopped !== null ? 'it may still be running: look for its vitest process, and end it' : !ran.outputHeld ? '' :
          `a process it started may still be running (the run's output was still open after the run ${ran.timedOut || ran.error !== null ? 'was stopped' : 'had ended'}): look for one that a setup file or a plugin starts, and end it`));
      }
    }
  } finally {
    await removeTreeSafe(ctx.root, folder).catch(() => undefined); // left here, a later run sweeps it (sweepRuns)
  }
  return out;
}
