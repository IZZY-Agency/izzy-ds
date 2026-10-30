// Builds the closed registry (dist/registry.json) from the resolved token set and the project aliases.
import { assertNoCollisions, NameCollisionError, platformNames } from '../core/names.js';
import type { Registry, RegistryToken } from '../core/registry.js';
import type { ResolvedSet } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { ALIASES_PATH, type ProjectAliases } from './aliases.js';
import { KitFileError } from './errors.js';

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const sorted = (list: string[]) => [...list].sort(byCodePoint);

/**
 * Semantic and component tokens of the default permutation (every permutation has the same ones), with their Plan 0
 * platform names and project aliases. An alias to anything but one of those tokens is a KitFileError; any name
 * collision, an alias against a token's web name included, is a NameCollisionError.
 */
export function buildRegistry(
  set: ResolvedSet,
  prefix: string,
  aliases: ProjectAliases,
  generated: Record<Platform, string[]>,
): Registry {
  const { brand, appearance } = set.defaultPermutation;
  const permutation = set.permutations.find((p) => p.input.brand === brand && p.input.appearance === appearance);
  if (!permutation) throw new Error(`the default permutation ${brand}/${appearance} is not in the set`);

  const tokens: RegistryToken[] = [];
  for (const t of permutation.tokens.values()) {
    if (t.tier === 'primitive') continue;
    tokens.push({ name: t.name, type: t.type, tier: t.tier, names: platformNames(t.name, t.type, prefix), aliases: [] });
  }
  tokens.sort((a, b) => byCodePoint(a.name, b.name));
  assertNoCollisions(tokens, prefix);

  const byName = new Map(tokens.map((t) => [t.name, t]));
  for (const alias of Object.keys(aliases.web).sort(byCodePoint)) {
    const target = byName.get(aliases.web[alias]!);
    if (!target) {
      throw new KitFileError(
        ALIASES_PATH,
        `web.${alias}`,
        `${JSON.stringify(aliases.web[alias])} is not a semantic or component token`,
      );
    }
    const clash = tokens.find((t) => t.names.web === alias);
    if (clash) throw new NameCollisionError([alias, clash.name], 'web');
    target.aliases.push(alias);
  }

  return {
    version: 1,
    prefix,
    tokens,
    generated: { web: sorted(generated.web), ios: sorted(generated.ios), android: sorted(generated.android) },
  };
}

/** Fixed key order, two-space JSON, trailing newline; `orphans` only when there are some. */
export function renderRegistry(r: Registry): string {
  const out = {
    version: r.version,
    prefix: r.prefix,
    tokens: r.tokens.map((t) => ({
      name: t.name,
      type: t.type,
      tier: t.tier,
      names: { web: t.names.web, ios: t.names.ios, android: t.names.android },
      aliases: t.aliases,
    })),
    generated: { web: r.generated.web, ios: r.generated.ios, android: r.generated.android },
    ...(r.orphans !== undefined && r.orphans.length > 0 ? { orphans: r.orphans } : {}),
  };
  return `${JSON.stringify(out, null, 2)}\n`;
}
