// The IZZY example's token source (Plan 4 Tasks 17-18). Every value is IZZY's real brand: izzy.agency at b078e5c, or an
// owner decision of 2026-10-26. Nothing here is a test input.
import { execFileSync } from 'node:child_process';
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

// Every non-colour token with its type and resolved value, copied from the plan's Task 17 tables ("Palette slots",
// "Foundation scale", "Semantic, appearance-independent"), not from the token files under test.
const pxv = (value: number) => ({ value, unit: 'px' });
const msv = (value: number) => ({ value, unit: 'ms' });
const SANS = ['Space Grotesk', 'system-ui', 'sans-serif'];
const MONO = ['JetBrains Mono', 'monospace'];
const FOUNDATION: Record<string, [string, unknown]> = {
  'font.family.sans': ['fontFamily', SANS],
  'font.family.mono': ['fontFamily', MONO],
  ...Object.fromEntries(
    ([[1, 4], [2, 8], [3, 12], [4, 16], [5, 20], [6, 24], [7, 28], [8, 32], [9, 36], [10, 40], [12, 48], [14, 56], [16, 64], [20, 80], [24, 96], [30, 120]] as const).map(
      ([k, v]) => [`space.${k}`, ['dimension', pxv(v)]],
    ),
  ),
  ...Object.fromEntries(
    ([['xs', 11], ['sm', 13], ['14', 14], ['15', 15], ['base', 16], ['md', 17], ['lg', 18], ['xl', 20], ['2xl', 24], ['3xl', 36], ['4xl', 48]] as const).map(
      ([k, v]) => [`font-size.${k}`, ['dimension', pxv(v)]],
    ),
  ),
  ...Object.fromEntries(
    ([['xs', 100], ['fast', 150], ['base', 200], ['slow', 300], ['md', 400], ['lg', 500], ['xl', 900]] as const).map(([k, v]) => [`duration.${k}`, ['duration', msv(v)]]),
  ),
  'easing.standard': ['cubicBezier', [0.16, 1, 0.3, 1]],
  'font-weight.regular': ['fontWeight', 400],
  'font-weight.semibold': ['fontWeight', 600],
  'font-weight.bold': ['fontWeight', 700],
  'radius.none': ['dimension', pxv(0)],
  'space.inline.xs': ['dimension', pxv(4)],
  'space.inline.sm': ['dimension', pxv(12)],
  'space.inline.md': ['dimension', pxv(16)],
  'space.inline.lg': ['dimension', pxv(24)],
  'space.stack.xs': ['dimension', pxv(8)],
  'space.stack.md': ['dimension', pxv(24)],
  'space.stack.lg': ['dimension', pxv(28)],
  'space.stack.xl': ['dimension', pxv(36)],
  'space.inset.field': ['dimension', pxv(14)],
  'space.page.gutter': ['dimension', pxv(20)],
  'size.control.height': ['dimension', pxv(40)],
  'size.nav.height': ['dimension', pxv(48)],
  'size.target.web': ['dimension', pxv(24)],
  'size.target.ios': ['dimension', pxv(44)],
  'size.target.android': ['dimension', pxv(48)],
  'border.width.default': ['dimension', pxv(1)],
  'focus.ring.width': ['dimension', pxv(2)],
  'focus.ring.offset': ['dimension', pxv(2)],
  'radius.control': ['dimension', pxv(0)],
  'radius.surface': ['dimension', pxv(0)],
  'letter-spacing.label': ['dimension', pxv(0.78)],
  'letter-spacing.nav': ['dimension', pxv(1.3)],
  'letter-spacing.eyebrow': ['dimension', pxv(1.95)],
  'typography.label': ['typography', { fontFamily: MONO, fontWeight: 700, fontSize: pxv(13), letterSpacing: pxv(0.78), lineHeight: 1.5 }],
  'typography.body': ['typography', { fontFamily: SANS, fontWeight: 400, fontSize: pxv(16), letterSpacing: pxv(0), lineHeight: 1.5 }],
  'typography.title': ['typography', { fontFamily: SANS, fontWeight: 700, fontSize: pxv(24), letterSpacing: pxv(0), lineHeight: 1.5 }],
  'typography.eyebrow': ['typography', { fontFamily: MONO, fontWeight: 600, fontSize: pxv(13), letterSpacing: pxv(1.95), lineHeight: 1.35 }],
  'motion.duration.color': ['duration', msv(200)],
  'motion.easing.standard': ['cubicBezier', [0.16, 1, 0.3, 1]],
};
/** A resolved value as plain JSON (resolved values are null-prototype objects). */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

