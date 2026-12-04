// ESLint packs (Plan 4 Task 6): the accessibility and i18n plugin configs izzy-ds runs on a project's .jsx and .tsx
// files, chosen by the project's ESLint major and i18n library. ESLint, the plugins and the TSX parser are the project's.
import type { ProjectTraits, WebProject } from '../project.js';
import { importFromProject } from '../tools.js';

export type Pack = 'jsx-a11y' | 'jsx-a11y-x' | 'lingui' | 'i18next';

/** The npm package each pack's plugin comes from (Task 1's compat keys). */
export const PACK_PACKAGES: Readonly<Record<Pack, string>> = {
  'jsx-a11y': 'eslint-plugin-jsx-a11y',
  'jsx-a11y-x': 'eslint-plugin-jsx-a11y-x',
  lingui: 'eslint-plugin-lingui',
  i18next: 'eslint-plugin-i18next',
};

// JavaScript that may hold JSX (a JavaScript Next.js app's app/page.js), parsed by ESLint's own parser, and TSX, parsed
// by the project's TSX parser. Every pack config applies to these files, and only to them.
const JS_FILES = '**/*.{js,jsx,mjs,cjs}';
const MODULE_FILES = '**/*.{js,jsx,mjs}';
const COMMONJS_FILES = '**/*.cjs';
const PLAIN_JS_FILES = '**/*.{js,mjs,cjs}'; // JavaScript other than .jsx: server, route and config code as well as UI
const TSX_FILES = '**/*.tsx';
/** The files the packs apply to. */
export const ESLINT_FILES: readonly string[] = [JS_FILES, TSX_FILES];

const JSX_FRAMEWORKS = new Set(['react', 'preact', 'solid']);

/**
 * The packs for a project, by ESLint major (the plugins' peer ranges). It names exactly the plugins Task 1's
 * `requiredTools` asks the project to install:
 * - jsx-a11y 6.10.2 supports ESLint up to 9, so ESLint 10 and later get jsx-a11y-x 0.2.0 (ESLint 9–10).
 * - Lingui 0.16.0 supports ESLint 8.37–10.
 * - i18next 6.1.5 ships an ESLint 9 flat config only.
 */
export function choosePacks(t: ProjectTraits): Pack[] {
  const eslint = t.eslintMajor;
  if (eslint === null) return [];
  const packs: Pack[] = [];
  if (t.frameworks.some((f) => JSX_FRAMEWORKS.has(f))) packs.push(eslint >= 10 ? 'jsx-a11y-x' : 'jsx-a11y');
  if (t.i18nLibrary === 'lingui' && eslint >= 8 && eslint <= 10) packs.push('lingui');
  if (t.i18nLibrary === 'i18next' && eslint === 9) packs.push('i18next');
  return packs;
}

// The no-unlocalized-strings options from the rule's documented example (Context7 /lingui/eslint-plugin), without
// useTsTypes: that needs type information from a typed parser setup the kit doesn't make. Without it the rule never
// asks for parser services, so ignoreMethodsOnTypes is inert (eslint-plugin-lingui 0.16.0,
// lib/rules/no-unlocalized-strings.js). It is kept to match the documented example.
const LINGUI_UNLOCALIZED = {
  ignore: ['^(?![A-Z])\\S+$', '^[A-Z0-9_-]+$'],
  ignoreNames: [
    { regex: { pattern: 'className', flags: 'i' } },
    { regex: { pattern: '^[A-Z0-9_-]+$' } },
    'styleName',
    'src',
    'srcSet',
    'type',
    'id',
    'width',
    'height',
    'displayName',
    'Authorization',
  ],
  ignoreFunctions: [
    'cva',
    'cn',
    'track',
    'Error',
    'console.*',
    '*headers.set',
    '*.addEventListener',
    '*.removeEventListener',
    '*.postMessage',
    '*.getElementById',
    '*.dispatch',
    '*.commit',
    '*.includes',
    '*.indexOf',
    '*.endsWith',
    '*.startsWith',
    'require',
  ],
  ignoreMethodsOnTypes: ['Map.get', 'Map.has', 'Set.has'],
};

// A flat config object, as far as the kit reads or writes one.
interface FlatConfig {
  name?: string;
  files?: string[];
  plugins?: Record<string, unknown>;
  rules?: Record<string, unknown>;
  languageOptions?: Record<string, unknown>;
  linterOptions?: Record<string, unknown>;
  [key: string]: unknown;
}
interface Plugin {
  configs?: Record<string, FlatConfig | undefined>;
  flatConfigs?: Record<string, FlatConfig | undefined>;
}

