// Web token output (spec §7.2): CSS custom properties per brand and appearance (tokens.css), an optional Tailwind v4
// theme (tailwind.css) and themes.json, all under <registryRoot>/dist/css. Every CSS file goes through Plan 1's Style
// Dictionary harness with `css/variables`; bytes are deterministic (no header, no timestamp, sorted token order).
//
// tokens.css is one block per permutation × selector array. The default permutation sits on :root; any other brand
// adds [data-brand]; an appearance axis (theme, contrast) that differs from the default appearance's is a condition,
// met by its attribute or, while that attribute is absent, by its media feature. Blocks run default brand first, then
// the other brands; within a brand the default appearance, then one-condition appearances, then two-condition ones
// (ties in APPEARANCES order), so a two-condition block wins every specificity tie it is in.
import path from 'node:path';
import type { Hooks, PlatformConfig as SdPlatformConfig, TransformedToken } from 'style-dictionary/types';
import { ConfigError, type Config } from '../../../core/config.js';
import { cssString, EscapeError } from '../../../core/escape.js';
import { homeLayout } from '../../../core/layout.js';
import { platformNames, type DtcgType } from '../../../core/names.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { GeneratedFile, Permutation, PlatformTokenOutput, ResolvedSet, ResolvedToken } from '../../../core/seams.js';
import { ALIASES_CSS_PATH, loadAliases } from '../../../tokens/aliases.js';
import { isUiToken, runStyleDictionary } from '../../../tokens/style-dictionary.js';
import { groupOf } from '../source/constrained.js';
import { webOutputOptionsSchema, type WebOutputOptions } from '../options.js';
import { appearanceAxes } from './appearance.js';
import { cssValue } from './values.js';

export const WEB_OUT = 'dist/css'; // tokens.css, tailwind.css (when outputOptions.web.tailwind), themes.json

/** Where the web token outputs live: 'dist/css' at a home, '.izzy-ds/home/dist/css' in a consumer. */
export function webDistDir(config: Pick<Config, 'role'>): string {
  return path.posix.join(homeLayout(config).registryRoot, WEB_OUT);
}

export interface ThemesManifest {
  v: 1;
  prefix: string;
  brands: string[];
  appearances: string[];
  default: Permutation;
  projection: Permutation;
  tailwind: Record<string, string>; // Tailwind theme variable → registry token name ({} without Tailwind)
}

/**
 * The Tailwind theme map of `<webDistDir(config)>/themes.json`: none without Tailwind or before the first build (no
 * file). A file that isn't JSON, or whose `tailwind` isn't a map of strings, throws naming the file.
 */
export async function readTailwindMap(root: string, config: Pick<Config, 'role'>): Promise<Record<string, string>> {
  const file = `${webDistDir(config)}/themes.json`;
  let text: string;
  try {
    text = await readTextSafe(root, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw err;
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: not valid JSON: ${(err as Error).message}`, { cause: err });
  }
  const map: unknown = (json as { tailwind?: unknown } | null)?.tailwind;
  if (map === undefined) return {};
  if (map === null || typeof map !== 'object' || Array.isArray(map) || Object.values(map).some((v) => typeof v !== 'string')) {
    throw new Error(`${file}: "tailwind" is not a map of theme variables to token names`);
  }
  return map as Record<string, string>;
}

// Selectors ----------------------------------------------------------------------------------------------------

interface Condition {
  attribute: string; // met explicitly
  media: string; // met by the system preference ...
  absent: string; // ... while the attribute is absent
}

// The conditions that select `p` over the default appearance: theme first, then contrast.
function conditionsOf(p: Permutation, def: Permutation): Condition[] {
  const base = appearanceAxes(def.appearance);
  if (base.contrast !== null) {
    // appearanceAttributes can set data-contrast="more" but never turn it off, so no other appearance could be forced.
    throw new Error(
      `the token resolver's default appearance (modifiers.appearance.default) is ${JSON.stringify(def.appearance)}; ` +
        'make "light" or "dark" the default: web pages can force high contrast on with data-contrast="more", never off',
    );
  }
  const want = appearanceAxes(p.appearance);
  const out: Condition[] = [];
  if (want.theme !== base.theme) {
    out.push({ attribute: `[data-theme=${cssString(want.theme)}]`, media: `(prefers-color-scheme: ${want.theme})`, absent: ':not([data-theme])' });
  }
  if (want.contrast !== null) {
    out.push({ attribute: `[data-contrast=${cssString(want.contrast)}]`, media: `(prefers-contrast: ${want.contrast})`, absent: ':not([data-contrast])' });
  }
  return out;
}

