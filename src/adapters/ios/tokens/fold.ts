// One brand's UI tokens folded across appearances for iOS (Plan 5 Task 2). An Asset Catalog colour carries every
// appearance; every other emitted type is a Swift constant, which can't switch, so its value must be the same in each.
import { EscapeError } from '../../../core/escape.js';
import { platformNames, type DtcgType } from '../../../core/names.js';
import type { ResolvedSet, ResolvedToken } from '../../../core/seams.js';

export type IosAppearance = 'light' | 'dark' | 'high-contrast' | 'dark-high-contrast';
/** Luminosity × contrast: all an Asset Catalog can express, in the order the colorset lists them. */
export const IOS_APPEARANCES: readonly IosAppearance[] = ['light', 'dark', 'high-contrast', 'dark-high-contrast'];

export interface FoldedToken {
  name: string;
  type: DtcgType;
  swift: string; // platformNames(...).ios, e.g. Color.ds.textDefault, DS.Space.default
  values: Partial<Record<IosAppearance, unknown>>; // a colour: one per appearance; any other type: one, under the first appearance
}
export interface IosFold {
  brand: string;
  appearances: IosAppearance[];
  tokens: FoldedToken[]; // sorted by name
  notProjected: { token: string; reason: string }[];
}

export class IosTokenError extends Error {
  override name = 'IosTokenError';
  readonly token?: string;
  constructor(token: string | undefined, message: string) {
    super(token === undefined ? message : `token ${JSON.stringify(token)}: ${message}`);
    if (token !== undefined) this.token = token;
  }
}

/** The DTCG types that give a Swift symbol. The checker's registry is filtered by it (Task 5). */
export const IOS_EMITTED_TYPES: readonly DtcgType[] = Object.freeze(['color', 'dimension', 'number', 'duration', 'typography'] as DtcgType[]);
export const NO_MAPPING = 'no iOS v1 mapping';

const isAppearance = (a: string): a is IosAppearance => (IOS_APPEARANCES as readonly string[]).includes(a);

// Key order doesn't make two values differ.
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'undefined';
}

function swiftSymbol(token: ResolvedToken, prefix: string): string {
  try {
    return platformNames(token.name, token.type, prefix).ios;
  } catch (err) {
    const why = err instanceof EscapeError || err instanceof Error ? err.message : String(err);
    throw new IosTokenError(token.name, `has no Swift symbol: ${why}`);
  }
}

export function foldForIos(set: ResolvedSet, brand: string, prefix: string): IosFold {
  for (const a of set.appearances) {
    if (!isAppearance(a)) {
      throw new IosTokenError(undefined, `appearance ${JSON.stringify(a)} has no iOS form: an Asset Catalog expresses only ${IOS_APPEARANCES.join(', ')}`);
    }
  }
  const appearances = IOS_APPEARANCES.filter((a) => set.appearances.includes(a));
  const perms = new Map<IosAppearance, ReadonlyMap<string, ResolvedToken>>();
  for (const p of set.permutations) if (p.input.brand === brand) perms.set(p.input.appearance as IosAppearance, p.tokens);
  if (perms.size === 0) throw new IosTokenError(undefined, `brand ${JSON.stringify(brand)} is not in the token set (${set.brands.join(', ')})`);
  const first = appearances.find((a) => perms.has(a))!;
  const base = perms.get(first)!;

  const tokens: FoldedToken[] = [];
  const notProjected: { token: string; reason: string }[] = [];
  for (const name of [...base.keys()].sort()) {
    const token = base.get(name)!;
    if (token.tier === 'primitive') continue;
    if (!IOS_EMITTED_TYPES.includes(token.type)) {
      notProjected.push({ token: name, reason: NO_MAPPING });
      continue;
    }
    const swift = swiftSymbol(token, prefix);
    const values: Partial<Record<IosAppearance, unknown>> = {};
    for (const a of appearances) {
      const v = perms.get(a)?.get(name)?.value;
      if (v === undefined) throw new IosTokenError(name, `has no value in ${brand}/${a}`);
      values[a] = v;
    }
    if (token.type !== 'color') {
      const differs = appearances.find((a) => canonical(values[a]) !== canonical(values[first]));
      if (differs !== undefined) {
        throw new IosTokenError(name, `differs between ${first} and ${differs}, but a Swift ${token.type} constant can't change with the appearance`);
      }
      for (const a of appearances) if (a !== first) delete values[a];
    }
    if (token.type === 'typography') {
      const v = token.value as Record<string, unknown>;
      if (v.lineHeight !== undefined) notProjected.push({ token: name, reason: 'lineHeight: a SwiftUI Font carries no line height' });
      if (v.letterSpacing !== undefined) notProjected.push({ token: name, reason: 'letterSpacing: a SwiftUI Font carries no letter spacing' });
    }
    tokens.push({ name, type: token.type, swift, values });
  }
  return { brand, appearances, tokens, notProjected };
}
