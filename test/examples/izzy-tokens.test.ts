// The IZZY example's token source (Plan 4 Tasks 17-18). Every value is IZZY's real brand: izzy.agency at b078e5c, or an
// owner decision of 2026-10-26. Nothing here is a test input.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/core/config.js';
import { isValidTokenName } from '../../src/core/names.js';
import type { ResolvedSet, ResolvedToken } from '../../src/core/seams.js';
import { STANDARD_TOKENS } from '../../src/core/standard-tokens.js';
import { toHex, type DtcgColor } from '../../src/tokens/color.js';
import { parseTokenDocument, RESERVED_SEGMENTS } from '../../src/tokens/dtcg.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const TOKENS = path.join(EXAMPLE, 'tokens');

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Every *.tokens.json under examples/izzy/tokens, repo-relative to the example. */
function tokenFiles(dir = TOKENS): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = path.join(dir, e.name);
    if (e.isDirectory()) return tokenFiles(at);
    return e.name.endsWith('.tokens.json') ? [path.relative(EXAMPLE, at).split(path.sep).join('/')] : [];
  });
}
const readJson = (file: string): unknown => JSON.parse(readFileSync(path.join(EXAMPLE, file), 'utf8'));

/** Each token's own $description, by file and name. */
function descriptions(file: string): { name: string; description: unknown }[] {
  const out: { name: string; description: unknown }[] = [];
  const walk = (node: Json, at: string[]) => {
    if (Object.hasOwn(node, '$value')) {
      out.push({ name: at.join('.'), description: node.$description });
      return;
    }
    for (const [k, v] of Object.entries(node)) if (!k.startsWith('$') && isRecord(v)) walk(v, [...at, k]);
  };
  walk(readJson(file) as Json, []);
  return out;
}

/**
 * The palette slot's tone: round(CIELAB L*), reference white D65, from Y = the WCAG 2.x relative luminance (sRGB
 * linearised, 0.2126 R + 0.7152 G + 0.0722 B), the Y the contrast ratios use. The plan's slot names were derived this
 * way. A D50 Lab (colorjs.io's `lab`, CSS `lab()`) gives other tones for four slots, e.g. #f87171 64.74 -> 65.
 */
function tone(hex: string): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const f = y > 216 / 24389 ? Math.cbrt(y) : ((24389 / 27) * y + 16) / 116;
  return Math.round(116 * f - 16);
}

