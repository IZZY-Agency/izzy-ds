// Compiles the generated tailwind.css with the real Tailwind v4 compiler (tailwindcss, a pinned devDependency): the
// @theme inline block must drive utilities, and the namespace reset must remove Tailwind's defaults. The token set is
// a test input (token-sets.ts) plus `font-size.body` for the --text-* namespace. Nothing is written to disk: both
// stylesheets are served through the compiler's loadStylesheet hook.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { compile } from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';
import { webTokenOutput } from '../../../src/adapters/web/tokens/output.js';
import { parseConfig } from '../../../src/core/config.js';
import type { Permutation } from '../../../src/core/seams.js';
import { configJson, makeSet, tokensFor } from './token-sets.js';

const TAILWIND_ROOT = path.dirname(createRequire(import.meta.url).resolve('tailwindcss/package.json'));
const CANDIDATES = ['bg-text-default', 'text-body', 'rounded-control', 'bg-red-500'];

// Test input: the shared tokens plus a body font size.
const withBody = (p: Permutation) => tokensFor(p).set('font-size.body', { name: 'font-size.body', type: 'dimension', tier: 'semantic', value: { value: 16, unit: 'px' } });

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
    const generated = files.find((f) => f.path === 'dist/css/tailwind.css')?.contents;
    if (typeof generated !== 'string') throw new Error('tailwind.css missing');
    const compiler = await compile('@import "tailwindcss";\n@import "./tailwind.css";\n', {
      base: TAILWIND_ROOT,
      async loadStylesheet(id, base) {
        if (id === 'tailwindcss') {
          const file = path.join(TAILWIND_ROOT, 'index.css');
          return { path: file, base: TAILWIND_ROOT, content: await readFile(file, 'utf8') };
        }
        if (id === './tailwind.css') return { path: path.join(base, 'tailwind.css'), base, content: generated };
        throw new Error(`unexpected stylesheet ${JSON.stringify(id)}`);
      },
    });
    built = compiler.build(CANDIDATES);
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
});
