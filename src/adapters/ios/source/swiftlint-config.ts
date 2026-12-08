// The kit's SwiftLint rules (Plan 5 Task 5): seven regex custom rules, the shallow checks SwiftLint gives in the editor
// and in Xcode builds. The Swift checker is the authority (spec §7.3); izzy-ds check drops a SwiftLint finding on a line
// the checker already reports. Keys verified on SwiftLint 0.65.1: `excluded_match_kinds` exists in its
// RegexConfiguration, and `--only-rule <custom id>` selects one custom rule (`--only-rule custom_rules` matches none).
import { yamlScalar } from '../../../core/escape.js';
import type { Level } from '../../../core/types.js';

export const IZZY_SWIFTLINT_RULES: readonly { id: string; regex: string; message: string }[] = Object.freeze([
  {
    id: 'izzy_ds_color_literal',
    regex: String.raw`\b(UI)?Color\(\s*(red|hue|white|hex|displayP3Red|\.sRGB|\.displayP3)\b|#colorLiteral`,
    message: 'A raw color: use a Color.ds token',
  },
  {
    id: 'izzy_ds_font_size',
    regex: String.raw`\.(system|custom)\([^)]*\bsize\s*:\s*-?[0-9]`,
    message: 'A literal font size: use a Font.ds token',
  },
  {
    id: 'izzy_ds_raw_padding',
    regex: String.raw`\.padding\(\s*(\.[A-Za-z]+\s*,\s*)?-?[0-9]`,
    message: 'A literal padding: use a DS spacing token',
  },
  {
    id: 'izzy_ds_raw_frame',
    regex: String.raw`\.frame\([^)]*\b(min|ideal|max)?([Ww]idth|[Hh]eight)\s*:\s*-?[0-9]`,
    message: 'A literal frame size: use a DS size token',
  },
  {
    id: 'izzy_ds_raw_radius',
    regex: String.raw`\bcornerRadius\s*:\s*-?[0-9]|\.cornerRadius\(\s*-?[0-9]`,
    message: 'A literal corner radius: use a DS radius token',
  },
  {
    id: 'izzy_ds_raw_spacing',
    regex: String.raw`\bspacing\s*:\s*-?[0-9]`,
    message: 'A literal stack spacing: use a DS spacing token',
  },
  {
    id: 'izzy_ds_text_verbatim',
    regex: String.raw`\bText\(\s*verbatim\s*:`,
    message: 'Text(verbatim:) is never localized: use a String Catalog key',
  },
]);

export type SwiftlintSeverity = 'warning' | 'error';

/**
 * The severity the project's own SwiftLint config carries (the Xcode build-tool plugin reads it): `warning` below
 * `strict`, so an adopted app's builds stay green while its baseline holds findings; `error` at `strict`.
 */
export function swiftlintSeverity(level: Level): SwiftlintSeverity {
  return level === 'strict' ? 'error' : 'warning';
}

/** The custom rules as SwiftLint YAML; every rule carries `severity`. No `baseline`, `only_rules` or `included` key. */
export function swiftlintConfigYaml(severity: SwiftlintSeverity = 'error'): string {
  const lines = ['custom_rules:'];
  for (const r of IZZY_SWIFTLINT_RULES) {
    lines.push(
      `  ${r.id}:`,
      `    regex: ${yamlScalar(r.regex)}`,
      `    message: ${yamlScalar(r.message)}`,
      `    severity: ${severity}`,
      '    excluded_match_kinds: [comment, doccomment, string]',
    );
  }
  return `${lines.join('\n')}\n`;
}

/** The finding rule of a SwiftLint rule id: `izzy_ds_raw_padding` → `ios/lint-raw-padding`. */
export function lintRule(id: string): string {
  return `ios/lint-${id.replace(/^izzy_ds_/, '').replaceAll('_', '-')}`;
}
