// The spec integrity core check (spec §7.2): what a spec claims must exist. Token names must be in the registry,
// built-from children must be specs without cycles, implementations must exist, every shared component file must
// have a spec, and specs/index.md must be current. Per-platform units exist only for the run's selected platforms.
import { stat } from 'node:fs/promises';
import { adapters } from '../adapters/index.js';
import type { Adapter } from '../core/adapter.js';
import { CLOSURE_PLATFORMS, getGraph, type DependencyGraph } from '../check/graph.js';
import { componentExcludes } from '../check/files.js';
import { gapsInScope, gapUnits } from '../check/gaps.js';
import { walkRepo } from '../core/glob.js';
import { offHostUnit, prepareAdapters, selectionOf } from '../check/prepare.js';
import { homeLayout } from '../core/layout.js';
import { readTextSafe, resolveInside, UnsafePathError } from '../core/safe-fs.js';
import type { CoreCheck, CoreCheckContext, Spec } from '../core/seams.js';
import type { CheckUnitResult, Finding, Platform } from '../core/types.js';
import { checkAllowlist, ownedFiles } from './allowlist.js';
import { renderSpecIndex } from './index-md.js';
import { cliCommand } from '../lifecycle/package.js';

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export interface SpecCheckDeps {
  adapters: () => readonly Adapter[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ARROW = ' → ';

/**
 * The built-from cycles among `specs` (dangling names are ignored), each rotated to start at its smallest name and
 * listed once. DFS with white/grey/black colouring: reaching a grey node closes a cycle.
 */
export function findCycles(specs: Spec[]): string[][] {
  const edges = new Map<string, string[]>();
  for (const s of [...specs].sort((a, b) => compare(a.name, b.name))) {
    if (!edges.has(s.name)) edges.set(s.name, [...new Set(s.builtFrom)].sort(compare));
  }
  const colour = new Map<string, 'grey' | 'black'>();
  const stack: string[] = [];
  const found = new Map<string, string[]>();
  const visit = (name: string): void => {
    colour.set(name, 'grey');
    stack.push(name);
    for (const child of edges.get(name) ?? []) {
      if (!edges.has(child)) continue;
      const c = colour.get(child);
      if (c === 'grey') {
        const cycle = stack.slice(stack.indexOf(child));
        const start = cycle.reduce((best, n, i) => (compare(n, cycle[best] as string) < 0 ? i : best), 0);
        const rotated = [...cycle.slice(start), ...cycle.slice(0, start)];
        found.set(rotated.join('\u0000'), rotated);
      } else if (c === undefined) {
        visit(child);
      }
    }
    stack.pop();
    colour.set(name, 'black');
  };
  for (const name of edges.keys()) if (!colour.has(name)) visit(name);
  return [...found.values()].sort((a, b) => compare(a.join('\u0000'), b.join('\u0000')));
}

function unit(id: string, scope: CheckUnitResult['scope'], findings: Finding[]): CheckUnitResult {
  return { unit: id, scope, stage: 'spec', outcome: findings.length === 0 ? 'pass' : 'fail', findings };
}

type Existence = { ok: true } | { ok: false; why: string };

// Short fixed reasons for Plan 0's UnsafePathError (it has no code, so its message tells the cases apart).
function unsafeReason(err: UnsafePathError): string {
  if (err.message.endsWith('resolves outside the root')) return 'resolves outside the repo';
  if (err.message.endsWith('symlink loop')) return 'is a symlink loop';
  if (err.message.endsWith('cannot be resolved')) return 'is a dangling symlink';
  return 'is not a valid repo path';
}

export async function implementationExists(root: string, rel: string): Promise<Existence> {
  try {
    const s = await stat(await resolveInside(root, rel));
    return s.isFile() ? { ok: true } : { ok: false, why: 'is not a regular file' };
  } catch (err) {
    if (err instanceof UnsafePathError) return { ok: false, why: unsafeReason(err) };
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, why: "doesn't exist" };
    if (code === 'ELOOP') return { ok: false, why: 'is a symlink loop' };
    throw err;
  }
}

async function indexIsStale(ctx: CoreCheckContext, specsDir: string): Promise<boolean> {
  const expected = renderSpecIndex(ctx.specs, specsDir);
  try {
    return (await readTextSafe(ctx.root, `${specsDir}/index.md`)) !== expected;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (err instanceof UnsafePathError || code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return true;
    throw err;
  }
}

export function createSpecIntegrityCheck(deps: SpecCheckDeps): CoreCheck {
  return {
    name: 'spec-integrity',
    stage: 'spec',
    async run(ctx) {
      const { root, config, registry, specs } = ctx;
      const layout = homeLayout(config);
      const selection = selectionOf(ctx);
      const units: CheckUnitResult[] = [];
      const byName = new Map<string, Spec>();
      for (const s of specs) if (!byName.has(s.name)) byName.set(s.name, s);

      // Prepare the selected adapters (their errors are runCheck's to report) and build the graph through the same
      // memo runCheck uses, so a later runCheck step finds it ready. Nothing here reads the graph.
      const { ready } = prepareAdapters({
        root, cli: await cliCommand(root, config.packageDir), config, registry, specs, tier: ctx.tier, scope: ctx.scope, adapters: deps.adapters(),
        platforms: selection.platforms, host: selection.host, readOnly: ctx.readOnly,
      });
      const graph: DependencyGraph | undefined = await getGraph({ root, config, specs, prepared: ready }).catch(() => undefined);

      if (!registry) {
        units.push({ unit: 'core:spec:registry', scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: 'registry not available' });
      }
      const known = new Set((registry?.tokens ?? []).map((t) => t.name));

      // core:spec:<Name>
      for (const spec of [...byName.values()].sort((a, b) => compare(a.name, b.name))) {
        const findings: Finding[] = [];
        if (registry) {
          for (const p of ['web', 'ios', 'android'] as const) {
            for (const token of [...new Set(spec.tokens[p] ?? [])].sort(compare)) {
              if (known.has(token)) continue;
              findings.push({
                rule: 'core/spec-token-unknown', scope: 'core', stage: 'spec', file: spec.file, snippet: token, symbol: `tokens.${p}`,
                message: `${spec.name} allows ${token} on ${p}, which is not in the registry`,
              });
            }
          }
        }
        for (const child of spec.builtFrom) {
          if (byName.has(child)) continue;
          findings.push({
            rule: 'core/spec-built-from-unknown', scope: 'core', stage: 'spec', file: spec.file, snippet: child, symbol: 'built-from',
            message: `${spec.name} is built from ${child}, but no spec is named ${child}`,
          });
        }
        units.push(unit(`core:spec:${spec.name}`, 'core', findings));
      }

      // core:spec:cycles
      units.push(
        unit(
          'core:spec:cycles',
          'core',
          findCycles([...byName.values()]).map((cycle): Finding => {
            const message = [...cycle, cycle[0] as string].join(ARROW);
            return {
              rule: 'core/spec-built-from-cycle', scope: 'core', stage: 'spec', message, snippet: message, symbol: 'built-from',
              file: (byName.get(cycle[0] as string) as Spec).file,
            };
          }),
        ),
      );

      // core:spec:index (a consumer's synced home is checked in the home repo)
      if (config.role !== 'consumer') {
        const file = `${layout.specs}/index.md`;
        const findings: Finding[] = (await indexIsStale(ctx, layout.specs))
          // cliCommand's form, stored in the report; check's terminal output rewrites it for the reader (printedTexts)
          ? [{ rule: 'core/spec-index-stale', scope: 'core', stage: 'spec', file, message: `${file} is missing or out of date; run ${await cliCommand(root, config.packageDir)} build` }]
          : [];
        units.push(unit('core:spec:index', 'core', findings));
      }

      // <p>:spec:<Name> and <p>:spec:coverage
      for (const p of selection.platforms as Platform[]) {
        const platformConfig = config.platforms[p];
        if (!platformConfig) continue;
        const perSpec: { spec: Spec; findings: Finding[]; implOk: boolean }[] = [];
        for (const spec of [...byName.values()].sort((a, b) => compare(a.name, b.name))) {
          if (!spec.platforms.includes(p)) continue;
          const findings: Finding[] = [];
          const impl = spec.implementations[p];
          const result: Existence = impl === undefined ? { ok: false, why: 'is not set' } : await implementationExists(root, impl);
          if (!result.ok) {
            findings.push({
              rule: `${p}/spec-implementation-missing`, scope: p, stage: 'spec', file: spec.file, symbol: `implementations.${p}`,
              ...(impl !== undefined ? { snippet: impl } : {}),
              message: `${spec.name}: the ${p} implementation ${result.why}`,
            });
          }
          perSpec.push({ spec, findings, implOk: result.ok });
        }

        // The allowlist: one tokenUsage call for the union of every owned file. Skipped when the platform isn't ready,
        // is off-host, or tokenUsage throws; a spec whose implementation is missing is skipped on its own.
        const pa = ready.find((x) => x.platform === p);
        if (pa && registry) {
          if (!pa.onHost) {
            units.push(offHostUnit(pa, `${p}:spec:token-usage`, 'spec'));
          } else {
            const ownedOf = new Map<string, string[]>();
            for (const e of perSpec) {
              if (!e.implOk) continue;
              const impl = e.spec.implementations[p] as string;
              ownedOf.set(e.spec.name, graph ? ownedFiles(graph, p, e.spec.name) : [impl]);
            }
            const files = [...new Set([...ownedOf.values()].flat())].sort(compare);
            let usage: Record<string, string[]> | null = null;
            if (files.length > 0) {
              try {
                usage = await pa.adapter.tokenUsage(pa.ctx, files);
              } catch (err) {
                units.push({ unit: `${p}:spec:token-usage`, scope: p, stage: 'spec', outcome: 'error', findings: [], detail: messageOf(err) });
              }
            }
            // Ownership is complete only with a graph and, on a closure platform, a resolved closure. Otherwise a token
            // used by a helper the spec owns would look unused, so stale is withheld; not-allowed stays (a smaller
            // owned set can't make it wrong).
            const complete = graph !== undefined && !(CLOSURE_PLATFORMS.includes(p) && graph.unresolved.includes(p));
            // An owned file with no usage entry that lies where a walk could not look was not read: what it uses is not
            // known, so nothing of its spec is stale. The graph's unit names the folder (issue #121).
            const unread = (graph?.gaps ?? []).filter((g) => g.platform === p).map((g) => g.gap);
            const unseen = (file: string): boolean =>
              usage !== null && !Object.hasOwn(usage, file) && gapsInScope(root, unread, { all: false, files: [file], components: [] }, () => true).length > 0;
            if (usage) {
              for (const e of perSpec) {
                const owned = ownedOf.get(e.spec.name);
                if (!owned) continue;
                const allowlist = [...new Set(e.spec.tokens[p] ?? [])];
                const { notAllowed, stale } = checkAllowlist(allowlist, owned, usage, registry);
                for (const n of notAllowed) {
                  e.findings.push({
                    rule: `${p}/spec-token-not-allowed`, scope: p, stage: 'spec', file: n.file, snippet: n.token, symbol: e.spec.name,
                    message: `${n.file} uses ${n.token}, which tokens.${p} in ${e.spec.file} does not list`,
                  });
                }
                for (const token of complete && !owned.some(unseen) ? stale : []) {
                  e.findings.push({
                    rule: `${p}/spec-token-stale`, scope: p, stage: 'spec', file: e.spec.file, snippet: token, symbol: `tokens.${p}`,
                    message: `${e.spec.name} lists ${token} for ${p}, but no ${p} file it owns uses it`,
                  });
                }
              }
            }
          }
        }
        for (const e of perSpec) units.push(unit(`${p}:spec:${e.spec.name}`, p, e.findings));

        const covered = new Set<string>();
        for (const s of byName.values()) {
          const impl = s.implementations[p];
          if (impl !== undefined) covered.add(impl);
        }
        const { files, gaps } = await walkRepo(root, platformConfig.components, componentExcludes(platformConfig));
        units.push(
          ...gapUnits(gaps, { prefix: `${p}:spec:coverage`, scope: p, stage: 'spec', globs: `platforms.${p}.components` }),
          unit(
            `${p}:spec:coverage`,
            p,
            files
              .filter((f) => !covered.has(f))
              .map((f): Finding => ({
                rule: `${p}/component-without-spec`, scope: p, stage: 'spec', file: f,
                message: `${f} matches the ${p} components globs but no spec lists it as an implementation`,
              })),
          ),
        );
      }
      return units;
    },
  };
}

/** The registered check: reads the adapter registry only when it runs. */
export const specIntegrityCheck: CoreCheck = createSpecIntegrityCheck({ adapters: () => adapters });
