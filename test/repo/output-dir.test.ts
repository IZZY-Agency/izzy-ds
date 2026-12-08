// test/repo/output-dir.test.ts
// The folder izzy-ds writes its outputs to has one name in one place: OUTPUT_DIR in src/core/layout.ts. Every path in it
// (the registry, the artifact, the aliases CSS, the web token outputs, the generated glob, the folder checks of the
// build, the setup planner and the run allowlist) is built from that constant. The scan reads the parsed source of
// every file in src/: a string literal, a template literal's text, a static concatenation of them or a regular expression's
// pattern that holds the output folder's name, or `dist`, as a path segment (in any case; a pattern only with its `i` flag)
// fails it, unless the list below names it with its reason. A
// mention in a comment doesn't count.
// By design a scan of the source can't see a name built at run time (a variable, a call, path.join, an array's join,
// String.fromCharCode), a RegExp built from a string, or a pattern whose match isn't spelled out (a class [t]okens, an
// alternation, a quantifier): those are left to review, and the scan isn't widened for them (PR #47 review W16). `dist` stays in the scan after the rename: it is the name bundlers, packages and
// the kit's own build use, so each use of it in src is one of those, listed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { OUTPUT_DIR } from '../../src/core/layout.js';

type Node = { type: string; start: number; value?: unknown; regex?: { pattern: string; flags: string }; [key: string]: unknown };
type Lang = 'ts' | 'tsx' | 'js';

interface Allowed {
  file: string;
  value: string; // the literal's whole text
  count: number; // how many such literals the file holds
  reason: string;
}

// The one place the output folder's name is written.
const DEFINITION: Allowed = { file: 'src/core/layout.ts', value: OUTPUT_DIR, count: 1, reason: 'the definition of OUTPUT_DIR' };

// The other build folders src names (inventory classes (b) and (c)): none is the output folder.
const ALLOWED: readonly Allowed[] = [
  { file: 'src/adapters/web/packages.ts', value: 'dist', count: 1, reason: "(b) the installed kit's own built code (isKitCode): its package's dist/" },
  { file: 'src/adapters/web/source/preprocessor-compile.ts', value: 'dist/web/compile-child.js', count: 1, reason: "(b) the kit's built compile child, a tsdown entry" },
  { file: 'src/adapters/web/source/stylelint-rules.ts', value: 'dist/web/stylelint-plugin.js', count: 1, reason: "(b) the kit's built stylelint plugin, a tsdown entry" },
  { file: 'src/lifecycle/plan/ownership.ts', value: 'node_modules/izzy-ds/dist/cli/index.js', count: 1, reason: "(b) the installed kit's CLI, as an agent hook runs it (IZZY_HOOK_MARKER)" },
  { file: 'src/lifecycle/plan/run.ts', value: 'dist', count: 1, reason: "(b) the kit's own CLI, <pkgRoot>/dist/cli/index.js, that an allowed izzy-ds command runs" },
  { file: 'src/lifecycle/trust/store.ts', value: 'dist', count: 1, reason: "(b) the installed kit's own built code, one of the package parts the trust snapshot digests" },
  { file: 'src/adapters/web/install.ts', value: 'node_modules/storybook/dist/bin/dispatcher.js', count: 1, reason: "(c) Storybook's CLI as its package's bin field names it" },
  { file: 'src/adapters/web/project.ts', value: 'dist', count: 1, reason: "(c) an app's own build folder, which findWebPackageDirs skips" },
  { file: 'src/adapters/web/scan.ts', value: 'dist', count: 1, reason: "(c) an app's own build folder, which the adoption scan skips" },
];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `name` as a whole path segment: `dist/x`, `a/dist`, `dist`; not `native-dist`, `dist-ssr` or `distance`
// A text that names a path matches in any case (macOS and Windows file systems ignore case: 'Tokens-Dist/x' writes into
// the folder); a pattern only with its `i` flag (issue #39), as a case-sensitive one never matches the folder's name.
const segment = (name: string, anyCase: boolean) => new RegExp(`(?:^|[^\\w.-])${escapeRegExp(name)}(?=$|[^\\w.-])`, anyCase ? 'i' : '');
const NAMES = [...new Set([OUTPUT_DIR, 'dist'])];
const holdsName = (text: string, anyCase = true) => NAMES.some((n) => segment(n, anyCase).test(text));

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

