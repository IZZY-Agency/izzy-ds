// Token documents and names in this suite are test inputs (test/fixtures/tokens/basic), not a real brand.
import fs from 'node:fs';
import path from 'node:path';
import StyleDictionary from 'style-dictionary';
import type { FormatFn, Hooks, PlatformConfig as SdPlatformConfig } from 'style-dictionary/types';
import { resolveReferences } from 'style-dictionary/utils';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import type { GeneratedFile, ResolvedToken } from '../../src/core/seams.js';
import { toHex, toSrgb } from '../../src/tokens/color.js';
import { HarnessError, isUiToken, runStyleDictionary } from '../../src/tokens/style-dictionary.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { fixtureAdapter, fixtureOutput } from '../fixtures/tokens/fixture-output.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { tempDir } from '../helpers/temp.js';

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
afterAll(() => {
  fs.rmSync(fixtureRoot, { recursive: true, force: true });
});
afterEach(() => {
  process.chdir(cwd);
  fs.rmSync(scratch, { recursive: true, force: true });
});
beforeEach(() => {
  cwd = process.cwd();
  scratch = tempDir('izzy-ds-sd-');
  process.chdir(scratch);
});

const base = (over: Partial<SdPlatformConfig> = {}): SdPlatformConfig => ({
  transformGroup: 'css',
  prefix: 'fx',
  buildPath: 'tokens-dist/fixture/',
  files: [{ destination: 'a.css', format: 'css/variables' }],
  ...over,
});
const text = (f: GeneratedFile) => (typeof f.contents === 'string' ? f.contents : Buffer.from(f.contents).toString('utf8'));

