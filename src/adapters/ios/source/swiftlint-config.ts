// The kit's SwiftLint rules (Plan 5 Task 5): seven regex custom rules, the shallow checks SwiftLint gives in the editor
// and in Xcode builds. The Swift checker is the authority (spec §7.3); izzy-ds check drops a SwiftLint finding on a line
// the checker already reports. Keys verified on SwiftLint 0.65.1: `excluded_match_kinds` exists in its
// RegexConfiguration, and `--only-rule <custom id>` selects one custom rule (`--only-rule custom_rules` matches none).
import { yamlScalar } from '../../../core/escape.js';
import type { Level } from '../../../core/types.js';

// A number literal that is not zero (`12`, `0.5`, `-8`), and never `0`, `0.0` or `-0`: the checker accepts zero in every
// numeric position (Acceptance.swift `isZero`, ruling R3), so these rules must not flag it (review codex-1, V11). It is
// the whole argument: a standalone literal followed (spaces and line breaks allowed) by `,` or `)`. An expression
// (`0.5 * geometry.size.width`, which the checker accepts) and a spelling this pattern does not know (`1e3`, `0x10`,
// `1_000`) are the checker's to judge (review codex-2, W06).
const NON_ZERO = String.raw`-?(?=[0-9.]*[1-9])[0-9]+(?:\.[0-9]+)?(?=\s*[,)])`;
// The argument list before a label, inside the call the rule is about: at most 300 characters and no parenthesis, so
// the regex engine never scans further than that from one place (linear on a long line with no closing parenthesis,
// V14), and a label inside a nested call or a parenthesised argument is not counted (the checker still sees it).
const ARGS = String.raw`[^()]{0,300}`;
// Label rules match from the label on and look back for their call: SwiftLint drops a match whose own range touches an
// excluded syntax kind (SwiftLintFile+Regex.swift at 0.65.1: the kinds of `match.range`; a look-behind is outside it),
// so `.custom("Inter", size: 12)` is flagged although its font name is a string (V13), while the same text inside a
// string literal or a comment is not.
const labelIn = (calls: string, labels: string): string => String.raw`\b(?:${labels})(?<=${calls}\(${ARGS}(?:${labels}))\s*:\s*${NON_ZERO}`;

export const IZZY_SWIFTLINT_RULES: readonly { id: string; regex: string; message: string }[] = Object.freeze([
  {
    id: 'izzy_ds_color_literal',
    regex: String.raw`\b(UI)?Color\(\s*(red|hue|white|hex|displayP3Red|\.sRGB|\.displayP3)\b|#colorLiteral`,
    message: 'A raw color: use a Color.ds token',
  },
  {
    id: 'izzy_ds_font_size',
    // only as the `.font(…)` modifier's argument, where the checker reports it on the same line: a `.system(size:)`
    // returned from a function or held in a declaration is the checker's to report, at its use or as a declaration
    regex: labelIn(String.raw`\.font\(\s{0,20}(?:Font)?\.(?:system|custom)`, 'size'),
    message: 'A literal font size: use a Font.ds token',
  },
  {
    id: 'izzy_ds_raw_padding',
    regex: String.raw`\.padding\(\s*(?:\.[A-Za-z]+\s*,\s*)?${NON_ZERO}`,
    message: 'A literal padding: use a DS spacing token',
  },
  {
    id: 'izzy_ds_raw_frame',
    regex: labelIn(String.raw`\.frame`, 'width|height|minWidth|idealWidth|maxWidth|minHeight|idealHeight|maxHeight'),
    message: 'A literal frame size: use a DS size token',
  },
  {
    // the calls rules.json constrains `cornerRadius:` on (V12: a bare label is any call's), and the modifier
    id: 'izzy_ds_raw_radius',
    regex: `${labelIn(String.raw`(?:\bRoundedRectangle|\.rect)`, 'cornerRadius')}|${String.raw`\.cornerRadius\(\s*`}${NON_ZERO}`,
    message: 'A literal corner radius: use a DS radius token',
  },
  {
    // the calls rules.json constrains `spacing:` on (V12)
    id: 'izzy_ds_raw_spacing',
    regex: labelIn(String.raw`\b(?:VStack|HStack|LazyVStack|LazyHStack|LazyVGrid|LazyHGrid|GridItem)`, 'spacing'),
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
