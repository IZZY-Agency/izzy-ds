// The kit's stylelint config (Plan 4 Task 4, spec §7.2): raw values, hex colours, units, flow-relative layout and the
// izzy-ds registry rules. Shared by the runner and the editor config; it names the plugins by path and never loads
// stylelint itself.
import path from 'node:path';
import type stylelint from 'stylelint';
import type { Registry } from '../../../core/registry.js';
import { MARKUP_EXT } from '../project.js';
const PLAIN_CSS_EXT = new Set(['.css', '.pcss', '.postcss']);
import { resolveFromProject, ToolMissingError } from '../tools.js';
import { ALLOWED, groupPropertyPatterns, STRICT_VALUE_PROPERTIES } from './constrained.js';
import { RULES } from './stylelint-rules.js';

export type StylelintConfig = stylelint.Config;

// The project package that parses each style file kind; plain CSS uses postcss itself.
export const SYNTAX_PACKAGES = { html: 'postcss-html', scss: 'postcss-scss', less: 'postcss-less' } as const;
export type SyntaxKind = keyof typeof SYNTAX_PACKAGES;

/** Which syntax parses a source file: 'css', a project syntax package, or null when it holds no stylesheet. */
export function syntaxKindOf(file: string): 'css' | SyntaxKind | null {
  const ext = path.posix.extname(file).toLowerCase();
  if (PLAIN_CSS_EXT.has(ext)) return 'css';
  if (ext === '.scss') return 'scss';
  if (ext === '.less') return 'less';
  return MARKUP_EXT.has(ext) ? 'html' : null;
}

export type Syntaxes = Record<SyntaxKind, string | null>;

export interface KitStylelintInput {
  strictValuePlugin: string | null; // absolute paths; null: not installed, so no strict-value rule (editor, no config)
  izzyPlugin: string;
  syntaxes: Syntaxes; // null: not installed, no override
  registry: Registry | null; // null: no registry, so no izzy-ds rules (editor, no config)
  tailwind: Record<string, string>;
  feeds: string[];
  generated: string[]; // globs, relative to `root`
  root: string; // the repo root
  // Preprocessor variable definitions seen across the run; null in an editor, where only the open file's are known,
  // so a variable it doesn't define is unknown and not reported (only izzy-ds check reports undefined variables).
  variables: Record<string, string[]> | null;
  functions: string[]; // SCSS functions the run defines ([] in an editor: the open file's are added by the plugin)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const unique = (xs: readonly string[]) => [...new Set(xs)];
const DIMENSION = /^[-+]?(?:\d+|\d*\.\d+)[a-z%]+$/i;

// What declaration-strict-value lets through besides var() and functions: every group's allowed keywords and numbers
// in its allowed units (a size may be 50%), case-insensitively, and whole SCSS `#{…}` / Less `~"…"` interpolations. The
// registry rule judges each group exactly, and reads inside interpolations.
const KEYWORDS = unique(Object.values(ALLOWED).flatMap((g) => g.keywords));
const UNITS = unique(Object.values(ALLOWED).flatMap((g) => g.units));
const IGNORE_VALUES = [
  `/^(?:${KEYWORDS.map(escape).join('|')})$/i`,
  `/^[-+]?(?:\\d+|\\d*\\.\\d+)(?:${UNITS.map(escape).join('|')})$/i`,
  '/^#\\{[\\s\\S]*\\}$/', // SCSS `#{…}`
  '/^~(["\'])[\\s\\S]*\\1$/', // Less `~"…"`, as in `~"@{gap}"`
];

// Units each group's properties may use. A group whose allowed keywords carry a unit (motion's `0s`) is left to the
// registry rule, because this rule would reject the keyword.
function unitAllowedList(): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [group, pattern] of groupPropertyPatterns()) {
    if (ALLOWED[group].keywords.some((k) => DIMENSION.test(k))) continue;
    out[pattern] = [...ALLOWED[group].units];
  }
  return out;
}

// Each kind's files: the basename form matches a file outside stylelint's cwd, which `**/` (absolutised) would not.
const MARKUP_GLOB = [...MARKUP_EXT].map((e) => e.slice(1)).join(',');
const FILES: Record<SyntaxKind, string[]> = {
  html: [`*.{${MARKUP_GLOB}}`, `**/*.{${MARKUP_GLOB}}`],
  scss: ['*.scss', '**/*.scss'],
  less: ['*.less', '**/*.less'],
};

export function kitStylelintConfig(input: KitStylelintInput): StylelintConfig {
  const izzy = {
    registry: input.registry,
    tailwind: input.tailwind,
    feeds: input.feeds,
    generated: input.generated,
    root: input.root,
    variables: input.variables ?? {},
    functions: input.functions,
    unknownVariables: input.variables === null ? 'skip' : 'report',
  };
  const overrides: NonNullable<StylelintConfig['overrides']> = [];
  for (const kind of ['html', 'scss', 'less'] as const) {
    const syntax = input.syntaxes[kind];
    if (syntax !== null) overrides.push({ files: FILES[kind], customSyntax: syntax });
  }
  const plugins: string[] = [];
  const rules: NonNullable<StylelintConfig['rules']> = {};
  if (input.strictValuePlugin !== null) {
    plugins.push(input.strictValuePlugin);
    rules['scale-unlimited/declaration-strict-value'] = [STRICT_VALUE_PROPERTIES, { ignoreValues: IGNORE_VALUES, ignoreFunctions: true }];
  }
  rules['color-no-hex'] = true;
  rules['declaration-property-unit-allowed-list'] = unitAllowedList();
  for (const r of ['property-layout-mappings', 'unit-layout-mappings', 'value-keyword-layout-mappings']) rules[r] = 'flow-relative';
  if (input.registry !== null) {
    plugins.push(input.izzyPlugin);
    for (const r of Object.values(RULES)) rules[r] = [true, izzy];
  }
  return { plugins, rules, overrides };
}

/**
 * The config for the compiled CSS of an SCSS or Less entry: the registry rule only. The layout-mapping and
 * strict-value rules already ran on the source.
 */
export function compiledStylelintConfig(input: Pick<KitStylelintInput, 'izzyPlugin' | 'tailwind' | 'root' | 'generated'> & { registry: Registry }): StylelintConfig {
  return {
    plugins: [input.izzyPlugin],
    rules: { [RULES.use]: [true, { registry: input.registry, tailwind: input.tailwind, root: input.root, generated: input.generated }] },
  };
}

/** The absolute path `spec` resolves to from `dir`, or null when it isn't installed there. */
export function resolveOptional(dir: string, spec: string): string | null {
  try {
    return resolveFromProject(dir, spec);
  } catch (err) {
    if (err instanceof ToolMissingError) return null;
    throw err;
  }
}

/** The absolute path of each syntax package the project has installed under `dir`, else null. */
export function projectSyntaxes(dir: string): Syntaxes {
  const find = (spec: string) => resolveOptional(dir, spec);
  return { html: find(SYNTAX_PACKAGES.html), scss: find(SYNTAX_PACKAGES.scss), less: find(SYNTAX_PACKAGES.less) };
}