describe('runStyleDictionary', () => {
  it('formats in memory', async () => {
    const files = await runStyleDictionary(tokens, base());
    expect(files).toHaveLength(1);
    expect(files[0]!.path).toBe('tokens-dist/fixture/a.css');
    expect(text(files[0]!)).toContain('--fx-color-text-default: #333333;');
    expect(text(files[0]!)).toContain('--fx-space-inline-md: 12px;');
    expect(fs.readdirSync(scratch)).toEqual([]);
  });

  it('keeps aliases as references', async () => {
    const files = await runStyleDictionary(tokens, base({ files: [{ destination: 'a.css', format: 'css/variables', options: { outputReferences: true } }] }));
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
    await expect(runStyleDictionary(tokens, platform)).rejects.toThrow(/Can't find format: fx\/one/);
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

class CustomError extends Error {
  override name = 'CustomError';
}
const tok = (name: string, over: Partial<ResolvedToken> = {}): ResolvedToken => ({
  name,
  type: 'dimension',
  tier: 'semantic',
  value: { value: 1, unit: 'px' },
  ...over,
});
const only = (...ts: ResolvedToken[]) => new Map(ts.map((t) => [t.name, t]));

describe('colour fidelity', () => {
  // Test inputs: one colour per DTCG colour space, plus the cases where Style Dictionary's own colour library
  // (colorjs 0.5.2) and ours (0.7.1) disagree: rec2020, out-of-gamut display-p3 with a hex fallback, 'none', alpha.
  const colours: [string, Record<string, unknown>][] = [
    ['srgb', { colorSpace: 'srgb', components: [0.2, 0.4, 0.6] }],
    ['srgb-linear', { colorSpace: 'srgb-linear', components: [0.2, 0.4, 0.6] }],
    ['hsl', { colorSpace: 'hsl', components: [210, 50, 40] }],
    ['hwb', { colorSpace: 'hwb', components: [210, 20, 30] }],
    ['lab', { colorSpace: 'lab', components: [50, 20, -30] }],
    ['lch', { colorSpace: 'lch', components: [50, 40, 250] }],
    ['oklab', { colorSpace: 'oklab', components: [0.6, 0.05, -0.1] }],
    ['oklch', { colorSpace: 'oklch', components: [0.6, 0.15, 250] }],
    ['display-p3', { colorSpace: 'display-p3', components: [0.3, 0.5, 0.7] }],
    ['a98-rgb', { colorSpace: 'a98-rgb', components: [0.3, 0.5, 0.7] }],
    ['prophoto-rgb', { colorSpace: 'prophoto-rgb', components: [0.3, 0.5, 0.7] }],
    ['rec2020', { colorSpace: 'rec2020', components: [0.4, 0.5, 0.6] }],
    ['xyz-d65', { colorSpace: 'xyz-d65', components: [0.2, 0.25, 0.3] }],
    ['xyz-d50', { colorSpace: 'xyz-d50', components: [0.2, 0.25, 0.3] }],
    ['p3 out of gamut with hex fallback', { colorSpace: 'display-p3', components: [0, 1, 0], hex: '#00ff00' }],
    ['oklch out of gamut', { colorSpace: 'oklch', components: [0.8, 0.4, 150] }],
    ['none component', { colorSpace: 'srgb', components: [0.5, 'none', 0.25] }],
    ['hsl with none hue', { colorSpace: 'hsl', components: ['none', 0, 50] }],
    ['alpha', { colorSpace: 'srgb', components: [0.1, 0.2, 0.3], alpha: 0.5 }],
  ];
  it.each(colours)('ships the checked colour for %s', async (_label, value) => {
    const out = text(
      (await runStyleDictionary(only(tok('color.probe', { type: 'color', value })), base({ files: [{ destination: 'c.css', format: 'css/variables' }] })))[0]!,
    );
    const rgb = toSrgb(value as never);
    // Style Dictionary writes a translucent colour as rgba(); the numbers must still be the checked ones.
    const expected =
      rgb.alpha < 1
        ? `rgba(${Math.round(rgb.r * 255)}, ${Math.round(rgb.g * 255)}, ${Math.round(rgb.b * 255)}, ${rgb.alpha})`
        : toHex(rgb);
    expect(out).toContain(`--fx-color-probe: ${expected};`);
  });

  it('ships the checked 8-bit colour: the grey and the alpha a platform stores', async () => {
    const ship = async (value: Record<string, unknown>) =>
      text((await runStyleDictionary(only(tok('color.probe', { type: 'color', value })), base({ files: [{ destination: 'c.css', format: 'css/variables' }] })))[0]!);
    // srgb 0.465 measures 4.505:1 unquantised but ships as #777777 (4.478:1); toSrgb now checks #777777.
    const grey = { colorSpace: 'srgb', components: [0.465, 0.465, 0.465] };
    expect(await ship(grey)).toContain(`--fx-color-probe: ${toHex(toSrgb(grey as never))};`);
    expect(toHex(toSrgb(grey as never))).toBe('#777777');
    // Alpha 0.5 is stored as 128/255, and that is what is checked and written.
    expect(await ship({ colorSpace: 'srgb', components: [0.1, 0.2, 0.3], alpha: 0.5 })).toContain('--fx-color-probe: rgba(26, 51, 77, 0.5019607843137255);');
  });

  it('also normalises colours inside composites', async () => {
    const shadow = tok('shadow.probe', {
      type: 'shadow',
      value: { color: { colorSpace: 'rec2020', components: [0.4, 0.5, 0.6] }, offsetX: { value: 0, unit: 'px' }, offsetY: { value: 2, unit: 'px' }, blur: { value: 4, unit: 'px' }, spread: { value: 0, unit: 'px' } },
    });
    const out = text((await runStyleDictionary(only(shadow), base()))[0]!);
    const c = toSrgb({ colorSpace: 'rec2020', components: [0.4, 0.5, 0.6] });
    const got = /rgb\(([\d.]+)% ([\d.]+)% ([\d.]+)%\)/.exec(out)!.slice(1).map(Number);
    [c.r, c.g, c.b].forEach((v, i) => expect(got[i]).toBeCloseTo(v * 100, 1));
  });
});

describe('errors', () => {
  it('HarnessError takes (message, options)', () => {
    const cause = new Error('inner');
    const err = new HarnessError('outer', { cause });
    expect(err.name).toBe('HarnessError');
    expect(err.cause).toBe(cause);
  });

  it.each([
    ['a format', { formats: { 'fx/boom': () => { throw new CustomError('format boom'); } } }, 'fx/boom', undefined],
    ['a filter', { filters: { 'fx/boom': () => { throw new CustomError('filter boom'); } } }, 'css/variables', 'fx/boom'],
    ['a transform', { transforms: { 'fx/boom': { type: 'value', transform: () => { throw new CustomError('transform boom'); } } } }, 'css/variables', undefined],
  ] as const)('keeps the class of an error thrown from %s', async (kind, hooks, format, filter) => {
    const platform = base({
      transforms: kind === 'a transform' ? ['fx/boom'] : undefined,
      transformGroup: kind === 'a transform' ? undefined : 'css',
      files: [{ destination: 'a.txt', format, ...(filter ? { filter } : {}) }],
    } as never);
    const err = await runStyleDictionary(tokens, platform, hooks as unknown as Hooks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomError);
  });

  it('surfaces a message thrown by a hook transform', async () => {
    const hooks = {
      transforms: { 'fx/unit': { type: 'value', filter: (t: { path: string[] }) => t.path.join('.') === 'space.2', transform: () => { throw new Error('space.2: unsupported unit'); } } },
    } as unknown as Hooks;
    const platform = base({ transformGroup: undefined, transforms: ['attribute/cti', 'name/kebab', 'fx/unit'] } as never);
    await expect(runStyleDictionary(tokens, platform, hooks)).rejects.toThrow('space.2: unsupported unit');
  });

  it('names the token of a broken reference', async () => {
    const broken = only(tok('space.a', { aliasOf: 'space.missing' }));
    const err = await runStyleDictionary(broken, base()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as Error).message).toContain('space.a');
    expect((err as Error).message).toContain('space.missing');
  });

  it('names the filtered-out tokens that are referenced', async () => {
    const platform = base({ files: [{ destination: 'a.css', format: 'css/variables', filter: isUiToken, options: { outputReferences: true } }] });
    const err = await runStyleDictionary(tokens, platform).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as Error).message).toMatch(/filtered out token references/);
    expect((err as Error).message).toContain('palette.neutral.950');
  });

  it('forces silent, erroring logs whatever the platform asks', async () => {
    const platform = base({
      log: { warnings: 'disabled', verbosity: 'verbose' },
      files: [{ destination: 'a.css', format: 'css/variables', filter: isUiToken, options: { outputReferences: true } }],
    });
    await expect(runStyleDictionary(tokens, platform)).rejects.toThrow(/filtered out token references/);
  });

  it('refuses a nested run without deadlocking', async () => {
    const hooks = {
      formats: { 'fx/nested': async () => { await runStyleDictionary(tokens, base()); return 'x'; } },
    } as unknown as Hooks;
    const err = await runStyleDictionary(tokens, base({ files: [{ destination: 'a.txt', format: 'fx/nested' }] }), hooks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HarnessError);
    expect((err as Error).message).toContain('runStyleDictionary called from inside a run');
  });

  it('a failed run does not poison the next one', async () => {
    const bad = base({ files: [{ destination: 'a.css', format: 'css/variables', filter: isUiToken, options: { outputReferences: true } }] });
    await expect(runStyleDictionary(tokens, bad)).rejects.toThrow();
    const files = await runStyleDictionary(tokens, base());
    expect(text(files[0]!)).toContain('--fx-color-text-default: #333333;');
  });
});

describe('hook guards', () => {
  // Test inputs: four small dimension tokens, not real design tokens.
  const four = () => only(tok('space.a'), tok('space.b'), tok('space.c'), tok('space.d'));
  const named = (n: string) => (t: { path: string[] }) => t.path.join('.') === n;
  const twoFaults = {
    transforms: {
      'fx/boom': { type: 'value', filter: named('space.a'), transform: () => { throw new CustomError('boom'); } },
      'fx/filterboom': { type: 'value', filter: () => { throw new CustomError('filter boom'); }, transform: (t: { $value: unknown }) => t.$value },
    },
  } as unknown as Hooks;
  const withTransforms = (...names: string[]) => base({ transformGroup: undefined, transforms: ['attribute/cti', 'name/kebab', ...names] } as never);

  it('a throwing transform filter plus a transform error rejects with the caller error, and the next run is clean', async () => {
    const platform = withTransforms('fx/boom', 'fx/filterboom');
    const err = await runStyleDictionary(four(), platform, twoFaults).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomError);
    expect((err as Error).message).toBe('boom');
    const files = await runStyleDictionary(tokens, base());
    expect(text(files[0]!)).toContain('--fx-color-text-default: #333333;');
  });

  it('a transform filter that throws on its own rejects with the caller error unchanged', async () => {
    const hooks = {
      transforms: { 'fx/filterboom': { type: 'value', filter: () => { throw new CustomError('filter boom'); }, transform: (t: { $value: unknown }) => t.$value } },
    } as unknown as Hooks;
    const err = await runStyleDictionary(four(), withTransforms('fx/filterboom'), hooks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomError);
    expect((err as Error).message).toBe('filter boom');
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
  });

  it('a format sees the file as this', async () => {
    let seen: unknown;
    const hooks = { formats: { 'fx/this': function (this: { destination?: string }) { seen = this.destination; return 'x'; } } } as unknown as Hooks;
    await runStyleDictionary(tokens, base({ files: [{ destination: 'a.txt', format: 'fx/this' }] }), hooks);
    expect(seen).toBe('a.txt');
  });

  it('a transform sees the same this Style Dictionary passes it', async () => {
    // Style Dictionary calls transform as a method of the registered transform entry, so this.type is the entry's type.
    const seen: unknown[] = [];
    const hooks = {
      transforms: { 'fx/probe': { type: 'value', filter: () => true, transform: function (this: { type?: string }, t: { $value: unknown }) { seen.push(this?.type); return t.$value; } } },
    } as unknown as Hooks;
    await runStyleDictionary(four(), withTransforms('fx/probe'), hooks);
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['value']));
  });

  it('a guarded format keeps its own properties', async () => {
    // Style Dictionary reads `format.nested` off the registered function (it only changes its success log, which is
    // silent here), so the property is observed with a getter: copying it onto the wrapper reads it.
    let reads = 0;
    const fmt = () => 'x';
    Object.defineProperty(fmt, 'nested', { enumerable: true, get: () => { reads++; return true; } });
    const hooks = { formats: { 'fx/props': fmt } } as unknown as Hooks;
    const files = await runStyleDictionary(tokens, base({ files: [{ destination: 'a.txt', format: 'fx/props' }] }), hooks);
    expect(text(files[0]!)).toBe('x');
    expect(reads).toBeGreaterThan(0);
  });
});

