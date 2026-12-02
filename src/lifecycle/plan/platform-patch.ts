import type { PlanStep, UncoveredUnit } from '../../core/seams.js';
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

/**
 * Sets the platform up at `baseline` with one gap per unit its install can't run (design §7.1): baseline excuses a
 * not-run unit that a gap names, strict refuses gaps. Only for a config this plan is creating; the caller decides that.
 */
export function excusePlatformUnits(configText: string, platform: Platform, uncovered: readonly UncoveredUnit[]): string {
  const parsed = JSON.parse(configText) as { platforms: Record<string, Record<string, unknown>> };
  const current = parsed.platforms[platform];
  if (current === undefined) throw new PlatformPatchError(platform, 'platform is not configured');
  const gaps = [...((current.gaps as { unit: string; reason: string }[] | undefined) ?? [])];
  for (const u of uncovered) if (!gaps.some((g) => g.unit === u.unit)) gaps.push({ unit: u.unit, reason: u.reason });
  parsed.platforms[platform] = { ...current, level: 'baseline', gaps };
  return JSON.stringify(parsed, null, 2) + '\n';
}