// One selector array per way of meeting the conditions: attribute/attribute, media/media, attribute/media, media/attribute.
type Way = 'attribute' | 'media';
const WAYS: readonly (readonly Way[])[][] = [
  [[]],
  [['attribute'], ['media']],
  [['attribute', 'attribute'], ['media', 'media'], ['attribute', 'media'], ['media', 'attribute']],
];

/** Style Dictionary `selector` arrays (outermost first) for one permutation, given the default permutation. */
export function selectorsFor(p: Permutation, def: Permutation): string[][] {
  const conditions = conditionsOf(p, def);
  const brand = p.brand === def.brand ? '' : `[data-brand=${cssString(p.brand)}]`;
  return WAYS[conditions.length]!.map((ways) => {
    const attributes = conditions.filter((_, i) => ways[i] === 'attribute').map((c) => c.attribute);
    const media = conditions.filter((_, i) => ways[i] === 'media');
    const scope = brand + attributes.join('');
    const element = (scope === '' ? ':root' : scope) + media.map((c) => c.absent).join('');
    return media.length === 0 ? [element] : [`@media ${media.map((c) => c.media).join(' and ')}`, element];
  });
}

/** The permutation DESIGN.md and other single-appearance views use: default brand, light if present. */
export function projectionOf(set: ResolvedSet): Permutation {
  const { brand, appearance } = set.defaultPermutation;
  return { brand, appearance: set.appearances.includes('light') ? 'light' : appearance };
}

const APPEARANCE_ORDER = ['light', 'dark', 'high-contrast', 'dark-high-contrast'];

type Entry = ResolvedSet['permutations'][number];

function defaultEntry(set: ResolvedSet): Entry {
  const def = set.defaultPermutation;
  const entry = set.permutations.find((q) => q.input.brand === def.brand && q.input.appearance === def.appearance);
  if (entry === undefined) throw new Error(`the token set has no default permutation ${JSON.stringify(def)}`);
  return entry;
}

// A page can meet both one-condition appearances' conditions at once (a dark scheme and more contrast, under a light
// default). Without the two-condition appearance that covers it, block order decides, and that differs by brand: the
// default brand falls back to one side, another brand to the other. So whenever both sides exist, it is required.
function requireCombined(set: ResolvedSet): void {
  const def = set.defaultPermutation;
  const count = (appearance: string) => conditionsOf({ brand: def.brand, appearance }, def).length;
  const sides = APPEARANCE_ORDER.filter((a) => count(a) === 1);
  const combined = APPEARANCE_ORDER.find((a) => count(a) === 2)!;
  if (!sides.every((a) => set.appearances.includes(a)) || set.appearances.includes(combined)) return;
  const [one, two] = sides.map((a) => JSON.stringify(a));
  const missing = JSON.stringify(combined);
  throw new Error(
    `the token resolver defines ${one} and ${two} but not ${missing}: a browser can ask for both at once, ` +
      `so define ${missing} too (its tokens can alias either side)`,
  );
}

function blockOrder(set: ResolvedSet): Entry[] {
  const def = set.defaultPermutation;
  defaultEntry(set);
  requireCombined(set);
  const brands = [def.brand, ...set.brands.filter((b) => b !== def.brand)];
  const rank = (q: Permutation): number[] => {
    const brand = brands.indexOf(q.brand);
    if (brand === -1) throw new Error(`permutation ${JSON.stringify(q)} names a brand that is not in the token set`);
    return [brand, conditionsOf(q, def).length, APPEARANCE_ORDER.indexOf(q.appearance)];
  };
  const ranked = set.permutations.map((entry) => ({ entry, key: rank(entry.input) }));
  ranked.sort((x, y) => x.key[0]! - y.key[0]! || x.key[1]! - y.key[1]! || x.key[2]! - y.key[2]!);
  return ranked.map((r) => r.entry);
}