describe('output', () => {
  it('does not depend on the order of the input map', async () => {
    const reversed = new Map([...tokens].reverse());
    expect(await runStyleDictionary(reversed, base())).toEqual(await runStyleDictionary(tokens, base()));
  });

  it('writes typography as a CSS font shorthand', async () => {
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-typography-body: 400 16px/1.5 system-ui, sans-serif;');
  });

  it('lets a caller hook replace the shorthand transform', async () => {
    const hooks = {
      transforms: { 'typography/css/shorthand': { type: 'value', transitive: true, filter: (t: { $type?: string }) => t.$type === 'typography', transform: () => 'REPLACED' } },
    } as unknown as Hooks;
    expect(text((await runStyleDictionary(tokens, base(), hooks))[0]!)).toContain('--fx-typography-body: REPLACED;');
  });

  // Plan 4 note: with warnings as errors, a file whose filter matches no tokens throws "No tokens for <dest>"
  // unless emitEmptyFiles is set.
  it('throws for a file whose filter matches nothing, unless emitEmptyFiles is set', async () => {
    const none = (emit?: boolean) => base({ ...(emit ? { emitEmptyFiles: true } : {}), files: [{ destination: 'a.css', format: 'css/variables', filter: () => false }] });
    await expect(runStyleDictionary(tokens, none())).rejects.toThrow(/No tokens for/);
    await expect(runStyleDictionary(tokens, none(true))).resolves.toHaveLength(1);
  });
});

