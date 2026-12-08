// The Android Style Dictionary runs (Plan 6 Task 3): each theme permutation's literals, read in memory, and the
// built-in `compose/object` file for each constant group.
import { posix } from 'node:path';
import type { Format, PlatformConfig as SdPlatformConfig, TransformedToken } from 'style-dictionary/types';
import { byCodePoint } from '../../../core/order.js';
import type { GeneratedFile, ResolvedSet } from '../../../core/seams.js';
import { isUiToken, runStyleDictionary } from '../../../tokens/style-dictionary.js';
import { ANDROID_DIST, type AndroidOutputOptions } from '../options.js';
import { REM_PX, androidPlace, permKey, themeAxes, themePermutations, uiTokensOf, type AndroidModel } from './model.js';
import { ANDROID_TRANSFORMS, TokenValueError, androidHooks, withResolvedValues } from './transforms.js';

const LITERALS_FORMAT = 'izzy-ds/android/literals';

const nameOf = (t: TransformedToken) => t.path.join('.');

/** A UI token with a Kotlin value (not a fontFamily) in `object`. */
function inObject(object: string, prefix: string) {
  return (t: TransformedToken) => isUiToken(t) && t.$type !== 'fontFamily' && androidPlace(nameOf(t), t.$type as never, prefix).object === object;
}

function objectsOf(tokens: Iterable<{ name: string; type: string; tier: string }>, prefix: string): string[] {
  const out = new Set<string>();
  for (const t of tokens) if (t.tier !== 'primitive' && t.type !== 'fontFamily') out.add(androidPlace(t.name, t.type as never, prefix).object);
  return [...out].sort(byCodePoint);
}

// { [tokenName]: literal } for the file's tokens. Every value must be a Kotlin literal by now.
const literalsFormat: Format['format'] = ({ dictionary }) => {
  const out: Record<string, string> = {};
  for (const t of dictionary.allTokens) {
    if (typeof t.$value !== 'string') throw new TokenValueError(nameOf(t), `type ${String(t.$type)} produced no Kotlin literal`);
    out[nameOf(t)] = t.$value;
  }
  return JSON.stringify(out);
};

function hooksFor(options: AndroidOutputOptions, prefix: string) {
  const hooks = androidHooks({ prefix, spGroups: options.spGroups, basePx: REM_PX });
  hooks.formats = { ...hooks.formats, [LITERALS_FORMAT]: literalsFormat };
  return hooks;
}

/** Each theme permutation's `{ tokenName → Kotlin literal }`, keyed by permKey. */
export async function permutationLiterals(set: ResolvedSet, options: AndroidOutputOptions, prefix: string): Promise<Map<string, Map<string, string>>> {
  uiTokensOf(set, prefix); // unsupported types and name collisions fail before any Style Dictionary run
  const axes = themeAxes(set, options);
  const hooks = hooksFor(options, prefix);
  const out = new Map<string, Map<string, string>>();
  for (const p of themePermutations(axes)) {
    const entry = set.permutations.find((q) => q.input.brand === p.brand && q.input.appearance === p.appearance);
    if (entry === undefined) throw new Error(`the token set has no permutation ${permKey(p)}`);
    const objects = objectsOf(entry.tokens.values(), prefix);
    const literals = new Map<string, string>();
    if (objects.length > 0) {
      const platform: SdPlatformConfig = {
        transforms: [...ANDROID_TRANSFORMS],
        buildPath: 'literals/',
        files: objects.map((object) => ({ destination: `${object}.json`, format: LITERALS_FORMAT, filter: inObject(object, prefix) })),
      };
      const files = await runStyleDictionary(withResolvedValues(entry.tokens), platform, hooks).catch((err: unknown) => {
        // The token alone does not say which of its values is wrong.
        if (err instanceof TokenValueError) throw new TokenValueError(err.token, `${err.message.slice(err.token.length + 2)} (in ${p.brand} / ${p.appearance})`);
        throw err;
      });
      for (const file of files) {
        for (const [name, literal] of Object.entries(JSON.parse(String(file.contents)) as Record<string, string>)) literals.set(name, literal);
      }
    }
    out.set(permKey(p), literals);
  }
  return out;
}

/** The Kotlin source folder of a package under ANDROID_DIST. */
export function packageDir(packageName: string): string {
  return posix.join(ANDROID_DIST, 'kotlin', ...packageName.split('.'));
}

/** One `compose/object` file per constant group, from the theme's default brand in the default appearance. */
export async function constantObjectFiles(set: ResolvedSet, model: AndroidModel, options: AndroidOutputOptions, prefix: string): Promise<GeneratedFile[]> {
  if (model.constants.length === 0) return [];
  const appearance = set.defaultPermutation.appearance;
  const entry = set.permutations.find((q) => q.input.brand === model.defaultBrand && q.input.appearance === appearance);
  if (entry === undefined) throw new Error(`the token set has no permutation ${permKey({ brand: model.defaultBrand, appearance })}`);
  const platform: SdPlatformConfig = {
    transforms: [...ANDROID_TRANSFORMS],
    buildPath: `${packageDir(model.packageName)}/`,
    files: model.constants.map(({ object }) => ({
      destination: `${object}.kt`,
      format: 'compose/object',
      filter: inObject(object, prefix),
      options: {
        className: object,
        packageName: model.packageName,
        import: ['androidx.compose.ui.unit.*', 'androidx.compose.ui.text.font.FontWeight', 'androidx.compose.animation.core.CubicBezierEasing'],
        showFileHeader: true,
        fileHeaderTimestamp: false,
        outputReferences: false,
      },
    })),
  };
  const files = await runStyleDictionary(withResolvedValues(entry.tokens), platform, hooksFor(options, prefix));
  return files.sort((a, b) => byCodePoint(a.path, b.path));
}