// ---- Provenance: `izzy.agency@b078e5c <file>:<line>` citations.
const SITE_COMMIT = 'b078e5c';
const SITE_FILES = ['tokens', 'base', 'layout', 'components', 'nav', 'pages'].map((f) => `src/styles/${f}.css`);
interface Citation {
  file: string;
  from: number;
  to: number;
}
const CITATION = /(src\/styles\/[a-z-]+\.css):(\d+(?:-\d+)?(?:, \d+(?:-\d+)?)*)/g;
/** Every `<file>:<line>`, `<file>:<a>-<b>` and `<file>:<a>, <b>` in a description. */
function citations(description: string): Citation[] {
  return [...description.matchAll(CITATION)].flatMap((m) =>
    m[2]!.split(', ').map((part) => {
      const [from, to = from] = part.split('-').map(Number) as [number, number?];
      return { file: m[1]!, from, to };
    }),
  );
}
/** Token descriptions that cite the site, with the token's file. */
function cited(): { file: string; name: string; description: string }[] {
  return tokenFiles().flatMap((file) =>
    descriptions(file)
      .filter((d): d is { name: string; description: string } => typeof d.description === 'string' && d.description.startsWith(`izzy.agency@${SITE_COMMIT} `))
      .map((d) => ({ file, ...d })),
  );
}

