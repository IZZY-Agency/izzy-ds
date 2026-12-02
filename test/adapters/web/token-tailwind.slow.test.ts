// Compiles the generated tailwind.css with the real Tailwind v4 compiler (tailwindcss, a pinned devDependency): the
// @theme inline block must drive utilities, and the namespace reset must remove Tailwind's defaults. The token set is
// a test input (token-sets.ts) plus `font-size.body` for the --text-* namespace. Nothing is written to disk: both
// stylesheets are served through the compiler's loadStylesheet hook.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import postcss from 'postcss';
import { __unstable__loadDesignSystem, compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';
import { groupOf } from '../../../src/adapters/web/source/constrained.js';
import { TAILWIND_NAMESPACES, webTokenOutput } from '../../../src/adapters/web/tokens/output.js';
import { parseConfig } from '../../../src/core/config.js';
import type { Permutation } from '../../../src/core/seams.js';
import { configJson, makeSet, tokensFor } from './token-sets.js';

const TAILWIND_ROOT = path.dirname(createRequire(import.meta.url).resolve('tailwindcss/package.json'));
// Tailwind defaults the reset must remove (W1 Next.js run), a registry utility, and the responsive and container-query
// variants it must keep. max-w-3xl (the kept --container namespace) is judged by Task 22, not by the reset.
const DEFAULTS = ['p-4', 'font-semibold', 'tracking-tight', 'leading-10'];
const CANDIDATES = ['bg-text-default', 'text-body', 'rounded-control', 'bg-red-500', ...DEFAULTS, 'p-inline-md', 'md:flex', '@md:p-inline-md'];

// Test input: the shared tokens plus a body font size.
const withBody = (p: Permutation) => tokensFor(p).set('font-size.body', { name: 'font-size.body', type: 'dimension', tier: 'semantic', value: { value: 16, unit: 'px' } });

const INPUT = '@import "tailwindcss";\n@import "./tailwind.css";\n';

/** Compiler options serving Tailwind's own index.css and `sheet` as ./tailwind.css. */
const withSheet = (sheet: string) => ({
  base: TAILWIND_ROOT,
  async loadStylesheet(id: string, base: string) {
    if (id === 'tailwindcss') {
      const file = path.join(TAILWIND_ROOT, 'index.css');
      return { path: file, base: TAILWIND_ROOT, content: await readFile(file, 'utf8') };
    }
    if (id === './tailwind.css') return { path: path.join(base, 'tailwind.css'), base, content: sheet };
    throw new Error(`unexpected stylesheet ${JSON.stringify(id)}`);
  },
});

/** The declarations of the first rule for `.<className>`, or null when the build has none. */
function ruleBody(css: string, className: string): string | null {
  const escaped = className.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');
  const m = new RegExp(`\\.${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  return m === null ? null : m[1]!.trim();
}

describe('tailwind.css compiled by Tailwind v4', () => {
  let built: string;
  beforeAll(async () => {
    const config = parseConfig(configJson({ outputOptions: { web: { tailwind: true } } }));
    const files = await webTokenOutput.generate(makeSet(['a', 'b'], ['light', 'dark'], { brand: 'a', appearance: 'light' }, withBody), config);
    const generated = files.find((f) => f.path === 'tokens-dist/css/tailwind.css')?.contents;
    if (typeof generated !== 'string') throw new Error('tailwind.css missing');
    built = (await compile(INPUT, withSheet(generated))).build(CANDIDATES);
  });

  it('resolves registry utilities to the registry variables', () => {
    expect(ruleBody(built, 'bg-text-default')).toBe('background-color: var(--fx-color-text-default);');
    expect(ruleBody(built, 'text-body')).toContain('font-size: var(--fx-font-size-body);');
    expect(ruleBody(built, 'rounded-control')).toBe('border-radius: var(--fx-radius-control);');
  });

  it('produces no rule for a default Tailwind colour: the namespace reset removed it', () => {
    expect(ruleBody(built, 'bg-red-500')).toBeNull();
    expect(built).not.toContain('--color-red-500');
  });

  it('produces no rule for the Tailwind defaults of the constrained namespaces, and no theme value for them', () => {
    for (const candidate of DEFAULTS) expect(ruleBody(built, candidate), candidate).toBeNull();
    expect(built).not.toMatch(/--(spacing|font-weight-semibold|tracking-tight)\s*:/);
  });

  it('keeps registry utilities and the responsive variants', () => {
    expect(ruleBody(built, 'p-inline-md')).toBe('padding: var(--fx-space-inline-md);');
    expect(built).toMatch(/@media \(width >= 48rem\) \{\s*\.md\\:flex \{\s*display: flex;/);
  });

  it('keeps the named container-query variants: @md: on a registry utility emits its container rule', () => {
    expect(built).toMatch(/@container \(width >= 28rem\) \{\s*\.\\@md\\:p-inline-md \{\s*padding: var\(--fx-space-inline-md\);/);
  });
});

// The reset list, derived from the compiler: each theme.css namespace's utilities, found by clearing the namespace
// and diffing every class Tailwind knows, set the properties the kit's group map judges.
describe("the reset list against Tailwind's own utilities", () => {
  type Rules = { utilities: Map<string, [string, string][]>; theme: Set<string> };
  let classes: string[];
  let defaults: Rules;
  const rulesOf = async (sheet: string): Promise<Rules> => {
    const root = postcss.parse((await compile(INPUT, withSheet(sheet))).build(classes));
    const utilities = new Map<string, [string, string][]>();
    const theme = new Set<string>();
    root.walkAtRules('layer', (layer) => {
      if (layer.params === 'theme') layer.walkDecls((d) => void theme.add(d.prop));
      if (layer.params !== 'utilities') return;
      layer.each((node) => {
        if (node.type !== 'rule') return;
        const decls: [string, string][] = [];
        node.walkDecls((d) => void decls.push([d.prop, d.value]));
        utilities.set(node.selector, decls);
      });
    });
    return { utilities, theme };
  };
  // The non-custom properties set by utilities that differ between `from` and `to`, or that read a theme variable
  // `from` defines and `to` doesn't.
  const propertiesChanged = (from: Rules, to: Rules): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const [selector, decls] of from.utilities) {
      const reads = decls.some(([, value]) => [...value.matchAll(/var\((--[\w-]+)/g)].some((m) => from.theme.has(m[1]!) && !to.theme.has(m[1]!)));
      if (!reads && JSON.stringify(decls) === JSON.stringify(to.utilities.get(selector))) continue;
      out.set(selector, [...new Set(decls.map(([p]) => p).filter((p) => !p.startsWith('--')))]);
    }
    return out;
  };
  const reset = (namespaces: string[]) => `@theme {\n${namespaces.map((n) => `  ${n}-*: initial;`).join('\n')}\n}\n`;

  beforeAll(async () => {
    classes = (await __unstable__loadDesignSystem(INPUT, withSheet(''))).getClassList().map(([name]) => name);
    defaults = await rulesOf('');
  }, 60_000);

  it("classifies each namespace by the properties its utilities set", { timeout: 120_000 }, async () => {
    expect(classes.length).toBeGreaterThan(10_000);
    for (const { namespace, property, keep } of TAILWIND_NAMESPACES) {
      const cleared = await rulesOf(reset([namespace]));
      const set = new Set([...propertiesChanged(defaults, cleared).values()].flat());
      if (property === null) expect([...set], namespace).toEqual([]);
      else expect([...set], namespace).toContain(property);
      // The row's property speaks for the namespace: it is constrained exactly when one the utilities set is.
      expect(property !== null && groupOf(property) !== null, namespace).toBe([...set].some((p) => groupOf(p) !== null));
      if (keep !== undefined) expect(['--breakpoint', '--container'], namespace).toContain(namespace);
    }
  });

  it('leaves Tailwind defaults in a constrained property only from the kept namespaces', { timeout: 60_000 }, async () => {
    const generated = await webTokenOutput.generate(makeSet(['a'], ['light'], { brand: 'a', appearance: 'light' }, () => new Map()), parseConfig(configJson({ outputOptions: { web: { tailwind: true } } })));
    const sheet = generated.find((f) => f.path === 'tokens-dist/css/tailwind.css')?.contents;
    if (typeof sheet !== 'string') throw new Error('tailwind.css missing');
    const kit = await rulesOf(sheet);
    const constrained = [...propertiesChanged(kit, await rulesOf('@theme {\n  --*: initial;\n}\n'))]
      .filter(([, props]) => props.some((p) => groupOf(p) !== null))
      .map(([selector]) => selector);
    // the utilities the kept rows drive: those that change when the kept namespaces are cleared too
    const kept = TAILWIND_NAMESPACES.filter((n) => n.keep !== undefined).map((n) => n.namespace);
    const fromKept = propertiesChanged(kit, await rulesOf(sheet.replace('@theme {\n', `@theme {\n${kept.map((n) => `  ${n}-*: initial;\n`).join('')}`)));
    expect(constrained.length).toBeGreaterThan(0);
    expect(constrained.filter((selector) => !fromKept.has(selector))).toEqual([]);
    expect(constrained).toEqual(expect.arrayContaining(['.container', '.max-w-3xl']));
  });
});
