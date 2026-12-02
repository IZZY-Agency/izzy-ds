import type { PlanStep } from '../../core/seams.js';
import type { Platform } from '../../core/types.js';

export class PlatformPatchError extends Error {
  readonly platform: Platform;
  constructor(platform: Platform, message: string) {
    super(`platforms.${platform}: ${message}`);
    this.name = 'PlatformPatchError';
    this.platform = platform;
  }
}

type Patch = Extract<PlanStep, { kind: 'set-platform-config' }>['patch'];

export function mergePlatformPatch(configText: string, platform: Platform, patch: Patch): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(configText);
  } catch (e) {
    throw new PlatformPatchError(platform, `config is not valid JSON (${(e as Error).message})`);
  }
  const platforms = (parsed as { platforms?: Record<string, unknown> } | null)?.platforms;
  const current = platforms?.[platform];
  if (!platforms || current === null || typeof current !== 'object' || Array.isArray(current)) {
    throw new PlatformPatchError(platform, 'platform is not configured');
  }
  platforms[platform] = { ...(current as Record<string, unknown>), ...patch };
  return JSON.stringify(parsed, null, 2) + '\n';
}
