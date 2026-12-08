// The iOS token output (Plan 5 Task 2): one Swift package `DSTokens` per brand under tokens-dist/ios/<brand>/, with
// Asset Catalog colours, Swift constants, a colour-resolution test and its meta, plus the index of the packages.
// A pure function of the ResolvedSet through Plan 1's harness, custom formats only. Generation reads only
// outputOptions.ios, never platforms.ios.options.
import type { Config } from '../../../core/config.js';
import { ConfigError } from '../../../core/config.js';
import { OUTPUT_DIR } from '../../../core/layout.js';
import type { GeneratedFile, PlatformTokenOutput, ResolvedSet } from '../../../core/seams.js';
import { runStyleDictionary } from '../../../tokens/style-dictionary.js';
import { iosOutputOptionsSchema, type IosOutputOptions } from '../options.js';
import { IosTokenError, foldForIos } from './fold.js';
import { FORMAT, NAME_TRANSFORM, assetName, iosFormats, type SwiftInput } from './formats.js';
import { IOS_META, type IosIndex, type IosMeta } from './meta.js';
import { font } from './values.js';

/** Where generate writes: a home's own tokens-dist/ios (generate runs only in a home). */
export const IOS_OUTPUT_DIR = `${OUTPUT_DIR}/ios`;
const CATALOG = 'Sources/DSTokens/Tokens.xcassets';

function outputOptionsOf(config: Config): IosOutputOptions {
  const raw = config.outputOptions.ios;
  const parsed = iosOutputOptionsSchema.safeParse(raw === undefined ? {} : raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new ConfigError(['outputOptions', 'ios', ...issue.path.map(String)].join('.'), issue.message);
}

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

async function brandPackage(set: ResolvedSet, brand: string, config: Config, options: IosOutputOptions): Promise<GeneratedFile[]> {
  const fold = foldForIos(set, brand, config.prefix);
  const typography = new Set(fold.tokens.filter((x) => x.type === 'typography').map((x) => x.name));
  for (const role of options.systemFontRoles) {
    if (!typography.has(role)) {
      throw new ConfigError('outputOptions.ios.systemFontRoles', `${JSON.stringify(role)} is not a typography token of brand ${brand}`);
    }
  }
  const fonts = new Map<string, ReturnType<typeof font>>();
  const notProjected = [...fold.notProjected];
  for (const t of fold.tokens) {
    if (t.type !== 'typography') continue;
    const f = font(Object.values(t.values)[0], t.name, options.systemFontRoles.includes(t.name));
    fonts.set(t.name, f);
    for (const reason of f.notProjected) notProjected.push({ token: t.name, reason });
  }
  const customFontFamilies = [...new Set([...fonts.values()].flatMap((f) => (f.customFamily === undefined ? [] : [f.customFamily])))].sort();
  notProjected.sort((a, b) => (a.token === b.token ? (a.reason < b.reason ? -1 : 1) : a.token < b.token ? -1 : 1));
  const meta: IosMeta = { version: 1, brand, appearances: fold.appearances, customFontFamilies, notProjected };
  const input: SwiftInput = { fold, systemFontRoles: options.systemFontRoles, fonts, customFontFamilies };

  const files: { destination: string; format: string; options?: Record<string, unknown> }[] = [
    { destination: 'Package.swift', format: FORMAT.package },
    { destination: 'Sources/DSTokens/DSTokens.swift', format: FORMAT.swift },
    { destination: `${CATALOG}/Contents.json`, format: FORMAT.folder, options: { namespace: false } },
  ];
  const folders = new Set<string>();
  for (const t of fold.tokens.filter((x) => x.type === 'color')) {
    const parts = assetName(t.name).split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    files.push({ destination: `${CATALOG}/${assetName(t.name)}.colorset/Contents.json`, format: FORMAT.colorset, options: { values: t.values, appearances: fold.appearances } });
  }
  for (const f of [...folders].sort()) files.push({ destination: `${CATALOG}/${f}/Contents.json`, format: FORMAT.folder, options: { namespace: true } });
  files.push({ destination: 'Tests/DSTokensTests/ColorResolutionTests.swift', format: FORMAT.tests });
  files.push({ destination: IOS_META, format: FORMAT.meta });

  const perm = set.permutations.find((p) => p.input.brand === brand && p.input.appearance === set.defaultPermutation.appearance)
    ?? set.permutations.find((p) => p.input.brand === brand)!;
  return runStyleDictionary(perm.tokens, { buildPath: `${IOS_OUTPUT_DIR}/${brand}/DSTokens/`, transforms: [NAME_TRANSFORM], files }, iosFormats(input, meta));
}

export const iosTokenOutput: PlatformTokenOutput = {
  platform: 'ios',
  async generate(set: ResolvedSet, config: Config): Promise<GeneratedFile[]> {
    const options = outputOptionsOf(config);
    const brands = options.brands ?? set.brands;
    for (const b of brands) {
      if (!set.brands.includes(b)) {
        throw new IosTokenError(undefined, `outputOptions.ios.brands names ${JSON.stringify(b)}, which the token set doesn't have (${set.brands.join(', ')})`);
      }
    }
    const out: GeneratedFile[] = [];
    for (const brand of [...brands].sort()) out.push(...(await brandPackage(set, brand, config, options)));
    const index: IosIndex = { version: 1, defaultBrand: set.defaultPermutation.brand, brands: [...brands].sort() };
    out.push({ path: `${IOS_OUTPUT_DIR}/${IOS_META}`, contents: json(index) });
    return out;
  },
};
