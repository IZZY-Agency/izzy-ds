// Contrast pairs in every permutation. Token sets here are test inputs built from literal colours, not a real brand;
// the fixture is test/fixtures/tokens/basic.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coreChecks } from '../../src/check/core-checks.js';
import { loadConfig } from '../../src/core/config.js';
import type { CoreCheckContext, ResolvedSet, ResolvedToken } from '../../src/core/seams.js';
import {
  CONTRAST_PATH,
  THRESHOLDS,
  checkContrast,
  contrastCheck,
  loadContrastPairs,
  type ContrastPair,
} from '../../src/tokens/contrast.js';
import { KitFileError } from '../../src/tokens/errors.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
beforeEach(async () => {
  root = await copyFixture('basic');
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

async function contextFor(): Promise<CoreCheckContext> {
  return { root, config: await loadConfig(root), registry: null, specs: [], tier: 'pr', scope: { all: true } };
}

const hex = (h: string, alpha?: number): unknown => {
  const n = parseInt(h.slice(1), 16);
  return {
    colorSpace: 'srgb',
    components: [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255],
    ...(alpha !== undefined ? { alpha } : {}),
  };
};
const colour = (name: string, value: unknown, tier: ResolvedToken['tier'] = 'semantic'): ResolvedToken => ({
  name,
  type: 'color',
  tier,
  value,
});
function setOf(tokens: ResolvedToken[], perms: [string, string][] = [['b', 'light']]): ResolvedSet {
  return {
    brands: [...new Set(perms.map((p) => p[0]))],
    appearances: [...new Set(perms.map((p) => p[1]))],
    defaultPermutation: { brand: perms[0]![0], appearance: perms[0]![1] },
    permutations: perms.map(([brand, appearance]) => ({
      input: { brand, appearance },
      tokens: new Map(tokens.map((t) => [t.name, t])),
    })),
  };
}
const pair = (use: ContrastPair['use']): ContrastPair[] => [{ foreground: 'color.fg', background: 'color.bg', use }];
const run = (fg: unknown, bg: unknown, use: ContrastPair['use'], level: 'AA' | 'AAA' = 'AA') =>
  checkContrast(setOf([colour('color.fg', fg), colour('color.bg', bg)]), pair(use), level);

describe('THRESHOLDS', () => {
  it('holds the WCAG 2.2 values', () => {
    expect(THRESHOLDS).toEqual({
      AA: { body: 4.5, 'large-text': 3, ui: 3 },
      AAA: { body: 7, 'large-text': 4.5, ui: 3 },
    });
  });
});

describe('checkContrast', () => {
  it('#767676 on #ffffff passes for body', () => {
    const [u, ...rest] = run(hex('#767676'), hex('#ffffff'), 'body');
    expect(rest).toEqual([]);
    expect(u).toMatchObject({ unit: 'core:contrast:b/light:color.fg~color.bg', scope: 'core', stage: 'spec', outcome: 'pass', findings: [] });
  });

  it('#777777 fails body with 4.47:1 and passes large-text', () => {
    const [u] = run(hex('#777777'), hex('#ffffff'), 'body');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings).toEqual([
      {
        rule: 'core/contrast',
        scope: 'core',
        stage: 'spec',
        file: 'tokens/contrast.json',
        symbol: 'color.fg~color.bg',
        snippet: 'color.fg on color.bg @ b/light',
        message: 'color.fg on color.bg is 4.47:1 in b/light; body needs 4.5:1 (WCAG 2.2 AA)',
      },
    ]);
    expect(run(hex('#777777'), hex('#ffffff'), 'large-text')[0]!.outcome).toBe('pass');
  });

  it('#959595 fails ui (2.99:1); #949494 passes', () => {
    const [u] = run(hex('#959595'), hex('#ffffff'), 'ui');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings[0]!.message).toContain('2.99:1');
    expect(run(hex('#949494'), hex('#ffffff'), 'ui')[0]!.outcome).toBe('pass');
  });

  it('AAA: #767676 fails body (needs 7:1)', () => {
    const [u] = run(hex('#767676'), hex('#ffffff'), 'body', 'AAA');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings[0]!.message).toContain('body needs 7:1 (WCAG 2.2 AAA)');
  });

  it('black at alpha 0.5 on white fails body with 4.00:1 and passes large-text', () => {
    // Alpha ships on the 8-bit grid (128/255), so the blend is exactly 127/255 (#7f7f7f): 4.004:1.
    const [u] = run(hex('#000000', 0.5), hex('#ffffff'), 'body');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings[0]!.message).toContain('4.00:1');
    expect(run(hex('#000000', 0.5), hex('#ffffff'), 'large-text')[0]!.outcome).toBe('pass');
  });

  it('a translucent background fails with the translucent message', () => {
    const [u] = run(hex('#000000'), hex('#ffffff', 0.5), 'body');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings[0]!.message).toBe('background color.bg is translucent; contrast needs an opaque surface');
  });

  it('gives one unit per permutation and pair', () => {
    const set = setOf([colour('color.fg', hex('#000000')), colour('color.bg', hex('#ffffff'))], [
      ['a', 'light'],
      ['a', 'dark'],
      ['b', 'light'],
    ]);
    expect(checkContrast(set, pair('body'), 'AA').map((u) => u.unit)).toEqual([
      'core:contrast:a/light:color.fg~color.bg',
      'core:contrast:a/dark:color.fg~color.bg',
      'core:contrast:b/light:color.fg~color.bg',
    ]);
  });

  it('a pair naming a primitive is an error unit naming the field', () => {
    const set = setOf([colour('palette.neutral.950', hex('#000000'), 'primitive'), colour('color.surface.default', hex('#ffffff'))]);
    const units = checkContrast(set, [{ foreground: 'palette.neutral.950', background: 'color.surface.default', use: 'body' }], 'AA');
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:contrast:palette.neutral.950~color.surface.default', outcome: 'error', findings: [] });
    expect(units[0]!.detail).toContain('pairs[0].foreground');
    expect(units[0]!.detail).toBe(
      'tokens/contrast.json: pairs[0].foreground: palette.neutral.950 is not a semantic or component colour token',
    );
  });

  it('a missing or non-colour token is also an error unit', () => {
    const set = setOf([colour('color.fg', hex('#000000')), { name: 'size.x', type: 'dimension', tier: 'semantic', value: {} }]);
    const units = checkContrast(set, [{ foreground: 'color.fg', background: 'size.x', use: 'ui' }], 'AA');
    expect(units).toHaveLength(1);
    expect(units[0]!.detail).toContain('pairs[0].background: size.x');
  });
});