// Tailwind -----------------------------------------------------------------------------------------------------

// Tailwind v4 theme namespaces, tried in order. A rule with `prefix` maps tokens under it, the rest of the name after
// the prefix. A typed rule maps every token of its type: one under its `home` group drops that group, any other keeps
// its whole name, so a component colour such as `button.primary.background` can't take a `color.*` token's name.
interface TailwindRule {
  namespace: string;
  prefix?: string;
  type?: DtcgType;
  home?: string;
}
const TAILWIND_RULES: readonly TailwindRule[] = [
  { namespace: '--color', type: 'color', home: 'color.' },
  { namespace: '--spacing', prefix: 'space.' },
  { namespace: '--radius', prefix: 'radius.' },
  { namespace: '--text', prefix: 'font-size.' },
  { namespace: '--font', prefix: 'font.family.', type: 'fontFamily' },
  { namespace: '--font-weight', type: 'fontWeight', home: 'font-weight.' },
  { namespace: '--tracking', prefix: 'letter-spacing.' },
  { namespace: '--leading', prefix: 'line-height.' },
  { namespace: '--shadow', type: 'shadow', home: 'shadow.' },
  { namespace: '--ease', type: 'cubicBezier', home: 'motion.easing.' },
];

/** The Tailwind theme variable for a registry token, or null when it belongs to no namespace the kit maps. */
export function tailwindName(name: string, type: DtcgType): string | null {
  for (const rule of TAILWIND_RULES) {
    if (rule.type !== undefined && rule.type !== type) continue;
    let rest: string;
    if (rule.prefix !== undefined) {
      if (!name.startsWith(rule.prefix)) continue;
      rest = name.slice(rule.prefix.length);
    } else {
      rest = rule.home !== undefined && name.startsWith(rule.home) ? name.slice(rule.home.length) : name;
    }
    return rest === '' ? null : `${rule.namespace}-${rest.replace(/\./g, '-')}`;
  }
  return null;
}

// Tailwind 4.3.3's theme namespaces: every variable of its theme.css belongs to one. `property` is one a namespace's
// utilities set (null: no utility reads the namespace; preflight's html font follows --font-sans). The reset clears
// each namespace whose utilities set a constrained property (groupOf), so p-4, max-w-3xl or font-semibold compile to
// nothing and the registry's names are the only values there; a `keep` row (the namespaces variants read) stays
// whatever its utilities set. Tailwind
// clears by prefix (`--spacing-*` takes the bare `--spacing` too) and never across a namespace of its own, so
// `--font-*` leaves `--font-weight-*` and `--text-*` leaves `--text-shadow-*`. The rows are checked against the
// compiler and theme.css by token-output.test.ts and token-tailwind.slow.test.ts.
export interface TailwindNamespace {
  namespace: string;
  property: string | null;
  keep?: string;
}
export const TAILWIND_NAMESPACES: readonly TailwindNamespace[] = [
  { namespace: '--font', property: 'font-family' },
  { namespace: '--color', property: 'background-color' },
  { namespace: '--spacing', property: 'padding' },
  // Variants read these two (md:, and the container queries @md:), so they stay. The utilities they also drive
  // (container, max-w-3xl, w-md, ...) are judged in the compiled CSS (Task 22), not by the reset.
  { namespace: '--breakpoint', property: 'max-width', keep: 'responsive variants' },
  { namespace: '--container', property: 'max-width', keep: 'container query variants' },
  { namespace: '--text', property: 'font-size' },
  { namespace: '--font-weight', property: 'font-weight' },
  { namespace: '--tracking', property: 'letter-spacing' },
  { namespace: '--leading', property: 'line-height' },
  { namespace: '--radius', property: 'border-radius' },
  { namespace: '--shadow', property: 'box-shadow' },
  { namespace: '--inset-shadow', property: 'box-shadow' },
  { namespace: '--drop-shadow', property: 'filter' }, // filter isn't a constrained property: stays, as --blur
  { namespace: '--text-shadow', property: 'text-shadow' },
  { namespace: '--ease', property: 'transition-timing-function' },
  { namespace: '--animate', property: 'animation' },
  { namespace: '--blur', property: 'filter' },
  { namespace: '--perspective', property: 'perspective' },
  { namespace: '--aspect', property: 'aspect-ratio' },
  { namespace: '--default-transition', property: 'transition-duration' },
  { namespace: '--default-font', property: null },
  { namespace: '--default-mono-font', property: null },
  { namespace: '--max-width', property: 'max-width' }, // max-w-prose, in theme.css's deprecated block
];

