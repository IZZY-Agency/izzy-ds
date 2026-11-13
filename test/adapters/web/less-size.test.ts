// Hardening row 8: postcss-less 6.0.0's `parse` looks each node's source up in the whole text after parsing (lib/index.js:
// `input.css.lastIndexOf(node.source.input.css)`), quadratic and its own: the parser alone takes 12 to 30 ms on 200 KB,
// `parse` 0.8 to 1.8 s (red/row8-less-cost.txt). izzy-ds refuses a Less source over MAX_LESS_CHARS in the one syntax all its
// Less parsing goes through. Every stylesheet below is a test input.
import { realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Registry } from '../../../src/core/registry.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { loadSyntaxOf, MAX_LESS_CHARS } from '../../../src/adapters/web/source/stylelint-config.js';
import { runStylelint } from '../../../src/adapters/web/source/stylelint-run.js';
import { tempDir } from '../../helpers/temp.js';
import { fixtureRoot } from './run-on.js';

const repoRoot = path.resolve(fileURLToPath(new URL('../../..', import.meta.url)));
// a stylesheet of exactly `n` characters: one-character declarations padded with a comment at the end
const sheet = (n: number) => `${'.a { color: red; }\n'.repeat(Math.floor(n / 19) - 1)}/*${'x'.repeat(n - 19 * (Math.floor(n / 19) - 1) - 4)}*/`;
// Test input: a minimal registry with prefix `izzy`.
const registry: Registry = { version: 1, prefix: 'izzy', tokens: [], generated: { web: [], ios: [], android: [] } };

describe('a Less source past the limit', () => {
  it('is an error naming the file, its size and the reason, before postcss-less reads it', async () => {
    const less = await loadSyntaxOf(repoRoot, 'less');
    const text = sheet(MAX_LESS_CHARS + 1);
    expect(text.length).toBe(MAX_LESS_CHARS + 1);
    const started = performance.now();
    expect(() => less.parse(text, { from: '/repo/a.less' })).toThrow(/^\/repo\/a\.less is 131,073 characters, over izzy-ds's limit of 131,072: postcss-less looks each node's source up in the whole text, which takes quadratic time/);
    expect(() => less.parse(text)).toThrow(/^a Less source is 131,073 characters/);
    expect(performance.now() - started).toBeLessThan(500);
  });
  it('is read when it is at the limit, and every other syntax has none', async () => {
    const less = await loadSyntaxOf(repoRoot, 'less');
    expect(less.parse(sheet(MAX_LESS_CHARS), { from: '/repo/a.less' }).nodes.length).toBeGreaterThan(1000);
    for (const kind of ['scss', 'html'] as const) {
      const syntax = await loadSyntaxOf(repoRoot, kind);
      expect(() => syntax.parse(kind === 'html' ? `<style>${sheet(MAX_LESS_CHARS * 2)}</style>` : sheet(MAX_LESS_CHARS * 2), { from: `/repo/a.${kind}` })).not.toThrow();
    }
  }, 30_000);
  it('in a markup file is refused too, by the same syntax', async () => {
    const html = await loadSyntaxOf(repoRoot, 'html');
    expect(() => html.parse(`<template><p>x</p></template>\n<style lang="less">\n${sheet(MAX_LESS_CHARS + 1)}\n</style>\n`, { from: '/repo/A.vue' })).toThrow(/characters, over izzy-ds's limit of 131,072/);
  });
  it("through the kit's run it fails that file only: the others are still checked", async () => {
    const dir = realpathSync(tempDir('izzy-less-size-'));
    try {
      writeFileSync(path.join(dir, 'big.less'), sheet(MAX_LESS_CHARS + 1));
      writeFileSync(path.join(dir, 'small.less'), '/* Test input */\n.x { padding: 13px; }\n');
      const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: fixtureRoot };
      const run = await runStylelint(p, ['big.less', 'small.less'], { registry, tailwind: {}, generated: [], compile: false, feeds: new Map(), variables: new Map(), functions: new Set() });
      expect(run.failed.map((f) => f.file)).toEqual(['big.less']);
      expect(run.failed[0]!.error).toMatch(/is 131,073 characters, over izzy-ds's limit of 131,072: postcss-less looks each node's source up/);
      expect(run.findings.some((f) => f.file === 'small.less' && f.rule === 'web/registry-only')).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