// The text a static string expression always has: a string literal, a template literal with no expression, or a `+` of
// two of them (issue #39: `'tokens' + '-dist'` is the name); null for anything else.
function staticText(n: Node): string | null {
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'TemplateLiteral' && (n.expressions as Node[]).length === 0) {
    const v = (n.quasis as Node[])[0]!.value as { raw: string; cooked: string | null };
    return v.cooked ?? v.raw;
  }
  if (n.type === 'ParenthesizedExpression') return staticText(n.expression as Node);
  // a value-preserving TypeScript assertion (`as`, `satisfies`, `!`, `<T>`) has its expression's text (PR #47 review W16)
  if (['TSAsExpression', 'TSSatisfiesExpression', 'TSNonNullExpression', 'TSTypeAssertion'].includes(n.type)) return staticText(n.expression as Node);
  if (n.type === 'BinaryExpression' && n.operator === '+') {
    const l = staticText(n.left as Node);
    const r = l === null ? null : staticText(n.right as Node);
    return l === null || r === null ? null : l + r;
  }
  return null;
}

// A pattern with each escaped literal atom written as the character it matches (`\x2D`, `\u002d`, `\u{2d}`, `\-`), so
// the name it matches is read (PR #47 review W16); a class escape (`\d`, `\w`) stays as it is and matches no name.
const literalAtoms = (pattern: string): string =>
  pattern.replace(/\\(?:x([0-9A-Fa-f]{2})|u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|([^A-Za-z0-9]))/g, (_m, x?: string, cp?: string, u?: string, ch?: string) =>
    ch ?? String.fromCodePoint(parseInt((x ?? cp ?? u)!, 16)));

// Every literal text in the source that holds a name: [line, text]. A static concatenation counts once, as its whole text.
function literals(code: string, lang: Lang): [number, string][] {
  const out: [number, string][] = [];
  const line = (n: Node) => code.slice(0, n.start).split('\n').length;
  const visit = (node: Node) => {
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const whole = staticText(node);
      if (whole !== null) {
        if (holdsName(whole)) out.push([line(node), whole]);
        return;
      }
    }
    const texts: [string, boolean][] = [];
    if (node.type === 'Literal' && typeof node.value === 'string') texts.push([node.value, true]);
    if (node.type === 'Literal' && node.regex !== undefined) {
      const { pattern, flags } = node.regex;
      if (holdsName(literalAtoms(pattern), flags.includes('i'))) out.push([line(node), pattern]);
    }
    if (node.type === 'TemplateElement') {
      const v = node.value as { raw: string; cooked: string | null };
      texts.push([v.cooked ?? v.raw, true]);
    }
    for (const [t, anyCase] of texts) if (holdsName(t, anyCase)) out.push([line(node), t]);
    for (const v of Object.values(node)) for (const child of Array.isArray(v) ? v : [v]) if (isNode(child)) visit(child);
  };
  visit(parseAst(code, { lang, sourceType: 'module' }) as unknown as Node);
  return out;
}

const langOf = (f: string): Lang => (f.endsWith('.tsx') ? 'tsx' : /\.[mc]?ts$/.test(f) ? 'ts' : 'js');