// Written before the @theme inline block, the way a later @theme clears the default theme (Tailwind docs, "Override a
// theme namespace").
const TAILWIND_RESET = [
  '@theme {',
  ...TAILWIND_NAMESPACES.filter((n) => n.keep === undefined && n.property !== null && groupOf(n.property) !== null).map((n) => `  ${n.namespace}-*: initial;`),
  '}',
  '',
].join('\n');

// Tailwind's default transition easing (Plan 4 Task 22 ruling): the `transition*` utilities fall back to
// `--default-transition-timing-function` and `--default-transition-duration` when no `ease-*` / `duration-*` class sets
// the slot. Plan 1's standard names define a default easing (`motion.easing.standard`, "Default easing curve for
// transitions") but no default duration (`motion.duration` is a group), so only the easing is mapped, and only when the
// set defines it as a UI token; the duration stays unset.
const DEFAULT_EASING = 'motion.easing.standard';
function transitionDefaults(tokens: ReadonlyMap<string, ResolvedToken>, prefix: string): string {
  const easing = tokens.get(DEFAULT_EASING);
  if (easing === undefined || easing.tier === 'primitive' || easing.type !== 'cubicBezier') return '';
  return `@theme inline {\n  --default-transition-timing-function: var(${platformNames(DEFAULT_EASING, 'cubicBezier', prefix).web});\n}\n`;
}

// Style Dictionary ---------------------------------------------------------------------------------------------

const NAME = 'izzy-ds/web/name';
const VALUE = 'izzy-ds/web/value';
const TAILWIND_NAME = 'izzy-ds/web/tailwind-name';
const TAILWIND_VALUE = 'izzy-ds/web/tailwind-value';

const nameOf = (t: TransformedToken): string => t.path.join('.');
const typeOf = (t: TransformedToken): DtcgType => t.$type as DtcgType;
const forTailwind = (t: TransformedToken): boolean => isUiToken(t) && tailwindName(nameOf(t), typeOf(t)) !== null;

// The value transform is transitive, so Style Dictionary also runs it on an alias once the reference is resolved, and
// then the alias already holds its target's CSS (the target went through this transform first). That is passed on as
// is; every other token gets cssValue, with the token named in any error.
function tokenHooks(tokens: ReadonlyMap<string, ResolvedToken>, prefix: string): Hooks {
  return {
    transforms: {
      [NAME]: { type: 'name', filter: isUiToken, transform: (t: TransformedToken) => platformNames(nameOf(t), typeOf(t), prefix).web.slice(2) },
      [VALUE]: {
        type: 'value',
        transitive: true,
        transform: (t: TransformedToken) => {
          const name = nameOf(t);
          if (tokens.get(name)?.aliasOf !== undefined) {
            if (typeof t.$value !== 'string') throw new Error(`token ${JSON.stringify(name)}: its alias did not resolve to CSS text`);
            return t.$value;
          }
          try {
            return cssValue(typeOf(t), t.$value);
          } catch (err) {
            if (err instanceof EscapeError) throw new EscapeError(`token ${JSON.stringify(name)}: ${err.message}`);
            throw err;
          }
        },
      },
    },
  } as Hooks;
}