describe('fixture output', () => {
  it('writes one CSS file per permutation', async () => {
    const config = await loadConfig(fixtureRoot);
    expect(fixtureAdapter.platform).toBe('web');
    expect(fixtureAdapter.tokenOutput).toBe(fixtureOutput);
    const files = await fixtureOutput.generate(source.set, config);
    expect(files.map((f) => f.path)).toEqual([
      'tokens-dist/fixture/fixture-a-light.css',
      'tokens-dist/fixture/fixture-a-dark.css',
      'tokens-dist/fixture/fixture-b-light.css',
      'tokens-dist/fixture/fixture-b-dark.css',
    ]);
    for (const f of files) {
      expect(text(f)).toContain('--fx-color-text-default:');
      expect(text(f)).not.toContain('--fx-palette-');
    }
  });
});

// The built-in css/variables format, for hooks that run it and then do something else.
const cssVariables = StyleDictionary.hooks.formats['css/variables'] as FormatFn;
// A file whose references point at filtered-out primitives: css/variables records them in Style Dictionary's warning
// store, and with warnings as errors the run fails after the format returns.
const filteredRefs = (format: string) => ({ destination: 'a.css', format, filter: isUiToken, options: { outputReferences: true } });
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const ticks = async (n: number) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 1));
};

describe('warning store cleanup', () => {
  it('a format that leaves warnings and throws does not fail the next run', async () => {
    // The format records filtered-out references, then throws before Style Dictionary counts them.
    const hooks = {
      formats: {
        'fx/leaky': async function (this: unknown, args: Parameters<FormatFn>[0]) {
          await cssVariables.call(this, args);
          throw new CustomError('after the warnings');
        },
      },
    } as unknown as Hooks;
    const err = await runStyleDictionary(tokens, base({ files: [filteredRefs('fx/leaky')] }), hooks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CustomError);
    expect((err as Error).message).toBe('after the warnings');
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
  });

  it('a run that stops at its reference errors does not leave its transform errors behind', async () => {
    // Test inputs: a value Style Dictionary reads as a broken reference, and a hook transform that throws. Style
    // Dictionary throws for the references before it counts the transform errors.
    const broken = only(tok('space.a'), tok('font.x', { type: 'fontFamily', value: '{nope.nope}' }));
    const hooks = {
      transforms: { 'fx/boom': { type: 'value', filter: (t: { path: string[] }) => t.path.join('.') === 'space.a', transform: () => { throw new CustomError('boom'); } } },
    } as unknown as Hooks;
    const platform = base({ transformGroup: undefined, transforms: ['attribute/cti', 'name/kebab', 'fx/boom'] } as never);
    expect(await runStyleDictionary(broken, platform, hooks).catch((e: unknown) => e)).toBeInstanceOf(CustomError);
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
  });

  it('a run that succeeds but leaves a warning in the store does not fail the next run', async () => {
    // The format looks up a reference that doesn't exist, asking Style Dictionary to collect the warning for later.
    // No later step of this run counts that kind, so the run succeeds and the warning stays in the store.
    const hooks = {
      formats: {
        'fx/lookup': (args: Parameters<FormatFn>[0]) => {
          resolveReferences('{nope.nope}', args.dictionary.tokens, { usesDtcg: true, warnImmediately: false });
          return 'x';
        },
      },
    } as unknown as Hooks;
    expect(await runStyleDictionary(tokens, base({ files: [{ destination: 'a.txt', format: 'fx/lookup' }] }), hooks)).toHaveLength(1);
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
  });
});

