// The registry: every token with its platform names, written to tokens-dist/registry.json by the generators (Plan 0 Task 7).
import { z } from 'zod';
import { OUTPUT_DIR } from './layout.js';
import { isValidTokenName, type DtcgType, type PlatformNames } from './names.js';
import { isRepoPath, readTextSafe } from './safe-fs.js';
import type { Platform } from './types.js';

export interface RegistryToken {
  name: string;
  type: DtcgType;
  tier: 'semantic' | 'component';
  names: PlatformNames;
  aliases: string[]; // generated project-alias names (spec §5.4), web CSS variables
}

export interface Registry {
  version: 1;
  prefix: string;
  tokens: RegistryToken[];
  // POSIX paths of the generated files per platform, relative to the registry root
  // (`homeLayout(config).registryRoot`, which is the repo root only for roles 'home' and 'both')
  generated: Record<Platform, string[]>;
  // Listed outputs izzy-ds build kept and reported because it can't tell it wrote them (PR #14 Codex round 3): each stays
  // here while its file exists, so every later build and freshness run reports it; an entry is never removed by the build.
  orphans?: string[];
}

export const REGISTRY_PATH = `${OUTPUT_DIR}/registry.json`;

export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryError';
  }
}

const DTCG_TYPES = [
  'color', 'dimension', 'fontFamily', 'fontWeight', 'duration', 'cubicBezier', 'number',
  'strokeStyle', 'border', 'transition', 'shadow', 'gradient', 'typography',
] as const;

const registrySchema = z.object({
  version: z.literal(1),
  prefix: z.string(),
  tokens: z.array(
    z.object({
      name: z.string(),
      type: z.enum(DTCG_TYPES),
      tier: z.enum(['semantic', 'component']),
      names: z.object({ web: z.string(), ios: z.string(), android: z.string() }),
      aliases: z.array(z.string()),
    }),
  ),
  generated: z.object({
    web: z.array(z.string()),
    ios: z.array(z.string()),
    android: z.array(z.string()),
  }),
  orphans: z.array(z.string()).optional(),
});

/**
 * `root` is the registry root; a missing file rejects with the underlying ENOENT error. Every token name must
 * match the token-name grammar and every `generated` entry must be a repo-relative POSIX path (isRepoPath), or it
 * rejects with a RegistryError naming the entry.
 */
export async function loadRegistry(root: string): Promise<Registry> {
  return parseRegistry(await readTextSafe(root, REGISTRY_PATH));
}

/** The registry in `text` (the contents of REGISTRY_PATH), validated as loadRegistry does: a RegistryError otherwise. */
export function parseRegistry(text: string): Registry {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new RegistryError(`${REGISTRY_PATH} is not valid JSON: ${(err as Error).message}`);
  }
  const parsed = registrySchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
      .join('; ');
    throw new RegistryError(`${REGISTRY_PATH} is not a valid registry: ${issues}`);
  }
  const bad = (entry: string, value: string, what: string) =>
    new RegistryError(`${REGISTRY_PATH} is not a valid registry: ${entry}: ${JSON.stringify(value)} is not ${what}`);
  parsed.data.tokens.forEach((t, i) => {
    if (!isValidTokenName(t.name)) throw bad(`tokens.${i}.name`, t.name, 'a valid token name');
  });
  for (const platform of ['web', 'ios', 'android'] as const) {
    parsed.data.generated[platform].forEach((p, i) => {
      if (!isRepoPath(p)) throw bad(`generated.${platform}.${i}`, p, 'a repo-relative POSIX path');
    });
  }
  (parsed.data.orphans ?? []).forEach((p, i) => {
    if (!isRepoPath(p)) throw bad(`orphans.${i}`, p, 'a repo-relative POSIX path');
  });
  return parsed.data;
}

/** A later token wins on a shared key; the upstream collision check prevents that. */
export function indexRegistry(r: Registry): Map<string, RegistryToken> {
  const index = new Map<string, RegistryToken>();
  for (const t of r.tokens) {
    for (const key of [t.names.web, t.names.ios, t.names.android, ...t.aliases]) index.set(key, t);
  }
  return index;
}