const jsxOn = () => ({ ecmaFeatures: { jsx: true } });

// A plugin's shareable config, refused with the pack's package name when that version doesn't have it.
function shared(pack: Pack, config: FlatConfig | undefined, where: string): FlatConfig {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(`${PACK_PACKAGES[pack]} has no ${where} flat config; install the version izzy-ds's compat.json pins`);
  }
  return config;
}

async function packConfig(dir: string, pack: Pack, root: string): Promise<FlatConfig> {
  const mod = await importFromProject<{ default?: Plugin }>(dir, PACK_PACKAGES[pack], root);
  const plugin = mod.default ?? (mod as Plugin);
  switch (pack) {
    case 'jsx-a11y':
      return shared(pack, plugin.flatConfigs?.strict, 'flatConfigs.strict');
    case 'jsx-a11y-x':
      return shared(pack, plugin.configs?.strict, 'configs.strict');
    case 'i18next': {
      const c = shared(pack, plugin.configs?.['flat/recommended'], "configs['flat/recommended']");
      return { ...c, rules: { ...c.rules, 'i18next/no-literal-string': 'error' } };
    }
    case 'lingui': {
      // flat/recommended leaves no-unlocalized-strings off ("it needs to be set up specifically for your project").
      const c = shared(pack, plugin.configs?.['flat/recommended'], "configs['flat/recommended']");
      return { ...c, rules: { ...c.rules, 'lingui/no-unlocalized-strings': ['error', LINGUI_UNLOCALIZED] } };
    }
  }
}

// The project's TSX parser: typescript-eslint exports it as `parser`; @typescript-eslint/parser is one itself.
async function tsxParserOf(p: WebProject): Promise<unknown> {
  if (p.tsxParser === null) return null;
  const mod = await importFromProject<{ parser?: unknown; default?: { parser?: unknown } }>(p.dir, p.tsxParser, p.root);
  return p.tsxParser === 'typescript-eslint' ? (mod.parser ?? mod.default?.parser ?? null) : (mod.default ?? mod);
}

/**
 * The flat config the packs make, with plugins and parser imported from the project. Every entry applies to
 * `ESLINT_FILES` only:
 * - `.js`, `.jsx` and `.mjs` use ESLint's own parser (espree) as modules, and `.cjs` as CommonJS, all with JSX on.
 * - `.tsx` uses the project's typescript-eslint parser.
 *
 * Strings:
 * - i18next's no-literal-string keeps its default mode, `jsx-text-only`, in every file (eslint-plugin-i18next 6.1.5,
 *   lib/options/defaults.js and its configuration docs). It flags only text in JSX markup, so plain strings in `.js`
 *   server or config code aren't flagged.
 * - Lingui's no-unlocalized-strings flags every string literal and has no JSX-only mode (eslint-plugin-lingui 0.16.0).
 *   So it is on in `.jsx` and `.tsx`, where UI strings live, and off in `.js`, `.mjs` and `.cjs`, where it would flag
 *   route handlers and config. JSX text in a `.js` file is therefore not checked on Lingui projects.
 *
 * The kit enforces every rule it enables: a rule a pack's shareable config sets to `warn` (Lingui's flat/recommended has
 * four) gives findings like an `error`, because a finding has no severity.
 *
 * `noInlineConfig` makes an editor's ESLint, which honours inline config by default, ignore `eslint-disable` comments
 * too. Empty without packs.
 */
export async function kitEslintConfig(p: WebProject, packs: Pack[]): Promise<unknown[]> {
  if (packs.length === 0) return [];
  const config: FlatConfig[] = [
    { name: 'izzy-ds/inline-config', files: [...ESLINT_FILES], linterOptions: { noInlineConfig: true } },
    { name: 'izzy-ds/js', files: [MODULE_FILES], languageOptions: { sourceType: 'module', parserOptions: jsxOn() } },
    { name: 'izzy-ds/cjs', files: [COMMONJS_FILES], languageOptions: { sourceType: 'commonjs', parserOptions: jsxOn() } },
  ];
  const parser = await tsxParserOf(p);
  if (parser !== null) config.push({ name: 'izzy-ds/tsx', files: [TSX_FILES], languageOptions: { parser, parserOptions: jsxOn() } });
  for (const pack of packs) config.push({ ...(await packConfig(p.dir, pack, p.root)), files: [...ESLINT_FILES] });
  // After the Lingui pack, so it wins for these files.
  if (packs.includes('lingui')) {
    config.push({ name: 'izzy-ds/lingui-plain-js', files: [PLAIN_JS_FILES], rules: { 'lingui/no-unlocalized-strings': 'off' } });
  }
  return config;
}