describe('queue release', () => {
  it('waits for every file of a failed run before the next run formats', async () => {
    const log: string[] = [];
    const gate = deferred();
    const suspended = deferred();
    const hooks = {
      formats: {
        'fx/wait': async () => {
          log.push('suspended format starts');
          suspended.resolve();
          await gate.promise;
          log.push('suspended format settles');
          return 'a';
        },
        'fx/throw': () => {
          throw new CustomError('one file throws');
        },
      },
    } as unknown as Hooks;
    const failed = runStyleDictionary(tokens, base({ files: [{ destination: 'a.txt', format: 'fx/wait' }, { destination: 'b.txt', format: 'fx/throw' }] }), hooks).catch(
      (e: unknown) => e,
    );
    const next = runStyleDictionary(tokens, base({ files: [{ destination: 'c.txt', format: 'fx/next' }] }), {
      formats: { 'fx/next': () => (log.push('next run formats'), 'c') },
    } as unknown as Hooks);
    await suspended.promise;
    await ticks(50); // time enough for a released queue to start the next run and format
    gate.resolve();
    expect(await failed).toBeInstanceOf(CustomError);
    await next;
    expect(log).toEqual(['suspended format starts', 'suspended format settles', 'next run formats']);
  });

  it('waits for a file whose format starts only after another file failed', async () => {
    // File b's filter holds it back until the test opens the gate, so its format is called after file a's filter
    // has failed the run: waiting only for the formats already called would release the queue too early.
    const log: string[] = [];
    const gate = deferred();
    const hooks = {
      filters: {
        'fx/throw': () => {
          throw new CustomError('filter throws');
        },
        'fx/held': async () => {
          await gate.promise;
          return true;
        },
      },
      formats: { 'fx/late': () => (log.push('late format'), 'b') },
    } as unknown as Hooks;
    const files = [
      { destination: 'a.css', format: 'css/variables', filter: 'fx/throw' },
      { destination: 'b.txt', format: 'fx/late', filter: 'fx/held' },
    ];
    const failed = runStyleDictionary(tokens, base({ files }), hooks).catch((e: unknown) => e);
    const next = runStyleDictionary(tokens, base({ files: [{ destination: 'c.txt', format: 'fx/next' }] }), {
      formats: { 'fx/next': () => (log.push('next run formats'), 'c') },
    } as unknown as Hooks);
    await ticks(50);
    gate.resolve();
    expect(await failed).toBeInstanceOf(CustomError);
    await next;
    expect(log).toEqual(['late format', 'next run formats']);
  });

  it('waits for a filter call still pending after another call of it failed the file', async () => {
    // Style Dictionary runs a file's filter on every token through Promise.all: the file fails as soon as space.a's
    // call rejects, while space.b's call is suspended. When it resumes it adds a warning to the store.
    const log: string[] = [];
    const gate = deferred();
    const hooks = {
      filters: {
        'fx/two': async (t: { path: string[] }) => {
          const name = t.path.join('.');
          if (name === 'space.a') throw new CustomError('space.a filter rejects');
          if (name === 'space.b') {
            await gate.promise;
            resolveReferences('{missing}', {}, { usesDtcg: true, warnImmediately: false });
            log.push('pending filter settles');
          }
          return true;
        },
      },
    } as unknown as Hooks;
    const failed = runStyleDictionary(only(tok('space.a'), tok('space.b')), base({ files: [{ destination: 'a.css', format: 'css/variables', filter: 'fx/two' }] }), hooks).catch(
      (e: unknown) => e,
    );
    const next = runStyleDictionary(tokens, base({ files: [{ destination: 'c.txt', format: 'fx/next' }] }), {
      formats: { 'fx/next': () => (log.push('next run formats'), 'c') },
    } as unknown as Hooks);
    await ticks(50); // time enough for a released queue to start the next run and format
    gate.resolve();
    expect(await failed).toBeInstanceOf(CustomError);
    await next;
    expect(log).toEqual(['pending filter settles', 'next run formats']);
    expect(text((await runStyleDictionary(tokens, base()))[0]!)).toContain('--fx-color-text-default: #333333;');
  });
});

