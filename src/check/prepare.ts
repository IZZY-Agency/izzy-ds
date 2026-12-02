import type { Adapter, AdapterContext } from '../core/adapter.js';
import type { Config } from '../core/config.js';
import { REGISTRY_PATH, type Registry } from '../core/registry.js';
import type { CheckScope, CoreCheckContext, Spec } from '../core/seams.js';
import type { CheckUnitResult, Platform, Stage, Tier } from '../core/types.js';

export const PLATFORM_ORDER: readonly Platform[] = ['web', 'ios', 'android'];

export function builtPlatforms(config: Config): Platform[] {
  return PLATFORM_ORDER.filter((p) => config.platforms[p] !== undefined);
}

export function selectedPlatforms(config: Config, platforms?: readonly Platform[]): Platform[] {
  const built = builtPlatforms(config);
  return platforms === undefined ? built : built.filter((p) => platforms.includes(p));
}

export interface CheckSelection {
  platforms: Platform[];
  host: NodeJS.Platform;
}
export interface SelectedCoreCheckContext extends CoreCheckContext {
  selection: CheckSelection;
}

export function selectionOf(ctx: CoreCheckContext): CheckSelection {
  const selection = (ctx as Partial<SelectedCoreCheckContext>).selection;
  return selection ?? { platforms: builtPlatforms(ctx.config), host: process.platform };
}

export interface PreparedAdapter {
  platform: Platform;
  adapter: Adapter;
  ctx: AdapterContext<unknown>;
  onHost: boolean;
}

function errorUnit(unit: string, platform: Platform, detail: string): CheckUnitResult {
  return { unit, scope: platform, stage: 'source', outcome: 'error', findings: [], detail };
}

export function prepareAdapters(input: {
  root: string;
  config: Config;
  registry: Registry | null;
  specs: Spec[];
  tier: Tier;
  scope: CheckScope;
  adapters: readonly Adapter[];
  platforms?: readonly Platform[];
  host?: NodeJS.Platform;
}): { ready: PreparedAdapter[]; errors: CheckUnitResult[] } {
  const host = input.host ?? process.platform;
  const ready: PreparedAdapter[] = [];
  const errors: CheckUnitResult[] = [];
  for (const platform of selectedPlatforms(input.config, input.platforms)) {
    const adapter = input.adapters.find((a) => a.platform === platform);
    if (!adapter) {
      errors.push(errorUnit(`${platform}:adapter`, platform, `no adapter is registered for ${platform}`));
      continue;
    }
    if (!input.registry) {
      const cmd = input.config.role === 'consumer' ? 'izzy-ds sync' : 'izzy-ds build';
      errors.push(errorUnit(`${platform}:registry`, platform, `${REGISTRY_PATH} is missing; run \`${cmd}\``));
      continue;
    }
    const platformConfig = input.config.platforms[platform]!;
    const parsed = adapter.optionsSchema.safeParse(platformConfig.options ?? {});
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => {
          const where = i.code === 'unrecognized_keys' ? i.keys.map((k) => [...i.path, k].join('.')).join(', ') : i.path.join('.');
          return `${where === '' ? '(options)' : where}: ${i.message}`;
        })
        .join('; ');
      errors.push(errorUnit(`${platform}:options`, platform, `platforms.${platform}.options is invalid: ${issues}`));
      continue;
    }
    ready.push({
      platform,
      adapter,
      onHost: adapter.hosts === undefined || adapter.hosts.includes(host),
      ctx: {
        root: input.root,
        config: input.config,
        options: parsed.data,
        registry: input.registry,
        specs: input.specs,
        tier: input.tier,
        scope: input.scope,
      },
    });
  }
  return { ready, errors };
}

export function offHostUnit(p: PreparedAdapter, unit: string, stage: Stage): CheckUnitResult {
  return {
    unit,
    scope: p.platform,
    stage,
    outcome: 'not-run',
    findings: [],
    // prepareAdapters calls this only for an adapter with `hosts` that exclude this host
    detail: p.adapter.hosts?.length ? `runs on ${p.adapter.hosts.join(', ')}` : 'needs the CI environment',
    requires: 'ci-environment',
  };
}
