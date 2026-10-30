import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { choosePacks, PACK_PACKAGES } from '../../../src/adapters/web/source/eslint-packs.js';
import { runEslint } from '../../../src/adapters/web/source/eslint-run.js';
import { classifyProject, type ProjectTraits, type WebFramework } from '../../../src/adapters/web/project.js';
import { requiredTools } from '../../../src/adapters/web/tools.js';

// Test inputs: the dependencies a package.json lists and the versions installed in node_modules.
const traits = (deps: string[], installed: Record<string, string>): ProjectTraits =>
  classifyProject({ dependencies: Object.fromEntries(deps.map((d) => [d, '*'])) }, installed);

describe('choosePacks', () => {
  it('picks jsx-a11y and i18next for React with ESLint 9 and i18next', () => {
    expect(choosePacks(traits(['react', 'i18next'], { eslint: '9.39.5', i18next: '26.5.11' }))).toEqual(['jsx-a11y', 'i18next']);
  });

  it('picks jsx-a11y-x and lingui for React with ESLint 10 and Lingui', () => {
    expect(choosePacks(traits(['react', '@lingui/core'], { eslint: '10.13.0', '@lingui/core': '6.10.1' }))).toEqual(['jsx-a11y-x', 'lingui']);
  });

  it('picks only jsx-a11y-x for React with ESLint 10 and i18next: the i18next plugin supports ESLint 9 flat config only', () => {
    expect(choosePacks(traits(['react', 'i18next'], { eslint: '10.13.0', i18next: '26.5.11' }))).toEqual(['jsx-a11y-x']);
  });

  it('picks nothing for an Astro-only project', () => {
    expect(choosePacks(traits(['astro'], { eslint: '9.39.5' }))).toEqual([]);
  });

  it('picks nothing without ESLint', () => {
    expect(choosePacks(traits(['react', 'i18next'], { i18next: '26.5.11' }))).toEqual([]);
  });

  it('treats a Next.js app as React: next lists react and react-dom', () => {
    expect(choosePacks(traits(['next', 'react', 'react-dom', 'i18next', 'react-i18next'], { eslint: '9.39.5' }))).toEqual(['jsx-a11y', 'i18next']);
    expect(choosePacks(traits(['next', 'react', 'react-dom', '@lingui/core', '@lingui/react'], { eslint: '10.13.0' }))).toEqual(['jsx-a11y-x', 'lingui']);
  });

  it('names exactly the ESLint plugin packages requiredTools asks the project to install', () => {
    const frameworks: (WebFramework | 'next')[] = ['react', 'preact', 'solid', 'vue', 'svelte', 'astro', 'next'];
    const i18n = [[], ['i18next'], ['@lingui/core']];
    const needs = { markup: false, scss: false, less: false, rendered: false, storybook: false };
    for (const fw of frameworks) {
      for (const lib of i18n) {
        for (const eslint of [null, '7.32.0', '8.57.1', '9.39.5', '10.13.0', '11.0.0']) {
          const t = traits([...(fw === 'next' ? ['next', 'react', 'react-dom'] : [fw]), ...lib], eslint === null ? {} : { eslint });
          const fromPacks = choosePacks(t).map((p) => PACK_PACKAGES[p]).sort();
          const required = requiredTools(t, needs).filter((n) => n.startsWith('eslint-plugin-')).sort();
          expect(fromPacks, `${fw} ${lib.join(',')} eslint ${eslint}`).toEqual(required);
        }
      }
    }
  });
});

describe('runEslint', () => {
  it('gives null, without loading ESLint, when no pack applies', async () => {
    const p = { ...classifyProject({ dependencies: { astro: '*' } }, {}), root: '/nonexistent', dir: '/nonexistent' };
    expect(await runEslint(p, ['src/App.tsx'])).toBeNull();
  });
});

describe('izzy-ds/eslint/editor', () => {
  it('is a plain-string package export of the tsdown-built editor config', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { exports: Record<string, unknown> };
    expect(pkg.exports['./eslint/editor']).toBe('./dist/web/eslint-editor.js');
    const tsdown = readFileSync(new URL('../../../tsdown.config.ts', import.meta.url), 'utf8');
    expect(tsdown).toContain("'src/adapters/web/source/eslint-editor.ts'");
  });
});
