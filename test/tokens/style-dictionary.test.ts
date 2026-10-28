// Token documents and names in this suite are test inputs (test/fixtures/tokens/basic), not a real brand.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Hooks, PlatformConfig as SdPlatformConfig } from 'style-dictionary/types';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import type { GeneratedFile, ResolvedToken } from '../../src/core/seams.js';
import { HarnessError, isUiToken, runStyleDictionary } from '../../src/tokens/style-dictionary.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { fixtureAdapter, fixtureOutput } from '../fixtures/tokens/fixture-output.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let tokens: Map<string, ResolvedToken>;
let source: Awaited<ReturnType<typeof loadTokenSource>>;
let fixtureRoot: string;
let cwd: string;
let scratch: string;

beforeAll(async () => {
  fixtureRoot = await copyFixture('basic');
  source = await loadTokenSource(fixtureRoot);
  tokens = source.set.permutations[0]!.tokens;
});
afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  cwd = process.cwd();
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'izzy-ds-sd-'));
  process.chdir(scratch);
});

const base = (over: Partial<SdPlatformConfig> = {}): SdPlatformConfig => ({
  transformGroup: 'css',
  prefix: 'fx',
  buildPath: 'dist/fixture/',
  files: [{ destination: 'a.css', format: 'css/variables' }],
  ...over,
});
const text = (f: GeneratedFile) => (typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('utf8'));

describe('runStyleDictionary', () => {
  it('formats in memory', async () => {
    const files = await runStyleDictionary(tokens, base());
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe('dist/fixture/a.css');
    expect(text(files[0]!)).toContain('--fx-color-text-default: #333333;');
    expect(text(files[0]!)).toContain('--fx-space-inline-md: 12px;');
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  it('keeps aliases as references', async () => {
    const files = await runStyleDictionary(tokens, base({ options: { outputReferences: true } , files: [{ destination: 'a.css', format: 'css/variables', options: { outputReferences: true } }] }));
    expect(text(files[0]!)).toContain('--fx-color-text-default: var(--fx-palette-neutral-950);');
  });

  it('pins the CSS colour strings (Style Dictionary colorjs 0.5.2 vs ours 0.7.1)', async () => {
    const out = text((await runStyleDictionary(tokens, base()))[0]!);
    const pinned = out.split('\n').filter((l) => /--fx-(palette|color|button)-.*(#|rgb|hsl|color\()/.test(l));
    expect(pinned.map((l) => l.trim())).toEqual([
      '--fx-button-primary-background: #0066cc;',
      '--fx-button-primary-focus-ring: #0066cc;',
      '--fx-color-action-primary: #0066cc;',
      '--fx-color-surface-default: #ffffff;',
      '--fx-color-text-default: #333333;',
      '--fx-color-text-on-action: #ffffff;',
      '--fx-palette-accent-500: #0066cc;',
      '--fx-palette-neutral-50: #ffffff;',
      '--fx-palette-neutral-950: #333333;',
    ]);
    // The shadow colour goes through Style Dictionary's own colour code as well.
    expect(out).toContain('--fx-shadow-raised: 0px 2px 4px 0px rgb(20% 20% 20%);');
  });

  it('isUiToken drops primitives', async () => {
    const files = await runStyleDictionary(tokens, base({ files: [{ destination: 'a.css', format: 'css/variables', filter: isUiToken }] }));
    const out = text(files[0]!);
    expect(out).not.toContain('--fx-palette-');
    expect(out).toContain('--fx-color-text-default');
  });

  it('turns Style Dictionary warnings into errors', async () => {
    const platform = base({
      files: [{ destination: 'a.css', format: 'css/variables', filter: isUiToken, options: { outputReferences: true } }],
    });
    await expect(runStyleDictionary(tokens, platform)).rejects.toThrow(/filtered out token references/);
  });

  it('hooks are per call', async () => {
    const hooks: Hooks = { formats: { 'fx/one': () => 'one\n' } };
    const platform = base({ files: [{ destination: 'a.txt', format: 'fx/one' }] });
    const files = await runStyleDictionary(tokens, platform, hooks);
    expect(text(files[0]!)).toBe('one\n');
    await expect(runStyleDictionary(tokens, platform)).rejects.toThrow();
  });

  it('refuses a destination that is not relative POSIX', async () => {
    for (const platform of [
      base({ buildPath: '../' }),
      base({ buildPath: '', files: [{ destination: '/abs.css', format: 'css/variables' }] }),
      base({ buildPath: '', files: [{ destination: 'a\\b.css', format: 'css/variables' }] }),
    ]) {
      await expect(runStyleDictionary(tokens, platform)).rejects.toBeInstanceOf(HarnessError);
    }
  });

  it('refuses non-text output', async () => {
    const hooks = { formats: { 'fx/obj': () => ({}) } } as unknown as Hooks;
    const platform = base({ files: [{ destination: 'a.txt', format: 'fx/obj' }] });
    await expect(runStyleDictionary(tokens, platform, hooks)).rejects.toBeInstanceOf(HarnessError);
  });

  it('does not mutate the input map', async () => {
    const before = structuredClone(tokens);
    await runStyleDictionary(tokens, base());
    expect(tokens).toEqual(before);
  });

  it('refuses an own __proto__ key in token data', async () => {
    const poisoned = new Map(tokens);
    const value = JSON.parse('{"__proto__":{"polluted":true},"colorSpace":"srgb","components":[0,0,0]}');
    poisoned.set('color.evil', { name: 'color.evil', type: 'color', tier: 'semantic', value });
    await expect(runStyleDictionary(poisoned, base())).rejects.toBeInstanceOf(HarnessError);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('refuses a token name that would not be a plain path', async () => {
    const bad = new Map(tokens);
    bad.set('__proto__.x', { name: '__proto__.x', type: 'dimension', tier: 'semantic', value: { value: 1, unit: 'px' } });
    await expect(runStyleDictionary(bad, base())).rejects.toBeInstanceOf(HarnessError);
  });
});

describe('fixture output', () => {
  it('writes one CSS file per permutation', async () => {
    const config = await loadConfig(fixtureRoot);
    expect(fixtureAdapter.platform).toBe('web');
    expect(fixtureAdapter.tokenOutput).toBe(fixtureOutput);
    const files = await fixtureOutput.generate(source.set, config);
    expect(files.map((f) => f.path)).toEqual([
      'dist/fixture/fixture-a-light.css',
      'dist/fixture/fixture-a-dark.css',
      'dist/fixture/fixture-b-light.css',
      'dist/fixture/fixture-b-dark.css',
    ]);
    for (const f of files) {
      expect(text(f)).toContain('--fx-color-text-default:');
      expect(text(f)).not.toContain('--fx-palette-');
    }
  });
});