// The plan's tables (Tasks 17-18), copied as the expected values.
const DARK_SLOTS: Record<string, string> = {
  'palette.neutral.3': '#0a0b10',
  'palette.neutral.6': '#101219',
  'palette.neutral.21': '#2e3148',
  'palette.neutral.45': '#626a8a',
  'palette.neutral.61': '#8b92a5',
  'palette.neutral.78': '#bcc1cb',
  'palette.neutral.87': '#dddacf',
  'palette.amber.82': '#f5c542',
  'palette.green.79': '#4ade80',
  'palette.red.64': '#f87171',
};
const DARK: Record<string, string> = {
  'color.surface.page': 'palette.neutral.3',
  'color.surface.raised': 'palette.neutral.6',
  'color.border.divider': 'palette.neutral.21',
  'color.border.control': 'palette.neutral.45',
  'color.text.default': 'palette.neutral.87',
  'color.text.body': 'palette.neutral.78',
  'color.text.muted': 'palette.neutral.61',
  'color.text.link': 'palette.amber.82',
  'color.action.primary': 'palette.amber.82',
  'color.focus.ring': 'palette.amber.82',
  'color.text.on-action': 'palette.neutral.3',
  'color.status.success': 'palette.green.79',
  'color.status.error': 'palette.red.64',
};
// Task 18: option "B · Daylight terminal", owner decision 2026-10-26.
const LIGHT_SLOTS: Record<string, string> = {
  'palette.neutral.39': '#555c76',
  'palette.neutral.55': '#7d84a0',
  'palette.neutral.85': '#cfd3e3',
  'palette.neutral.94': '#eceef5',
  'palette.neutral.100': '#ffffff',
  'palette.amber.40': '#7d5800',
  'palette.green.40': '#1d6b3a',
  'palette.red.37': '#a8261f',
};
const SLOTS = { ...DARK_SLOTS, ...LIGHT_SLOTS };
const LIGHT: Record<string, string> = {
  'color.surface.page': 'palette.neutral.94',
  'color.surface.raised': 'palette.neutral.100',
  'color.border.divider': 'palette.neutral.85',
  'color.border.control': 'palette.neutral.55',
  'color.text.default': 'palette.neutral.6',
  'color.text.body': 'palette.neutral.21',
  'color.text.muted': 'palette.neutral.39',
  'color.text.link': 'palette.amber.40',
  'color.action.primary': 'palette.neutral.6',
  'color.text.on-action': 'palette.amber.82',
  'color.focus.ring': 'palette.neutral.21',
  'color.status.success': 'palette.green.40',
  'color.status.error': 'palette.red.37',
};
// [foreground, background, use, light, dark]: the plan's expected ratios, rounded to the nearest hundredth.
const PAIRS: [string, string, 'body' | 'ui', number, number][] = [
  ['text.default', 'surface.page', 'body', 16.14, 14.05],
  ['text.default', 'surface.raised', 'body', 18.71, 13.37],
  ['text.body', 'surface.page', 'body', 10.98, 10.89],
  ['text.muted', 'surface.page', 'body', 5.7, 6.32],
  ['text.muted', 'surface.raised', 'body', 6.61, 6.02],
  ['text.link', 'surface.page', 'body', 5.54, 12.12],
  ['text.on-action', 'action.primary', 'body', 11.53, 12.12],
  ['action.primary', 'surface.page', 'ui', 16.14, 12.12],
  ['border.control', 'surface.raised', 'ui', 3.7, 3.52],
  ['border.control', 'surface.page', 'ui', 3.19, 3.7],
  ['focus.ring', 'surface.page', 'ui', 10.98, 12.12],
  ['status.success', 'surface.page', 'body', 5.63, 11.28],
  ['status.error', 'surface.page', 'body', 6.12, 7.11],
];
const THRESHOLD = { body: 4.5, ui: 3 };

