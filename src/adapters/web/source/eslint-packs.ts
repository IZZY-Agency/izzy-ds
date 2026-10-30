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

/** Every pack config applies to these files, and only to them. */
export const ESLINT_FILES = '**/*.{jsx,tsx}';
const TSX_FILES = '**/*.tsx';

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

async function packConfig(dir: string, pack: Pack): Promise<FlatConfig> {
  const mod = await importFromProject<{ default?: Plugin }>(dir, PACK_PACKAGES[pack]);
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
  const mod = await importFromProject<{ parser?: unknown; default?: { parser?: unknown } }>(p.dir, p.tsxParser);
  return p.tsxParser === 'typescript-eslint' ? (mod.parser ?? mod.default?.parser ?? null) : (mod.default ?? mod);
}

/**
 * The flat config the packs make, with plugins and parser imported from the project. Every entry applies to
 * `**\/*.{jsx,tsx}` only; `.tsx` is parsed with the project's typescript-eslint parser. `noInlineConfig` makes an
 * editor's ESLint, which honours inline config by default, ignore `eslint-disable` comments too. Empty without packs.
 */
export async function kitEslintConfig(p: WebProject, packs: Pack[]): Promise<unknown[]> {
  if (packs.length === 0) return [];
  const config: FlatConfig[] = [
    { name: 'izzy-ds/jsx', files: [ESLINT_FILES], languageOptions: { parserOptions: jsxOn() }, linterOptions: { noInlineConfig: true } },
  ];
  const parser = await tsxParserOf(p);
  if (parser !== null) config.push({ name: 'izzy-ds/tsx', files: [TSX_FILES], languageOptions: { parser, parserOptions: jsxOn() } });
  for (const pack of packs) config.push({ ...(await packConfig(p.dir, pack)), files: [ESLINT_FILES] });
  return config;
}