describe('checkContrast review fixes', () => {
  it('a bad pair does not hide the other pairs', () => {
    const set = setOf([colour('color.fg', hex('#777777')), colour('color.bg', hex('#ffffff'))], [
      ['a', 'light'],
      ['a', 'dark'],
    ]);
    const units = checkContrast(
      set,
      [
        { foreground: 'color.fg', background: 'color.missing', use: 'body' },
        { foreground: 'color.fg', background: 'color.bg', use: 'body' },
      ],
      'AA',
    );
    expect(units.map((u) => [u.unit, u.outcome])).toEqual([
      ['core:contrast:color.fg~color.missing', 'error'],
      ['core:contrast:a/light:color.fg~color.bg', 'fail'],
      ['core:contrast:a/dark:color.fg~color.bg', 'fail'],
    ]);
  });

  it('never prints a failing ratio as the threshold', () => {
    // Test input: #288479 on white is 4.4999999275:1, the closest 8-bit colour below 4.5 (colours ship on the 8-bit
    // grid, so no checked ratio sits closer to the threshold than this).
    const [u] = run(hex('#288479'), hex('#ffffff'), 'body');
    expect(u!.outcome).toBe('fail');
    expect(u!.findings[0]!.message).toContain('is 4.49:1 in');
  });
});

describe('loadContrastPairs', () => {
  it('reads the fixture file', async () => {
    expect(CONTRAST_PATH).toBe('tokens/contrast.json');
    expect(await loadContrastPairs(root)).toHaveLength(2);
  });
  it('returns null when the file is absent', async () => {
    fs.rmSync(path.join(root, CONTRAST_PATH));
    expect(await loadContrastPairs(root)).toBeNull();
  });
  it('throws KitFileError on an invalid schema', async () => {
    fs.writeFileSync(path.join(root, CONTRAST_PATH), JSON.stringify({ version: 1, pairs: [] }));
    await expect(loadContrastPairs(root)).rejects.toBeInstanceOf(KitFileError);
  });
});

describe('contrastCheck', () => {
  it("the fixture's eight units pass", async () => {
    const units = await contrastCheck.run(await contextFor());
    expect(units).toHaveLength(8);
    expect(units.every((u) => u.outcome === 'pass' && u.findings.length === 0)).toBe(true);
    expect(new Set(units.map((u) => u.unit)).size).toBe(8);
    expect(contrastCheck).toMatchObject({ name: 'tokens-contrast', stage: 'spec' });
  });

  it('an invalid contrast.json is one error unit', async () => {
    fs.writeFileSync(path.join(root, CONTRAST_PATH), JSON.stringify({ version: 1, pairs: [] }));
    const units = await contrastCheck.run(await contextFor());
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:contrast', outcome: 'error' });
    expect(units[0]!.detail!.startsWith('tokens/contrast.json: ')).toBe(true);
  });

  // W1 Next.js run (L3): a missing file was reported as one that "declares no pairs".
  it('no contrast.json is one not-run unit that says the file is missing', async () => {
    fs.rmSync(path.join(root, CONTRAST_PATH));
    const units = await contrastCheck.run(await contextFor());
    expect(units).toEqual([
      {
        unit: 'core:contrast', scope: 'core', stage: 'spec', outcome: 'not-run', findings: [],
        detail: 'tokens/contrast.json is missing; strict needs the pairs it declares (see the setup guide)',
      },
    ]);
  });

  it('an empty pair list is an error naming the field, not a missing file', async () => {
    fs.writeFileSync(path.join(root, CONTRAST_PATH), JSON.stringify({ version: 1, pairs: [] }));
    const units = await contrastCheck.run(await contextFor());
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ unit: 'core:contrast', outcome: 'error' });
    expect(units[0]!.detail).toMatch(/^tokens\/contrast\.json: pairs: /);
    expect(units[0]!.detail).not.toContain('missing');
  });

  it('is listed in coreChecks', () => {
    expect(coreChecks).toContain(contrastCheck);
  });
});