describe('the output folder has one name in one place', () => {
  it('the scan sees a literal path in the folder, in a string, a template or a pattern, and nothing else', () => {
    const hits = (code: string) => literals(code, 'ts').map(([, t]) => t);
    // test inputs
    expect(hits(`const a = '${OUTPUT_DIR}/registry.json';`)).toEqual([`${OUTPUT_DIR}/registry.json`]);
    expect(hits(`const a = \`\${root}/${OUTPUT_DIR}/css\`;`)).toEqual([`/${OUTPUT_DIR}/css`]);
    expect(hits(`const a = /^${OUTPUT_DIR}\\//;`)).toEqual([`^${OUTPUT_DIR}\\/`]);
    expect(hits(`const a = 'dist';`)).toEqual(['dist']);
    expect(hits(`// ${OUTPUT_DIR}/registry.json\nconst a = 1;`)).toEqual([]);
    expect(hits(`const a = 'native-dist/manifest.json', b = 'dist-ssr', c = 'distance';`)).toEqual([]);
    expect(hits(`const a = \`\${OUTPUT_DIR}/registry.json\`;`)).toEqual([]);
  });

  // Issue #39. Invariant: the scan reads what a literal can match or build, not only its spelling.
  const hits = (code: string) => literals(code, 'ts').map(([, t]) => t);
  it('sees a pattern that matches the name in any case (test inputs)', () => {
    expect(hits(`const a = /^${OUTPUT_DIR.toUpperCase()}\\//i;`)).toEqual([`^${OUTPUT_DIR.toUpperCase()}\\/`]);
    expect(hits(`const a = /^${OUTPUT_DIR.toUpperCase()}\\//;`)).toEqual([]); // case-sensitive: never the folder
  });

  it('sees the name built by a static concatenation of literals, once (test inputs)', () => {
    const [head, tail] = [OUTPUT_DIR.slice(0, 3), OUTPUT_DIR.slice(3)];
    expect(hits(`const a = '${head}' + '${tail}';`)).toEqual([OUTPUT_DIR]);
    expect(hits(`const a = '${head}' + \`${tail}/css\` + '/x';`)).toEqual([`${OUTPUT_DIR}/css/x`]);
    expect(hits(`const a = 'di' + 'st';`)).toEqual(['dist']);
    expect(hits(`const a = 'a' + 'b', c = x + '${head}';`)).toEqual([]);
  });

  // PR #47 review W16 (test inputs)
  it('sees a pattern that spells the name with escaped literal atoms', () => {
    const [head, tail] = [OUTPUT_DIR.slice(0, OUTPUT_DIR.indexOf('-')), OUTPUT_DIR.slice(OUTPUT_DIR.indexOf('-') + 1)];
    expect(hits(`const a = /^${head.toUpperCase()}\\x2D${tail.toUpperCase()}\\//i;`)).toEqual([`^${head.toUpperCase()}\\x2D${tail.toUpperCase()}\\/`]);
    expect(hits(`const a = /^${head}\\u002d${tail}\\//;`)).toEqual([`^${head}\\u002d${tail}\\/`]);
    expect(hits(`const a = /^${head}\\-${tail}\\//;`)).toEqual([`^${head}\\-${tail}\\/`]);
    expect(hits(`const a = /^${head}\\d${tail}/;`)).toEqual([]); // a class, not a literal atom
  });

  it('sees through a value-preserving TypeScript assertion in a concatenation', () => {
    const [head, tail] = [OUTPUT_DIR.slice(0, 3), OUTPUT_DIR.slice(3)];
    expect(hits(`const a = '${head}' + ('${tail}' as const);`)).toEqual([OUTPUT_DIR]);
    expect(hits(`const a = ('${head}' satisfies string) + '${tail}'!;`)).toEqual([OUTPUT_DIR]);
    expect(hits(`const a = <string>'${head}' + '${tail}';`)).toEqual([OUTPUT_DIR]);
  });

  it('src writes the name only in OUTPUT_DIR, and dist only where the list says', () => {
    const files = readdirSync('src', { recursive: true, encoding: 'utf8' })
      .map((f) => `src/${f.split('\\').join('/')}`)
      .filter((f) => /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(f) && statSync(f).isFile());
    const allowed = [DEFINITION, ...ALLOWED];
    const seen = new Map<Allowed, number>();
    const failures: string[] = [];
    for (const f of files) {
      for (const [line, text] of literals(readFileSync(f, 'utf8'), langOf(f))) {
        const entry = allowed.find((a) => a.file === f && a.value === text);
        if (entry === undefined) failures.push(`${f}:${line}: ${JSON.stringify(text)}`);
        else seen.set(entry, (seen.get(entry) ?? 0) + 1);
      }
    }
    expect(failures, 'build the path from OUTPUT_DIR (src/core/layout.ts), or list another build folder here with its reason').toEqual([]);
    // the list stays exact: each entry is still in src, as many times as it says
    expect(allowed.map((a) => [a.file, a.value, seen.get(a) ?? 0])).toEqual(allowed.map((a) => [a.file, a.value, a.count]));
  });
});
