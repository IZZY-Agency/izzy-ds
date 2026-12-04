// test/repo/output-dir.test.ts
// The folder izzy-ds writes its outputs to has one name in one place: OUTPUT_DIR in src/core/layout.ts. Every path in it
// (the registry, the artifact, the aliases CSS, the web token outputs, the generated glob, the folder checks of the
// build, the setup planner and the run allowlist) is built from that constant. The scan reads the parsed source of
// every file in src/: a string literal, a template literal's text or a regular expression's pattern that holds the
// output folder's name, or `dist`, as a path segment fails it, unless the list below names it with its reason. A
// mention in a comment doesn't count. `dist` stays in the scan after the rename: it is the name bundlers, packages and
// the kit's own build use, so each use of it in src is one of those, listed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { parseAst } from 'rolldown/parseAst';
import { describe, expect, it } from 'vitest';
import { OUTPUT_DIR } from '../../src/core/layout.js';

type Node = { type: string; start: number; value?: unknown; regex?: { pattern: string }; [key: string]: unknown };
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
  { file: 'src/adapters/web/install.ts', value: 'node_modules/storybook/dist/bin/dispatcher.js', count: 1, reason: "(c) Storybook's CLI as its package's bin field names it" },
  { file: 'src/adapters/web/project.ts', value: 'dist', count: 1, reason: "(c) an app's own build folder, which findWebPackageDirs skips" },
  { file: 'src/adapters/web/scan.ts', value: 'dist', count: 1, reason: "(c) an app's own build folder, which the adoption scan skips" },
];

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// `name` as a whole path segment: `dist/x`, `a/dist`, `dist`; not `native-dist`, `dist-ssr` or `distance`
const segment = (name: string) => new RegExp(`(?:^|[^\\w.-])${escapeRegExp(name)}(?=$|[^\\w.-])`);
const NAMES = [...new Set([OUTPUT_DIR, 'dist'])];
const holdsName = (text: string) => NAMES.some((n) => segment(n).test(text));

const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && typeof (v as Node).type === 'string';

// Every literal text in the source that holds a name: [line, text].
function literals(code: string, lang: Lang): [number, string][] {
  const out: [number, string][] = [];
  const line = (n: Node) => code.slice(0, n.start).split('\n').length;
  const visit = (node: Node) => {
    const texts: string[] = [];
    if (node.type === 'Literal' && typeof node.value === 'string') texts.push(node.value);
    if (node.type === 'Literal' && node.regex !== undefined) texts.push(node.regex.pattern);
    if (node.type === 'TemplateElement') {
      const v = node.value as { raw: string; cooked: string | null };
      texts.push(v.cooked ?? v.raw);
    }
    for (const t of texts) if (holdsName(t)) out.push([line(node), t]);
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
