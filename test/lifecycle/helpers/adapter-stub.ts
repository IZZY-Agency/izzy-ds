// Test-only; every value in it is a labelled test input.
import type { RepoGap } from '../../../src/core/glob.js';
import type { InstallContext, PlanStep, ScanSection } from '../../../src/core/seams.js';
import type { Platform } from '../../../src/core/types.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../../support/stub-adapter.js';

export interface LifecycleStubInit extends StubInit {
  detect?: boolean; // default false
  gaps?: RepoGap[]; // what its detection could not list; default none
  scan?: Partial<Omit<ScanSection, 'platform'>>; // default { markdown: '', values: [], unsupported: [] }
  installSteps?: (ctx: InstallContext) => PlanStep[] | Error; // default () => []; a returned Error is thrown
}

export function lifecycleStub(platform: Platform, init: LifecycleStubInit = {}): StubAdapter {
  const { detect, gaps, scan, installSteps, ...rest } = init;
  const adapter = stubAdapter(platform, rest);
  adapter.detect = async () => {
    adapter.calls.push({ method: 'detect' });
    return { found: detect ?? false, gaps: gaps ?? [] };
  };
  adapter.scan = async () => {
    adapter.calls.push({ method: 'scan' });
    return { platform, markdown: '', values: [], unsupported: [], ...scan };
  };
  adapter.installSteps = async (ctx) => {
    adapter.calls.push({ method: 'installSteps' });
    const r = installSteps ? installSteps(ctx) : [];
    if (r instanceof Error) throw r;
    return r;
  };
  return adapter;
}

/** A detected adapter registered before its scan is built: it declares so, and its scan() throws a NotBuiltError. */
export function scanNotBuiltStub(platform: Platform): StubAdapter {
  const adapter = lifecycleStub(platform, { detect: true });
  adapter.scan = async () => {
    adapter.calls.push({ method: 'scan' });
    const e = new Error(`the ${platform} adoption scan isn't built yet (test input)`);
    e.name = 'NotBuiltError';
    throw e;
  };
  return Object.assign(adapter, { scanNotBuilt: true as const });
}
