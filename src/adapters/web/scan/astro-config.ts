// Astro i18n routing, read from a config file's static text (PR #44 review 1, S19). The config is parsed with the kit's
// own oxc-parser, never loaded or evaluated: its default export's object literal (through `defineConfig(…)`, `as` /
// `satisfies`, or one top-level `const`) either holds an `i18n` key (configured), holds none (not configured), or can't
// be read without running code (undetermined, with the reason).
import { parseSync } from 'oxc-parser';

export type I18nRouting = { state: 'configured' } | { state: 'not configured' } | { state: 'undetermined'; reason: string };

interface Node {
  type: string;
  [key: string]: unknown;
}
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';
const WRAPPERS = new Set(['TSAsExpression', 'TSSatisfiesExpression', 'ParenthesizedExpression', 'TSNonNullExpression']);

function unwrap(n: unknown): unknown {
  let at = n;
  while (isNode(at) && WRAPPERS.has(at.type)) at = at.expression;
  return at;
}

export function astroI18nRouting(file: string, text: string): I18nRouting {
  let program: { body: unknown[] };
  try {
    const result = parseSync(file, text, { sourceType: 'module' });
    if (result.errors.length > 0) return { state: 'undetermined', reason: 'it does not parse' };
    program = result.program as unknown as { body: unknown[] };
  } catch {
    return { state: 'undetermined', reason: 'it does not parse' };
  }
  const exported = program.body.find((s) => isNode(s) && s.type === 'ExportDefaultDeclaration') as Node | undefined;
  if (exported === undefined) return { state: 'undetermined', reason: 'it has no default export' };
  const config = (n: unknown): unknown => {
    const e = unwrap(n);
    if (isNode(e) && e.type === 'CallExpression' && isNode(e.callee) && e.callee.type === 'Identifier' && e.callee.name === 'defineConfig') {
      return unwrap((e.arguments as unknown[])[0]);
    }
    return e;
  };
  let object = config(exported.declaration);
  if (isNode(object) && object.type === 'Identifier') {
    const name = object.name;
    let init: unknown;
    for (const s of program.body) {
      if (!isNode(s) || s.type !== 'VariableDeclaration') continue;
      for (const d of s.declarations as Node[]) if (isNode(d.id) && d.id.type === 'Identifier' && d.id.name === name) init = d.init;
    }
    object = config(init);
  }
  if (!isNode(object) || object.type !== 'ObjectExpression') return { state: 'undetermined', reason: 'its default export is not an object literal' };
  let dynamic = false;
  for (const p of object.properties as Node[]) {
    if (p.type !== 'Property') {
      dynamic = true; // a spread
      continue;
    }
    const key = p.key;
    const name = isNode(key) ? (key.type === 'Identifier' && p.computed !== true ? key.name : key.type === 'Literal' ? key.value : undefined) : undefined;
    if (name === 'i18n') return { state: 'configured' };
    if (p.computed === true && !(isNode(key) && key.type === 'Literal')) dynamic = true;
  }
  return dynamic ? { state: 'undetermined', reason: 'its config object spreads or computes keys' } : { state: 'not configured' };
}
