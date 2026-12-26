import { posix } from 'node:path';
import type { Adapter, AdapterContext } from '../core/adapter.js';
import type { Config } from '../core/config.js';
import { homeFilesCommand, homeLayout } from '../core/layout.js';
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
  // the pinned izzy-ds a missing registry's detail names, in cliCommand's form (stored; the terminal rewrites it)
  cli: string;
  config: Config;
  registry: Registry | null;
  specs: Spec[];
  tier: Tier;
  scope: CheckScope;
  rejected?: readonly string[]; // changed paths the scope can't hold (AdapterContext.rejected)
  adapters: readonly Adapter[];
  platforms?: readonly Platform[];
  host?: NodeJS.Platform;
  run?: object; // the check run's own object, handed to every adapter context (AdapterContext.run)
  readOnly?: boolean; // the run writes nothing into the project (AdapterContext.readOnly)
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
      // PR #37 review G03, G09: the registry where this role's layout reads it, and the command that restores it for the role
      const at = posix.join(homeLayout(input.config).registryRoot, REGISTRY_PATH);
      errors.push(errorUnit(`${platform}:registry`, platform, `${at} is missing; run ${input.cli} ${homeFilesCommand(input.config)}`));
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
        ...(input.rejected !== undefined ? { rejected: input.rejected } : {}),
        ...(input.run !== undefined ? { run: input.run } : {}),
        ...(input.readOnly === true ? { readOnly: true } : {}),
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