describe('diagnostic console capture', () => {
  it('captures only the diagnostic run, and passes other logs through', async () => {
    const gate = deferred();
    const paused = deferred();
    let calls = 0;
    // First call: the failing run. Second call: the diagnostic re-run, which pauses until the test lets it go.
    const hooks = {
      formats: {
        'fx/pausing': async function (this: unknown, args: Parameters<FormatFn>[0]) {
          if (++calls === 2) {
            paused.resolve();
            await gate.promise;
          }
          return cssVariables.call(this, args);
        },
      },
    } as unknown as Hooks;
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      const run = runStyleDictionary(tokens, base({ files: [filteredRefs('fx/pausing')] }), hooks).catch((e: unknown) => e);
      await paused.promise;
      console.log('outside the harness');
      gate.resolve();
      const err = await run;
      expect(spy.mock.calls).toEqual([['outside the harness']]);
      expect(err).toBeInstanceOf(HarnessError);
      // Style Dictionary's verbose text names the filtered-out tokens; the diagnostic run captured it.
      expect((err as Error).message).toContain('palette.neutral.950');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('value key order', () => {
  // Test inputs: the same values with their object keys written in two orders.
  const typography = (reversed: boolean) => {
    const size = reversed ? { unit: 'px', value: 16 } : { value: 16, unit: 'px' };
    const parts: [string, unknown][] = [
      ['fontFamily', ['system-ui', 'sans-serif']],
      ['fontSize', size],
      ['fontWeight', 400],
      ['letterSpacing', reversed ? { unit: 'px', value: 0 } : { value: 0, unit: 'px' }],
      ['lineHeight', 1.5],
    ];
    return Object.fromEntries(reversed ? parts.reverse() : parts);
  };
  const set = (reversed: boolean) =>
    only(
      tok('space.a', { value: reversed ? { unit: 'px', value: 8 } : { value: 8, unit: 'px' } }),
      tok('type.body', { type: 'typography', value: typography(reversed) }),
    );
  const json = { transformGroup: undefined, transforms: ['name/kebab'], files: [{ destination: 'a.json', format: 'json/nested' }] } as never;

  it('does not change the bytes of json/nested or css/variables', async () => {
    const jsonOut = await Promise.all([false, true].map(async (r) => text((await runStyleDictionary(set(r), base(json)))[0]!)));
    expect(jsonOut[1]).toBe(jsonOut[0]);
    expect(jsonOut[0]).toContain('"fontFamily": [\n        "system-ui",\n        "sans-serif"\n      ]'); // array order kept
    const cssOut = await Promise.all([false, true].map(async (r) => text((await runStyleDictionary(set(r), base()))[0]!)));
    expect(cssOut[1]).toBe(cssOut[0]);
  });
});
