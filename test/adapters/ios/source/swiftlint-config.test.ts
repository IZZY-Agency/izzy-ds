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

  // The plan's table as review codex-1 changed it (V11-V14, Task 5's dated note of 2026-12-08); what each rule matches
  // with the real SwiftLint is in source.e2e.test.ts.
  it('keeps each regex byte for byte', () => {
    const byId = Object.fromEntries(IZZY_SWIFTLINT_RULES.map((r) => [r.id, r.regex]));
    const num = String.raw`-?(?=[0-9.]*[1-9])[0-9]+(?:\.[0-9]+)?(?=\s*[,)])`;
    expect(byId).toEqual({
      izzy_ds_color_literal: String.raw`\b(UI)?Color\(\s*(red|hue|white|hex|displayP3Red|\.sRGB|\.displayP3)\b|#colorLiteral`,
      izzy_ds_font_size: String.raw`\b(?:size)(?<=\.font\(\s{0,20}(?:Font)?\.(?:system|custom)\([^()]{0,300}(?:size))\s*:\s*` + num,
      izzy_ds_raw_padding: String.raw`\.padding\(\s*(?:\.[A-Za-z]+\s*,\s*)?` + num,
      izzy_ds_raw_frame: String.raw`\b(?:width|height|minWidth|idealWidth|maxWidth|minHeight|idealHeight|maxHeight)(?<=\.frame\([^()]{0,300}(?:width|height|minWidth|idealWidth|maxWidth|minHeight|idealHeight|maxHeight))\s*:\s*` + num,
      izzy_ds_raw_radius: String.raw`\b(?:cornerRadius)(?<=(?:\bRoundedRectangle|\.rect)\([^()]{0,300}(?:cornerRadius))\s*:\s*` + num + String.raw`|\.cornerRadius\(\s*` + num,
      izzy_ds_raw_spacing: String.raw`\b(?:spacing)(?<=\b(?:VStack|HStack|LazyVStack|LazyHStack|LazyVGrid|LazyHGrid|GridItem)\([^()]{0,300}(?:spacing))\s*:\s*` + num,
      izzy_ds_text_verbatim: String.raw`\bText\(\s*verbatim\s*:`,
    });
  });

  // Review codex-2, W06: a number counts only as the whole argument, a standalone literal followed by `,` or `)`; an
  // expression or a spelling the pattern does not know is the checker's (JavaScript regex, same syntax for these parts).
  it('matches a standalone non-zero literal only: never zero, an expression or another spelling', () => {
    const num = new RegExp(String.raw`^(?:-?(?=[0-9.]*[1-9])[0-9]+(?:\.[0-9]+)?(?=\s*[,)]))`);
    for (const zero of ['0)', '0.0)', '-0,', '00)', '0.00 )']) expect(num.test(zero)).toBe(false);
    for (const n of ['1)', '12,', '0.5)', '-8)', '10 )', '0.05,', '12\n)']) expect(num.test(n)).toBe(true);
    for (const other of ['0.5 * w)', '12 + x,', '1e3)', '0x10)', '1_000)', '12.)', '3.width)', '12']) expect(num.test(other)).toBe(false);
  });
});

describe('swiftlintSeverity', () => {
  it('is warning below strict and error at strict', () => {
    expect(swiftlintSeverity('observe')).toBe('warning');
    expect(swiftlintSeverity('baseline')).toBe('warning');
    expect(swiftlintSeverity('strict')).toBe('error');
  });
});
