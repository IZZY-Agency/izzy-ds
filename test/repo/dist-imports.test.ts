// Review 2 of PR #80 (M03): what the built kit imports must be installed with it. Every bare import specifier in
// dist/**/*.js is a Node builtin, a `dependencies` entry or a `peerDependencies` entry, never a devDependency that a
// user's install leaves out. It reads the build (`npm run build` runs before the tests, in ci.yml and in release.yml's
// pack job).
import { builtinModules } from 'node:module';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseSync } from 'oxc-parser';
import { describe, expect, it } from 'vitest';
import { ROOT } from '../helpers/release-scratch.js';
import { tempDir } from '../helpers/temp.js';

type Pkg = { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> };

/** The module specifiers `code` names: static imports and re-exports, and import() or require() with a literal. */
function specifiersOf(file: string, code: string): string[] {
  const result = parseSync(file, code, { sourceType: 'module' });
  if (result.errors.some((e) => String(e.severity) === 'Error')) throw new Error(`${file} does not parse: ${result.errors[0]!.message}`);
  const out = result.module.staticImports.map((i) => i.moduleRequest.value);
  for (const exp of result.module.staticExports) for (const e of exp.entries) if (e.moduleRequest !== null) out.push(e.moduleRequest.value);
  const literal = (n: any) => (n?.type === 'Literal' && typeof n.value === 'string' ? (n.value as string) : undefined);
  const walk = (n: any): void => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== 'object') return;
    if (n.type === 'ImportExpression' && literal(n.source) !== undefined) out.push(literal(n.source)!);
    if (n.type === 'CallExpression' && n.callee?.type === 'Identifier' && n.callee.name === 'require' && literal(n.arguments?.[0]) !== undefined) out.push(literal(n.arguments[0])!);
    for (const v of Object.values(n)) if (v !== null && typeof v === 'object') walk(v);
  };
  walk(result.program);
  return out;
}

const packageOf = (spec: string) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!);

/** Each `file: specifier` in `dist` whose package is neither a builtin nor a dependency or peer of `pkg`. */
export function undeclaredImports(dist: string, pkg: Pkg): string[] {
  const declared = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})]);
  const builtins = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.[cm]?js$/.test(entry.name))
        for (const spec of specifiersOf(entry.name, readFileSync(full, 'utf8'))) {
          if (spec.startsWith('.') || spec.startsWith('/') || builtins.has(spec) || builtins.has(spec.split('/')[0]!) || spec.startsWith('node:')) continue;
          if (!declared.has(packageOf(spec))) found.push(`${path.relative(dist, full).split(path.sep).join('/')}: ${spec}`);
        }
    }
  };
  walk(dist);
  return [...new Set(found)].sort();
}

describe('the built kit imports only what installs with it', () => {
  it('every bare import in dist/ is a builtin, a dependency or a peer dependency', () => {
    const dist = path.join(ROOT, 'dist');
    expect(existsSync(dist), 'dist/ is missing: run npm run build first').toBe(true);
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as Pkg;
    expect(undeclaredImports(dist, pkg)).toEqual([]);
  });

  it('names an import of a package that is only a devDependency', async () => {
    const dist = await tempDir('dist-imports');
    mkdirSync(path.join(dist, 'web'));
    // test inputs: a built file importing a declared dependency, a builtin, a relative chunk and an undeclared package
    writeFileSync(path.join(dist, 'web', 'a.js'), 'import { z } from "zod";\nimport fs from "node:fs";\nimport "./chunk.js";\nconst t = await import("typescript");\nexport { x } from "@scope/tool/sub";\n');
    expect(undeclaredImports(dist, { dependencies: { zod: '4.0.0' } })).toEqual(['web/a.js: @scope/tool/sub', 'web/a.js: typescript']);
  });
});
