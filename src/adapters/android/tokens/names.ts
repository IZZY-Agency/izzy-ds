// Every Kotlin name the Android token output declares (review of PR #101, K03-K06). The renderers take their names
// from here, and buildAndroidModel checks the whole list once, before any Kotlin is written:
// - a brand or appearance becomes an enum entry (UpperCamel); `Companion` is the enum's own companion object;
// - a brand × appearance pair becomes one suffix, `pairSuffix`; two pairs with one suffix are refused, which keeps
//   the names of every other set unchanged;
// - every top-level declaration of the token package (fixed names, per-pair names, per-group names) is unique.
// DsTheme's locals end in `_`, which no token group can produce (a group is ^[a-z][a-z0-9-]*$).
import { byCodePoint } from '../../../core/order.js';
import { kotlinName } from '../kotlin-names.js';
import type { ModelToken } from './model.js';
import { TokenValueError } from './kotlin-values.js';

/** 'high-contrast' → 'HighContrast'. */
export function upperCamel(id: string): string {
  return id
    .split(/[^A-Za-z0-9]+/)
    .filter((s) => s !== '')
    .map((s) => s[0]!.toUpperCase() + s.slice(1))
    .join('');
}

/** Members an enum class declares itself that an UpperCamel entry could meet. */
const ENUM_MEMBERS: ReadonlySet<string> = new Set(['Companion']);

/** The Kotlin enum entry for each brand or appearance id; two ids with one entry, an id with none, or one that meets an enum member throw. */
export function enumEntries(kind: 'brand' | 'appearance', ids: readonly string[]): string[] {
  const seen = new Map<string, string>();
  return ids.map((id) => {
    const raw = upperCamel(id);
    let entry: string;
    try {
      entry = kotlinName(raw);
    } catch {
      throw new Error(`the ${kind} ${JSON.stringify(id)} gives no Kotlin enum entry (${JSON.stringify(raw)}); start it with a letter`);
    }
    if (ENUM_MEMBERS.has(entry)) {
      throw new Error(`the ${kind} ${JSON.stringify(id)} becomes the Kotlin enum entry ${entry}, which every Kotlin enum class already declares; rename the ${kind}`);
    }
    const other = seen.get(entry);
    if (other !== undefined) throw new Error(`the ${kind}s ${JSON.stringify(other)} and ${JSON.stringify(id)} both become the Kotlin enum entry ${entry}; rename one`);
    seen.set(entry, id);
    return entry;
  });
}

/** The one suffix every per-permutation name uses: 'izzy', 'high-contrast' → 'IzzyHighContrast'. */
export const pairSuffix = (brand: string, appearance: string): string => `${upperCamel(brand)}${upperCamel(appearance)}`;

/** Throws when two brand × appearance pairs share a suffix, naming both. */
export function assertPairSuffixes(brands: readonly string[], appearances: readonly string[]): void {
  const seen = new Map<string, string>();
  for (const b of brands) {
    for (const a of appearances) {
      const suffix = pairSuffix(b, a);
      const pair = `${JSON.stringify(b)} / ${JSON.stringify(a)}`;
      const other = seen.get(suffix);
      if (other !== undefined) {
        throw new Error(
          `the brand / appearance pairs ${other} and ${pair} both become the Kotlin name suffix ${suffix} (DsValues${suffix}); rename a brand or an appearance so that they differ`,
        );
      }
      seen.set(suffix, pair);
    }
  }
}

const lowerFirst = (s: string) => s[0]!.toLowerCase() + s.slice(1);

export const valuesInstance = (brand: string, appearance: string) => kotlinName(`DsValues${pairSuffix(brand, appearance)}`);
export const schemeOf = (brand: string, appearance: string) => kotlinName(`DsColorScheme${pairSuffix(brand, appearance)}`);
export const builderOf = (object: string, brand: string, appearance: string) => kotlinName(`${lowerFirst(object)}${pairSuffix(brand, appearance)}`);
export const dispatcherOf = (object: string) => kotlinName(`${lowerFirst(object)}For`);
export const localOf = (object: string) => `Local${object}`;
export const valuesClassOf = (object: string) => `${object}Values`;

/** 'DsColor' → 'color', 'DsLetterSpacing' → 'letterSpacing': the group's field in DsValues. */
export function groupField(object: string): string {
  const bare = object.slice(2);
  return kotlinName(bare[0]!.toLowerCase() + bare.slice(1));
}