// Every Tailwind theme value is the registry variable, so the theme follows every brand and appearance in tokens.css.
// Transitive, so an alias gets its own variable rather than its target's.
function tailwindHooks(prefix: string): Hooks {
  return {
    transforms: {
      [TAILWIND_NAME]: { type: 'name', filter: forTailwind, transform: (t: TransformedToken) => tailwindName(nameOf(t), typeOf(t))!.slice(2) },
      [TAILWIND_VALUE]: {
        type: 'value',
        transitive: true,
        filter: forTailwind,
        transform: (t: TransformedToken) => `var(${platformNames(nameOf(t), typeOf(t), prefix).web})`,
      },
    },
  } as Hooks;
}

// emitEmptyFiles: a set with no UI token (or none Tailwind maps) still gets its blocks, empty, instead of the
// harness's "No tokens for <file>" error. `selector` is copied: css/variables reverses the array it is given.
const platformFor = (dir: string, transforms: string[], destination: string, filter: (t: TransformedToken) => boolean, selector: string[]): SdPlatformConfig => ({
  transforms,
  buildPath: `${dir}/`,
  emitEmptyFiles: true,
  files: [{ destination, format: 'css/variables', filter, options: { selector: [...selector], outputReferences: false, showFileHeader: false } }],
});

function textOf(files: GeneratedFile[], filePath: string): string {
  const found = files.find((f) => f.path === filePath);
  if (found === undefined || typeof found.contents !== 'string') throw new Error(`Style Dictionary did not return ${filePath} as text`);
  return found.contents;
}

