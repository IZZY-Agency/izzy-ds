// Test double for Adapter; every value in it is a labelled test input.
import type { RepoGap } from '../../src/core/glob.js';
import { z } from 'zod';
import type { Adapter } from '../../src/core/adapter.js';
import type { CheckScope } from '../../src/core/seams.js';
import type { CheckUnitResult, Platform, Stage } from '../../src/core/types.js';

export interface StubInit {
  run?: (stage: 'source' | 'rendered', scope: CheckScope) => CheckUnitResult[] | Error;
  tokenUsage?: Record<string, string[]> | Error;
  dependencies?: Record<string, string[]> | null | Error;
  unresolved?: string[]; // the files it reports with a null dependencies()
  gaps?: RepoGap[]; // what it could not look at, reported with a null dependencies()
  toolVersions?: Record<string, string | null> | Error;
  hosts?: NodeJS.Platform[];
  sourceReadsTranslations?: true;
  sourceLinkUnits?: NonNullable<Adapter['sourceLinkUnits']>;
  filesForTools?: Adapter['filesForTools'];
  filesForCompile?: Adapter['filesForCompile'];
  sourceAlsoReads?: Adapter['sourceAlsoReads'];
  sourceLeavesOut?: Adapter['sourceLeavesOut'];
}
export interface StubAdapter extends Adapter {
  calls: { method: string; stage?: string; stages?: readonly Stage[]; scope?: CheckScope; files?: string[]; noTools?: true }[];
}

function restrict(rec: Record<string, string[]>, files: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const f of files) if (f in rec) out[f] = rec[f]!;
  return out;
}

export function stubAdapter(platform: Platform, init: StubInit = {}): StubAdapter {
  const calls: StubAdapter['calls'] = [];
  const adapter: StubAdapter = {
    platform,
    calls,
    optionsSchema: z.strictObject({}),
    outputOptionsSchema: z.strictObject({}),
    tokenOutput: { platform, generate: async () => [] },
    detect: async () => ({ found: false, gaps: [] }),
    async toolVersions(_root, stages) {
      calls.push({ method: 'toolVersions', ...(stages === undefined ? {} : { stages }) });
      if (init.toolVersions instanceof Error) throw init.toolVersions;
      return init.toolVersions ?? {};
    },
    async run(ctx, stage) {
      calls.push({ method: 'run', stage, scope: ctx.scope, ...(ctx.noTools ? { noTools: true } : {}) });
      if (!init.run) return [];
      const r = init.run(stage, ctx.scope);
      if (r instanceof Error) throw r;
      return r;
    },
    async tokenUsage(_ctx, files) {
      calls.push({ method: 'tokenUsage', files });
      if (init.tokenUsage instanceof Error) throw init.tokenUsage;
      return init.tokenUsage ? restrict(init.tokenUsage, files) : {};
    },
    async dependencies(_ctx, files, onUnresolved, onGap) {
      calls.push({ method: 'dependencies', files });
      if (init.dependencies instanceof Error) throw init.dependencies;
      if (init.dependencies === null) {
        for (const file of init.unresolved ?? []) onUnresolved?.(file);
        for (const gap of init.gaps ?? []) onGap?.(gap);
        return null;
      }
      return init.dependencies ? restrict(init.dependencies, files) : {};
    },
    scan: async () => ({ platform, markdown: '', values: [], unsupported: [] }),
    installSteps: async () => [],
  };
  if (init.hosts) adapter.hosts = init.hosts;
  if (init.sourceReadsTranslations) adapter.sourceReadsTranslations = true;
  if (init.sourceLinkUnits) adapter.sourceLinkUnits = init.sourceLinkUnits;
  if (init.filesForTools) adapter.filesForTools = init.filesForTools;
  if (init.filesForCompile) adapter.filesForCompile = init.filesForCompile;
  if (init.sourceAlsoReads) adapter.sourceAlsoReads = init.sourceAlsoReads;
  if (init.sourceLeavesOut) adapter.sourceLeavesOut = init.sourceLeavesOut;
  return adapter;
}