/** DsTheme's local for a group's value (`values_`, `typography_`): a name no token group gives. */
export const themeLocal = (field: string) => `${field.replace(/`/g, '')}_`;

/** Top-level names of the token package that do not depend on the tokens (DsMaterialTheme is also a file name). */
export const FIXED_NAMES: readonly string[] = Object.freeze([
  'DsValues', 'LocalDsValues', 'DsBrand', 'DsAppearance', 'DsRenderOverride', 'LocalDsRenderOverride', 'dsSystemAppearance',
  'DsFonts', 'LocalDsFonts', 'DsFontWeights', 'dsVariableFontFamily', 'dsStaticFontFamily', 'dsMaterialTypography', 'dsShapes',
  'dsValuesFor', 'dsColorSchemeFor', 'DsTheme', 'DsMatrix', 'DsMaterialTheme',
  // the JVM classes Kotlin makes for the top-level declarations of DsTheme.kt and DsMaterialTheme.kt: an object of the same
  // name would be a duplicate class at compile time
  'DsThemeKt', 'DsMaterialThemeKt',
]);
/** The parameter count of a fixed top-level function that Kotlin tells apart by its signature from a function of the same
 * name (overloads): the scheme dispatcher takes (brand, appearance), a typography group's takes (brand, appearance, fonts). */
const FIXED_ARITY: Readonly<Record<string, number>> = Object.freeze({ dsColorSchemeFor: 2 });

export interface DeclaredName {
  name: string;
  /** The token whose group declares it; absent for a name of the generator's own. */
  token?: string;
  /** For a top-level function: its parameter count. Two functions of one name and different counts are overloads, which
   * Kotlin resolves by their calls; anything else of one name is a clash. */
  arity?: number;
  what: string;
}

type Groups = { object: string; tokens: ModelToken[] }[];
const isTypography = (g: { tokens: ModelToken[] }) => g.tokens.every((t) => t.type === 'TextStyle');

/** Every top-level name the token package declares for these axes and groups, in a fixed order. */
export function declaredNames(model: { brands: string[]; appearances: string[]; themed: Groups; constants: Groups }): DeclaredName[] {
  const out: DeclaredName[] = FIXED_NAMES.map((name) => ({ name, what: 'a name of the generated theme', ...(FIXED_ARITY[name] === undefined ? {} : { arity: FIXED_ARITY[name] }) }));
  const pairs = model.brands.flatMap((b) => model.appearances.map((a) => [b, a] as const));
  for (const [b, a] of pairs) {
    out.push({ name: valuesInstance(b, a), what: `the theme values of ${b} / ${a}` });
    out.push({ name: schemeOf(b, a), what: `the Material colour scheme of ${b} / ${a}` });
  }
  for (const g of [...model.themed, ...model.constants].sort((x, y) => byCodePoint(x.object, y.object))) {
    const token = g.tokens[0]!.name;
    const themed = model.themed.includes(g);
    out.push({ name: g.object, token, what: `the object of the group of ${token}` });
    if (!themed) continue;
    out.push({ name: valuesClassOf(g.object), token, what: `the values class of ${g.object}` });
    if (!isTypography(g)) continue;
    out.push({ name: localOf(g.object), token, what: `the composition local of ${g.object}` });
    out.push({ name: dispatcherOf(g.object), token, what: `the builder dispatch of ${g.object}`, arity: 3 });
    for (const [b, a] of pairs) out.push({ name: builderOf(g.object, b, a), token, what: `the ${g.object} builder of ${b} / ${a}` });
  }
  return out;
}

/** Throws when two declarations share a name: a TokenValueError naming the token when a token group is one of them. */
export function assertDeclaredNamesUnique(names: readonly DeclaredName[]): void {
  const seen = new Map<string, DeclaredName>();
  for (const d of names) {
    // functions of one name with different parameter counts are overloads, kept apart by their arity
    const key = d.arity === undefined ? d.name : `${d.name}/${d.arity}`;
    const other = seen.get(key) ?? (d.arity === undefined ? undefined : seen.get(d.name));
    if (other === undefined) {
      seen.set(key, d);
      continue;
    }
    const token = d.token ?? other.token;
    const message = `${other.what} and ${d.what} are both named ${d.name} in the generated Kotlin`;
    if (token !== undefined) throw new TokenValueError(token, `${message}; rename the group of ${token}`);
    throw new Error(`${message}; rename a brand or an appearance`);
  }
}
