import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { IZZY_SWIFTLINT_RULES, swiftlintConfigYaml, swiftlintSeverity } from '../../../../src/adapters/ios/source/swiftlint-config.js';

const IDS = [
  'izzy_ds_color_literal', 'izzy_ds_font_size', 'izzy_ds_raw_padding', 'izzy_ds_raw_frame',
  'izzy_ds_raw_radius', 'izzy_ds_raw_spacing', 'izzy_ds_text_verbatim',
];

describe('swiftlintConfigYaml', () => {
  it('parses to exactly the seven custom rules, each at severity error with the excluded kinds', () => {
    const doc = parse(swiftlintConfigYaml()) as Record<string, unknown>;
    expect(Object.keys(doc)).toEqual(['custom_rules']);
    const rules = doc.custom_rules as Record<string, Record<string, unknown>>;
    expect(Object.keys(rules)).toEqual(IDS);
    for (const r of IZZY_SWIFTLINT_RULES) {
      expect(rules[r.id]).toEqual({ regex: r.regex, message: r.message, severity: 'error', excluded_match_kinds: ['comment', 'doccomment', 'string'] });
    }
    expect(swiftlintConfigYaml('error')).toBe(swiftlintConfigYaml());
  });

  it("'warning' differs from the default only in the seven severity lines", () => {
    const warn = swiftlintConfigYaml('warning');
    const doc = parse(warn) as { custom_rules: Record<string, { severity: string }> };
    expect(Object.values(doc.custom_rules).map((r) => r.severity)).toEqual(IDS.map(() => 'warning'));
    const a = swiftlintConfigYaml().split('\n');
    const b = warn.split('\n');
    expect(b.length).toBe(a.length);
    const changed = a.flatMap((line, i) => (line === b[i] ? [] : [[line.trim(), b[i]!.trim()]]));
    expect(changed).toEqual(IDS.map(() => ['severity: error', 'severity: warning']));
  });

  it('has no baseline, only_rules or included key', () => {
    for (const sev of ['error', 'warning'] as const) {
      const text = swiftlintConfigYaml(sev);
      for (const key of ['baseline', 'only_rules', 'included']) expect(text).not.toMatch(new RegExp(`^\\s*${key}\\s*:`, 'm'));
    }
  });

  it('keeps each regex byte for byte, the table in the plan', () => {
    const byId = Object.fromEntries(IZZY_SWIFTLINT_RULES.map((r) => [r.id, r.regex]));
    expect(byId).toEqual({
      izzy_ds_color_literal: String.raw`\b(UI)?Color\(\s*(red|hue|white|hex|displayP3Red|\.sRGB|\.displayP3)\b|#colorLiteral`,
      izzy_ds_font_size: String.raw`\.(system|custom)\([^)]*\bsize\s*:\s*-?[0-9]`,
      izzy_ds_raw_padding: String.raw`\.padding\(\s*(\.[A-Za-z]+\s*,\s*)?-?[0-9]`,
      izzy_ds_raw_frame: String.raw`\.frame\([^)]*\b(min|ideal|max)?([Ww]idth|[Hh]eight)\s*:\s*-?[0-9]`,
      izzy_ds_raw_radius: String.raw`\bcornerRadius\s*:\s*-?[0-9]|\.cornerRadius\(\s*-?[0-9]`,
      izzy_ds_raw_spacing: String.raw`\bspacing\s*:\s*-?[0-9]`,
      izzy_ds_text_verbatim: String.raw`\bText\(\s*verbatim\s*:`,
    });
  });
});

describe('swiftlintSeverity', () => {
  it('is warning below strict and error at strict', () => {
    expect(swiftlintSeverity('observe')).toBe('warning');
    expect(swiftlintSeverity('baseline')).toBe('warning');
    expect(swiftlintSeverity('strict')).toBe('error');
  });
});