function outputOptionsOf(config: Config): WebOutputOptions {
  const raw = config.outputOptions.web;
  const parsed = webOutputOptionsSchema.safeParse(raw === undefined ? {} : raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new ConfigError(['outputOptions', 'web', ...issue.path.map(String)].join('.'), issue.message);
}

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/**
 * The Tailwind theme variable the generator writes for `token` (themes.json `tailwind`, and its definition in
 * tailwind.css), or null: none for a primitive, or for a name no theme namespace takes. The source checks take the same
 * function to tell the kit's own theme definitions apart (PR #14 round 6 row 2).
 */
export function tailwindVariableOf(token: { name: string; type: DtcgType; tier: string }): string | null {
  return token.tier === 'primitive' ? null : tailwindName(token.name, token.type);
}

function tailwindMap(tokens: ReadonlyMap<string, ResolvedToken>): Record<string, string> {
  const byVariable = new Map<string, string>();
  for (const token of tokens.values()) {
    const variable = tailwindVariableOf(token);
    if (variable === null) continue;
    const other = byVariable.get(variable);
    if (other !== undefined) throw new Error(`tokens ${other} and ${token.name} are both the Tailwind variable ${variable}`);
    byVariable.set(variable, token.name);
  }
  const out: Record<string, string> = {};
  for (const variable of [...byVariable.keys()].sort(byCodePoint)) out[variable] = byVariable.get(variable)!;
  return out;
}

const TOKENS_CSS = 'tokens.css';
const TAILWIND_CSS = 'tailwind.css';

/**
 * The paths `generate` writes for `config`: the one place they are named, so a check that exempts the kit's own CSS
 * output (the Tailwind check, PR #14 round 4 row 5) takes them from the config, never from a registry a PR can edit.
 */
export function webOutputPaths(config: Config): { tokens: string; tailwind: string | null; themes: string } {
  const dir = webDistDir(config);
  return { tokens: `${dir}/${TOKENS_CSS}`, tailwind: outputOptionsOf(config).tailwind ? `${dir}/${TAILWIND_CSS}` : null, themes: `${dir}/themes.json` };
}

/**
 * How much of a kit CSS file the source checks exempt: `file`, the whole file (skipped); `tokens`, only the definitions
 * of the registry tokens' own custom properties (the file is checked, and anything else in it is judged as source).
 */
export type KitExemption = 'file' | 'tokens';
export interface KitCss {
  path: string; // repo-relative
  exempt: KitExemption;
}

/**
 * The kit's own web CSS at `root`, and how much of each the source checks exempt: the one list both the source scan
 * (files.ts `generatedOf`) and the Tailwind check take, never `registry.json`, which a pull request can edit (PR #14
 * round 4 row 5, fixes 5 row 2). A whole-file skip is allowed only where a registered check verifies the file's bytes
 * (round 5 row 1).
 * - home, both: what the build writes (the tokens generator's rule): this output's stylesheets, and aliases.css when the
 *   project names web aliases; none when web isn't one of the config's outputs. Freshness rebuilds them and compares
 *   bytes, so each is skipped whole. Aliases izzy-ds can't read leave aliases.css out: it is then checked as source.
 * - consumer: the same kit file names under the mounted home (`<HOME_DIR>/dist/css`, design §9.4), all three, since the
 *   home's config isn't there to say which it wrote. The home-artifact check verifies their bytes, but they are still
 *   scanned as source, only token definitions exempt, until the follow-up "web-consumer-css-whole-file-skip" decides the
 *   whole-file skip.
 */
export async function webGeneratedCss(root: string, config: Config): Promise<KitCss[]> {
  const aliasesCss = path.posix.join(homeLayout(config).registryRoot, ALIASES_CSS_PATH);
  if (config.role === 'consumer') {
    // Consumer freshness skips the home's generators, and `core:freshness:home-artifact` (Plan 3 Task 8) now verifies the
    // mounted bytes against the home's artifact. They are still checked as source, only their token definitions exempt:
    // moving them to the whole-file skip ('file') rewrites six Plan 4 tests (tailwind-review.test.ts: round 5 row 1, the
    // forged registry alias, forged themes.json key and compiled-CSS cases) and so needs a design decision. Follow-up
    // "web-consumer-css-whole-file-skip", recorded in the Plan 3 Task 8 report.
    const dir = webDistDir(config);
    return [`${dir}/${TOKENS_CSS}`, `${dir}/${TAILWIND_CSS}`, aliasesCss].map((p) => ({ path: p, exempt: 'tokens' }));
  }
  if (!config.outputs.includes('web')) return [];
  const paths = webOutputPaths(config);
  let aliases = false;
  try {
    aliases = Object.keys((await loadAliases(root)).web).length > 0;
  } catch {
    // the build reports the aliases file; nothing of aliases.css is exempt meanwhile
  }
  return [paths.tokens, ...(paths.tailwind === null ? [] : [paths.tailwind]), ...(aliases ? [aliasesCss] : [])].map((p) => ({ path: p, exempt: 'file' }));
}

export const webTokenOutput: PlatformTokenOutput = {
  platform: 'web',
  async generate(set: ResolvedSet, config: Config): Promise<GeneratedFile[]> {
    const options = outputOptionsOf(config);
    const dir = webDistDir(config);
    const paths = webOutputPaths(config);
    const def = set.defaultPermutation;

    let tokensCss = '';
    for (const entry of blockOrder(set)) {
      const hooks = tokenHooks(entry.tokens, config.prefix);
      for (const selector of selectorsFor(entry.input, def)) {
        const files = await runStyleDictionary(entry.tokens, platformFor(dir, [NAME, VALUE], TOKENS_CSS, isUiToken, selector), hooks);
        tokensCss += textOf(files, paths.tokens);
      }
    }
    const out: GeneratedFile[] = [{ path: paths.tokens, contents: tokensCss }];

    let tailwind: Record<string, string> = {};
    if (options.tailwind) {
      const tokens = defaultEntry(set).tokens;
      const platform = platformFor(dir, [TAILWIND_NAME, TAILWIND_VALUE], TAILWIND_CSS, forTailwind, ['@theme inline']);
      const files = await runStyleDictionary(tokens, platform, tailwindHooks(config.prefix));
      out.push({ path: paths.tailwind!, contents: TAILWIND_RESET + textOf(files, paths.tailwind!) + transitionDefaults(tokens, config.prefix) });
      tailwind = tailwindMap(tokens);
    }

    const manifest: ThemesManifest = {
      v: 1,
      prefix: config.prefix,
      brands: [...set.brands],
      appearances: [...set.appearances],
      default: { brand: def.brand, appearance: def.appearance },
      projection: projectionOf(set),
      tailwind,
    };
    out.push({ path: paths.themes, contents: `${JSON.stringify(manifest, null, 2)}\n` });
    return out;
  },
};
