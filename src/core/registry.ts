// The registry: every token with its platform names, written to dist/registry.json by the generators (Plan 0 Task 7).
import { z } from 'zod';
import type { DtcgType, PlatformNames } from './names.js';
import { readTextSafe } from './safe-fs.js';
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
  generated: Record<Platform, string[]>; // repo-relative POSIX paths of generated files per platform
}

export const REGISTRY_PATH = 'dist/registry.json';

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
});

/** `root` is the registry root; a missing file rejects with the underlying ENOENT error. */
export async function loadRegistry(root: string): Promise<Registry> {
  const text = await readTextSafe(root, REGISTRY_PATH);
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