// A value's CSS spellings, matched whole on a site line after its var()s are resolved.
const cssNumber = (n: number) => String(n);
function spellings(type: string, value: unknown): string[] {
  const v = value as { value: number; unit: string };
  switch (type) {
    case 'color':
      return [toHex(value as DtcgColor)];
    case 'dimension':
      return v.value === 0 ? ['0', '0px'] : [`${cssNumber(v.value)}px`];
    case 'duration': {
      const s = cssNumber(v.value / 1000);
      return [`${cssNumber(v.value)}ms`, `${s}s`, `${s.replace(/^0\./, '.')}s`];
    }
    case 'fontWeight':
    case 'number':
      return [cssNumber(value as number)];
    case 'cubicBezier':
      return [`cubic-bezier(${(value as number[]).join(', ')})`];
    case 'fontFamily':
      return [(value as string[]).join(', ')];
    default:
      throw new Error(`no CSS spelling for ${type}`);
  }
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const holds = (line: string, type: string, value: unknown) =>
  spellings(type, value).some((s) => new RegExp(`(?<![\\w.-])${escapeRe(s)}(?![\\w.-])`).test(line.replace(/['"]/g, '')));

// Properties a typography value may leave undeclared on its cited lines: the value is the CSS initial value.
const CSS_INITIAL: Record<string, { property: string; value: unknown }> = {
  fontSize: { property: 'font-size', value: pxv(16) }, // `medium`: 16px in every browser's default style
  fontWeight: { property: 'font-weight', value: 400 }, // `normal`
  letterSpacing: { property: 'letter-spacing', value: pxv(0) }, // `normal`
};
const SUB_TYPES: Record<string, string> = { fontFamily: 'fontFamily', fontWeight: 'fontWeight', fontSize: 'dimension', letterSpacing: 'dimension', lineHeight: 'number' };

/** The site checkout's cited lines, var()s resolved through the custom properties of tokens.css and layout.css. */
function siteReader(site: string) {
  const files = new Map(SITE_FILES.map((f) => [f, readFileSync(path.join(site, f), 'utf8').split('\n')]));
  const vars = new Map<string, string>();
  for (const f of ['src/styles/tokens.css', 'src/styles/layout.css'])
    for (const l of files.get(f)!) {
      const m = /^\s*(--[\w-]+):\s*([^;]+);/.exec(l);
      if (m) vars.set(m[1]!, m[2]!.trim());
    }
  const resolve = (text: string): string => {
    for (let i = 0; i < 8 && text.includes('var('); i++) text = text.replace(/var\((--[\w-]+)\)/g, (all, n: string) => vars.get(n) ?? all);
    return text;
  };
  return (c: Citation): string[] => {
    const lines = files.get(c.file)!;
    expect(c.to, `${c.file}:${c.to} is past the end of the file`).toBeLessThanOrEqual(lines.length);
    return lines.slice(c.from - 1, c.to).map(resolve);
  };
}

/** Lines that hold a px value as an em at a cited font size: `letter-spacing: .06em` at `font-size: 13px`. */
function emConverted(lines: string[], px: number): string[] {
  const sizes = lines.flatMap((l) => [.../font-size:\s*(\d+(?:\.\d+)?)px/.exec(l)?.slice(1) ?? []].map(Number));
  return lines.filter((l) => {
    const em = /(?<![\w.])(\d*\.?\d+)em\b/.exec(l);
    return em !== null && sizes.some((s) => Math.round(Number(em[1]) * s * 100) / 100 === px);
  });
}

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

  it.each(Object.entries(SLOTS))('palette slot %s is the approved %s', (slot, hex) => {
    const t = permutation('dark').tokens.get(slot);
    expect(t?.tier).toBe('primitive');
    expect(hexOf(t)).toBe(hex);
  });

  it('names every resolved palette slot palette.<family>.<round(L*)> from its own value', () => {
    for (const p of set.permutations) {
      const slots = [...p.tokens.values()].filter((t) => t.name.startsWith('palette.'));
      expect(slots.length).toBe(Object.keys(SLOTS).length);
      for (const t of slots) {
        expect(t.name, t.name).toMatch(/^palette\.[a-z]+\.\d+$/);
        expect(Number(t.name.split('.')[2]), `${t.name} ${hexOf(t)}`).toBe(tone(hexOf(t)));
      }
    }
  });

  it('holds exactly the plan tokens: the palette, the thirteen colours and the pinned foundation, with their values', () => {
    for (const p of set.permutations) {
      const names = [...p.tokens.keys()].sort();
      expect(names).toStrictEqual([...Object.keys(SLOTS), ...Object.keys(DARK), ...Object.keys(FOUNDATION)].sort());
      for (const [name, [type, value]] of Object.entries(FOUNDATION)) {
        const t = p.tokens.get(name)!;
        expect(t.type, name).toBe(type);
        expect(plain(t.value), name).toStrictEqual(value);
      }
    }
  });

  it('writes every site citation as izzy.agency@b078e5c <src/styles file>:<line>, first thing after the prefix', () => {
    const all = cited();
    expect(all.length).toBeGreaterThan(0);
    for (const { file, name, description } of all) {
      const at = `${file} ${name}`;
      const cs = citations(description);
      expect(cs.length, at).toBeGreaterThan(0);
      expect(description.slice(`izzy.agency@${SITE_COMMIT} `.length), at).toMatch(/^src\/styles\/[a-z-]+\.css:\d/);
      for (const c of cs) {
        expect(SITE_FILES, at).toContain(c.file);
        expect(c.from, at).toBeGreaterThanOrEqual(1);
        expect(c.to, at).toBeGreaterThanOrEqual(c.from);
      }
      // No line reference outside a citation (a bare ":24" names no file).
      expect(description.replace(CITATION, ''), at).not.toMatch(/:\d/);
    }
  });

  // Local only: a checkout of izzy.agency at b078e5c, only read (as test/adapters/web/scan.test.ts uses IZZY_SITE).
  describe.runIf(process.env.IZZY_SITE)('real-site', () => {
    it('real-site: each cited line holds the declaration the token value comes from', () => {
      const site = process.env.IZZY_SITE!;
      expect(execFileSync('git', ['-C', site, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).toMatch(new RegExp(`^${SITE_COMMIT}`));
      const read = siteReader(site);
      const dark = permutation('dark');
      for (const { file, name, description } of cited()) {
        const at = `${file} ${name}: ${description}`;
        const t = dark.tokens.get(name)!;
        const cs = citations(description);
        const lines = cs.flatMap(read);
        if (t.type === 'typography') {
          // A range is a rule: together, the cited lines hold every part of the value.
          for (const [key, sub] of Object.entries(t.value as Record<string, unknown>)) {
            const type = SUB_TYPES[key]!;
            const found = lines.some((l) => holds(l, type, sub)) || (type === 'dimension' && emConverted(lines, (sub as { value: number }).value).length > 0);
            const initial = CSS_INITIAL[key];
            const undeclared = initial !== undefined && !lines.some((l) => l.includes(`${initial.property}:`)) && JSON.stringify(plain(sub)) === JSON.stringify(initial.value);
            expect(found || undeclared, `${at} [${key}]`).toBe(true);
          }
          continue;
        }
        // A single value: every cited line holds it, as is or as an em at a cited font size, or is that font size.
        const converted = t.type === 'dimension' ? emConverted(lines, (t.value as { value: number }).value) : [];
        for (const l of lines) {
          const ok = holds(l, t.type, t.value) || converted.includes(l) || (converted.length > 0 && /font-size:\s*\d/.test(l));
          expect(ok, `${at}\n  line: ${l.trim()}`).toBe(true);
        }
      }
    });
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