/** The WCAG 2.x contrast ratio of two opaque #rrggbb colours, unrounded. */
function wcagRatio(fg: string, bg: string): number {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const TARGETS: Record<string, { px: number; description: string }> = {
  'size.target.web': {
    px: 24,
    description:
      'WCAG 2.2 SC 2.5.8 Target Size (Minimum), Level AA: "at least 24 by 24 CSS pixels", https://www.w3.org/TR/WCAG22/#target-size-minimum',
  },
  'size.target.ios': {
    px: 44,
    description:
      'Apple Human Interface Guidelines, Accessibility, Mobility: iOS and iPadOS default control size 44x44 pt, https://developer.apple.com/design/human-interface-guidelines/accessibility',
  },
  'size.target.android': {
    px: 48,
    description:
      'Material 3: androidx.compose.material3 minimumInteractiveComponentSize "Reserves at least 48.dp"; Android Accessibility Help "Touch target size": at least 48x48dp, https://support.google.com/accessibility/android/answer/7101858',
  },
};

let set: ResolvedSet;
beforeAll(async () => {
  set = (await loadTokenSource(EXAMPLE)).set;
});
const permutation = (appearance: string) => set.permutations.find((p) => p.input.brand === 'izzy' && p.input.appearance === appearance)!;
const hexOf = (t: ResolvedToken | undefined) => toHex(t!.value as DtcgColor);

describe('examples/izzy token source', () => {
  it('names every token validly, with no constructor or prototype segment', () => {
    const names = tokenFiles().flatMap((f) => parseTokenDocument(readJson(f), f).map((t) => t.name));
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) {
      expect(isValidTokenName(n), n).toBe(true);
      expect(n.split('.').some((s) => RESERVED_SEGMENTS.includes(s)), n).toBe(false);
    }
  });

  it('gives every token a tier through $extensions["agency.izzy.ds"].tier', () => {
    for (const f of tokenFiles()) for (const t of parseTokenDocument(readJson(f), f)) expect(t.tier, `${f} ${t.name}`).toBeDefined();
  });

  it('gives every token a $description that names its source', () => {
    for (const f of tokenFiles()) {
      for (const { name, description } of descriptions(f)) {
        if (Object.hasOwn(TARGETS, name)) expect(description, name).toBe(TARGETS[name]!.description);
        else expect(description, `${f} ${name}`).toMatch(/^(izzy\.agency@b078e5c |owner decision 2026-10-26)/);
      }
    }
  });

  it('has the permutations izzy/dark (the default) and izzy/light', () => {
    expect(set.permutations.map((p) => `${p.input.brand}/${p.input.appearance}`).sort()).toStrictEqual(['izzy/dark', 'izzy/light']);
    expect({ ...set.defaultPermutation }).toStrictEqual({ brand: 'izzy', appearance: 'dark' });
  });

  it.each(Object.entries(SLOTS))('palette slot %s is %s, and its tone is round(L*)', (slot, hex) => {
    const t = permutation('dark').tokens.get(slot);
    expect(t?.tier).toBe('primitive');
    expect(hexOf(t)).toBe(hex);
    expect(Number(slot.split('.').at(-1))).toBe(tone(hex));
  });

  it.each(Object.entries(DARK))('dark %s resolves to %s', (name, slot) => {
    const t = permutation('dark').tokens.get(name);
    expect(t?.tier).toBe('semantic');
    expect(hexOf(t)).toBe(DARK_SLOTS[slot]);
  });

  it.each(Object.entries(LIGHT))('light %s resolves to %s', (name, slot) => {
    const t = permutation('light').tokens.get(name);
    expect(t?.tier).toBe('semantic');
    expect(hexOf(t)).toBe(SLOTS[slot]);
  });

  it('tokens/tests/izzy.json pins all thirteen semantic colours of izzy/dark and izzy/light', () => {
    const pinned = (table: Record<string, string>) => Object.fromEntries(Object.entries(table).map(([n, s]) => [n, SLOTS[s]]));
    expect(readJson('tokens/tests/izzy.json')).toStrictEqual({
      version: 1,
      cases: [
        { brand: 'izzy', appearance: 'dark', tokens: pinned(DARK) },
        { brand: 'izzy', appearance: 'light', tokens: pinned(LIGHT) },
      ],
    });
  });

  it('tokens/contrast.json declares exactly the table pairs, and never the decorative divider', () => {
    const doc = readJson('tokens/contrast.json') as { version: number; pairs: { foreground: string; background: string; use: string }[] };
    expect(doc.version).toBe(1);
    expect(doc.pairs).toStrictEqual(PAIRS.map(([f, b, use]) => ({ foreground: `color.${f}`, background: `color.${b}`, use })));
    expect(doc.pairs.some((p) => p.foreground === 'color.border.divider' || p.background === 'color.border.divider')).toBe(false);
  });

  describe.each(['light', 'dark'] as const)('contrast, %s', (appearance) => {
    it.each(PAIRS)('%s on %s (%s)', (fg, bg, use, light, dark) => {
      const p = permutation(appearance);
      const r = wcagRatio(hexOf(p.tokens.get(`color.${fg}`)), hexOf(p.tokens.get(`color.${bg}`)));
      // Display: rounded to the nearest hundredth. Pass/fail: the unrounded ratio, never the rounded one.
      expect(Math.round(r * 100) / 100).toBe(appearance === 'light' ? light : dark);
      expect(r).toBeGreaterThanOrEqual(THRESHOLD[use]);
    });
  });

  it.each(Object.entries(TARGETS))('%s resolves to its published minimum, tier semantic', (name, { px }) => {
    for (const p of set.permutations) {
      const t = p.tokens.get(name);
      expect(t?.tier).toBe('semantic');
      expect({ ...(t?.value as object) }).toStrictEqual({ value: px, unit: 'px' }); // resolved values are null-prototype
    }
  });

  it('defines every required standard token for the configured outputs, in every permutation', async () => {
    const { outputs } = await loadConfig(EXAMPLE);
    const required = STANDARD_TOKENS.filter((s) => s.required && (s.platform === undefined || outputs.includes(s.platform)));
    expect(required.length).toBeGreaterThan(0);
    for (const p of set.permutations) {
      for (const s of required) {
        const t = p.tokens.get(s.name);
        expect(t, `${p.input.brand}/${p.input.appearance} ${s.name}`).toBeDefined();
        expect(t!.type).toBe(s.type);
        expect(t!.tier).toBe('semantic');
      }
    }
  });
});
