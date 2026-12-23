// The SwiftUI example end to end (Plan 5 Task 12), on a Mac with Xcode only (IZZY_DS_IOS_E2E=1): its source stage passes
// at pr, the kit's install steps reproduce exactly what is installed, its config is what the installer derives, and each
// spec lists the tokens its Swift file uses.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultIosDeps } from '../../src/adapters/ios/deps.js';
import { iosAdapter } from '../../src/adapters/ios/index.js';
import { deriveIosConfig, iosInstallSteps } from '../../src/adapters/ios/install/steps.js';
import type { IosOptions } from '../../src/adapters/ios/options.js';
import { runIosSource } from '../../src/adapters/ios/source/run-source.js';
import { iosTokenUsage } from '../../src/adapters/ios/source/token-usage.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import type { AdapterContext } from '../../src/core/adapter.js';
import { loadConfig } from '../../src/core/config.js';
import { loadRegistry } from '../../src/core/registry.js';
import type { Tier } from '../../src/core/types.js';
import { findBlock } from '../../src/lifecycle/plan/blocks.js';
import { loadSpecs } from '../../src/spec/load.js';
import { canRun } from '../helpers/mac-only.js';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const ready = canRun(process.env.IZZY_DS_IOS_E2E === '1' && process.platform === 'darwin', 'IZZY_DS_IOS_E2E is not 1');
const SPECS = ['Button', 'TextField', 'Card', 'Navigation', 'EmptyState'];

async function iosCtx(tier: Tier): Promise<AdapterContext<IosOptions>> {
  const config = await loadConfig(EXAMPLE);
  const { specs } = await loadSpecs(EXAMPLE);
  const prepared = prepareAdapters({
    root: EXAMPLE, cli: 'npx izzy-ds', config, registry: await loadRegistry(EXAMPLE), specs, tier, scope: { all: true },
    adapters: [iosAdapter], platforms: ['ios'],
  });
  expect(prepared.errors).toEqual([]);
  return prepared.ready[0]!.ctx as AdapterContext<IosOptions>;
}

describe.runIf(ready)('the SwiftUI example', () => {
  it('passes the iOS source stage at pr, its String Catalog included', { timeout: 900_000 }, async () => {
    const units = await runIosSource(await iosCtx('pr'), defaultIosDeps());
    expect(units.map((u) => u.unit)).toContain('ios:source:catalog:ios/IzzyExample/Localizable.xcstrings');
    expect(units.filter((u) => u.outcome !== 'pass').map((u) => ({ unit: u.unit, outcome: u.outcome, detail: u.detail, findings: u.findings }))).toEqual([]);
  });

  it('is what the install steps produce: nothing left to integrate, and every kit file as the kit writes it', { timeout: 120_000 }, async () => {
    const config = await loadConfig(EXAMPLE);
    const steps = await iosInstallSteps({ root: EXAMPLE, config, mode: 'init', packageManager: 'npm', plannedFiles: new Map() }, defaultIosDeps());
    expect(steps.filter((s) => s.kind === 'integrate' || s.kind === 'set-platform-config').map((s) => s.kind)).toEqual([]);
    expect(steps.filter((s) => s.kind === 'create' && s.owner !== 'kit').map((s) => 'path' in s && s.path)).toEqual([]);
    const creates = steps.filter((s) => s.kind === 'create');
    expect(creates.map((s) => s.path)).toContain('.github/workflows/izzy-ds-ios.yml');
    for (const s of creates) expect(readFileSync(path.join(EXAMPLE, s.path), 'utf8'), s.path).toBe(s.contents);
    // The steps leave out the managed block when upserting it would leave .gitignore unchanged, so no step means the
    // izzy-ds-ios block is there with exactly the kit's content (the plan's "the step's block equals the file's").
    expect(steps.filter((s) => s.kind === 'managed-block')).toEqual([]);
    expect(findBlock(readFileSync(path.join(EXAMPLE, '.gitignore'), 'utf8'), '.gitignore', 'izzy-ds-ios')).not.toBeNull();
  });

  it("holds the config the installer derives for it", async () => {
    const config = await loadConfig(EXAMPLE);
    const ios = config.platforms.ios!;
    const derived = await deriveIosConfig(EXAMPLE, { role: 'both' }, undefined, defaultIosDeps());
    for (const key of ['source', 'generated', 'galleries', 'translations'] as const) expect(ios[key], key).toEqual(derived.patch[key]);
    const options = ios.options as Record<string, unknown>;
    for (const [key, v] of Object.entries(derived.options)) expect(options[key], key).toEqual(v);
  });

  it('lists in each spec the tokens its Swift file uses', { timeout: 120_000 }, async () => {
    const ctx = await iosCtx('edit');
    const specs = ctx.specs.filter((s) => SPECS.includes(s.name));
    expect(specs.map((s) => s.name).sort()).toEqual([...SPECS].sort());
    const files = specs.map((s) => s.implementations.ios!);
    const usage = await iosTokenUsage(ctx, files, defaultIosDeps());
    for (const s of specs) expect(s.tokens.ios, s.name).toEqual([...new Set(usage[s.implementations.ios!])].sort());
  });
});
