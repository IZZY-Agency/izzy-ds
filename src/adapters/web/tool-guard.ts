// The trust boundary at module resolution (PR #13 ruling). Installed node_modules is trusted like the project's build;
// committed content under node_modules is not, and neither is any other repo file a tool would load. So while izzy-ds
// loads and runs a project tool (stylelint and its plugins and syntaxes, ESLint and its packs, the postcss syntaxes,
// the template compilers; sass and less in the compile child), a synchronous `module.registerHooks` resolve hook
// (Node >= 22.15; it sees `import`, `import()` and `require` alike) checks every file it resolves: a file inside the
// repo's git work tree (the whole of it, not only the izzy-ds root: Node's resolution walks every folder above an
// importer) loads only when its real path is under a node_modules directory and git doesn't track it
// (packages.ts boundaryRefusal). A node_modules directory is any segment that folds to `node_modules`
// (check/git.ts inNodeModulesFolder), as a case-insensitive disk opens it. Files outside the work tree (a global
// install, an npx cache) load, and so does izzy-ds's own built code. The tracked set is listed once per repo per run
// (packages.ts trustBoundary), so each check is a lookup.
//
// Scope: `guarded` holds the hook while one tool loads (tools.ts importFromProject), `guardedSource` while the web
// source stage runs, so a tool's lazy loads are checked too, and `holdToolGuard` for the compile child's whole life.
// The hook is registered while any guard holds and deregistered when the last one ends. Not covered: code a tool
// evaluates without Node's loader (vm, `new Function`), and the editor configs, which an editor's own stylelint or
// ESLint loads.
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fold } from '../../check/files.js';
import type { CheckUnitResult } from '../../core/types.js';
import { boundaryRefusal, committedRefusal, coveringEntry, isKitCode, trustBoundary, type TrustBoundary } from './packages.js';
import { ToolRefusedError } from './tools.js';

interface Guard {
  boundary: TrustBoundary; // the work tree's real top and its folded tracked node_modules paths
  refusals: ToolRefusedError[];
}

const active: Guard[] = [];
let hooks: { deregister(): void } | null = null;
// The tool each loaded file was resolved for (real paths), so a transitive refusal names the tool that pulled it in.
const toolOf = new Map<string, string>();
const reals = new Map<string, string>();

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const posix = (root: string, file: string) => path.relative(root, file).split(path.sep).join('/');
const realOf = (file: string): string => {
  let real = reals.get(file);
  if (real === undefined) {
    try {
      real = realpathSync.native(file);
    } catch {
      real = file; // not there: Node's own load fails and says so
    }
    reals.set(file, real);
  }
  return real;
};
// The package a file lies in: the name after its last node_modules segment (folded, as inNodeModulesFolder), scoped
// names included.
const packageOf = (file: string): string | null => {
  const parts = file.split(path.sep);
  const at = fold(parts.join('/')).split('/').lastIndexOf('node_modules');
  if (at === -1 || at + 1 >= parts.length) return null;
  return parts[at + 1]!.startsWith('@') && at + 2 < parts.length ? `${parts[at + 1]}/${parts[at + 2]}` : parts[at + 1]!;
};

const NOT_INSTALLED = "inside the repo (its git work tree) only installed code under node_modules runs while a tool runs, and this file isn't under node_modules";


// The policy, for one resolved file: throws (and records, in every active guard) the refusal of a repo file that isn't
// untracked node_modules code.
function check(url: string, parentURL: string | undefined): void {
  const file = realOf(fileURLToPath(url));
  const parent = parentURL?.startsWith('file:') ? realOf(fileURLToPath(parentURL)) : null;
  // a file in a guarded repo was loaded for a tool; anything else that imports (izzy-ds itself) starts a tool's load
  const fromProject = parent !== null && !isKitCode(parent) && active.some((g) => within(g.boundary.guardTop, parent));
  const tool = fromProject ? (toolOf.get(parent) ?? packageOf(parent) ?? 'a project file') : (packageOf(file) ?? path.basename(path.dirname(file)));
  for (const g of active) {
    const refused = boundaryRefusal(g.boundary, file);
    if (refused === null) continue;
    const rel = posix(g.boundary.top, file);
    const entry = refused === 'committed' ? coveringEntry(g.boundary, file) : undefined;
    const importer = fromProject ? (packageOf(parent) ?? posix(g.boundary.top, parent)) : 'izzy-ds';
    const reason = entry === undefined ? NOT_INSTALLED : committedRefusal(g.boundary, entry, `; ${rel} is imported by ${importer}`);
    const refusal = new ToolRefusedError(
      tool,
      entry === undefined ? `izzy-ds doesn't load ${rel} (imported by ${importer}) for ${tool}: ${reason}` : `izzy-ds won't load ${tool}: ${reason}`,
      { file: rel, reason },
    );
    for (const each of active) each.refusals.push(refusal);
    throw refusal;
  }
  if (!toolOf.has(file)) toolOf.set(file, tool);
}

function enter(root: string): Guard {
  let real: string;
  try {
    real = realpathSync.native(root);
  } catch {
    real = path.resolve(root);
  }
  const guard: Guard = { boundary: trustBoundary(real), refusals: [] };
  active.push(guard);
  hooks ??= registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (active.length > 0 && resolved.url.startsWith('file:')) check(resolved.url, context.parentURL);
      return resolved;
    },
  });
  return guard;
}

function leave(guard: Guard): void {
  const at = active.indexOf(guard);
  if (at !== -1) active.splice(at, 1);
  if (active.length === 0 && hooks !== null) {
    hooks.deregister();
    hooks = null;
    toolOf.clear();
    reals.clear();
  }
}

/**
 * Runs `run` (one tool's load) under the hook for the repo at `root`. A refusal during it rejects the call with that
 * ToolRefusedError, even when the tool caught the error it got or wrapped it in its own.
 */
export async function guarded<T>(root: string, run: () => Promise<T>): Promise<T> {
  const guard = enter(root);
  try {
    const value = await run();
    if (guard.refusals.length > 0) throw guard.refusals[0]!;
    return value;
  } catch (err) {
    throw guard.refusals[0] ?? err;
  } finally {
    leave(guard);
  }
}

/**
 * Records a refusal the module hook made in another process (the compile child), in every active guard, so the source
 * stage reports it under `web:compat:<tool>` exactly as a refusal made here.
 */
export function reportRefusal(refusal: ToolRefusedError): void {
  for (const each of active) each.refusals.push(refusal);
}

/** Holds the hook for the rest of the process (the compile child): its refusals, as they happen. */
export function holdToolGuard(root: string): { readonly refusals: readonly ToolRefusedError[] } {
  return enter(root);
}

// The stage's tool a refused package's tool runs under (run-source.ts's `web:source:<tool>` units), whose units a refusal
// replaces.
function unitTool(pkg: string): string {
  if (/^(?:stylelint(?:-.+)?|postcss-(?:html|scss|less)|sass|sass-embedded|less)$/.test(pkg)) return 'stylelint';
  if (/^(?:eslint(?:-plugin-.+)?|typescript-eslint|@typescript-eslint\/.+)$/.test(pkg)) return 'eslint';
  if (/^(?:svelte|vue|astro|@astrojs\/.+|@vue\/.+)$/.test(pkg)) return 'templates';
  if (/^(?:tailwindcss|@tailwindcss\/.+)$/.test(pkg)) return 'tailwind';
  return pkg;
}
const errorUnit = (unit: string, detail: string): CheckUnitResult => ({ unit, scope: 'web', stage: 'source', outcome: 'error', findings: [], detail });

/**
 * Runs the web source stage under the hook for the repo at `root`. Each tool a refusal hit gets one error unit, its
 * compat unit `web:compat:<tool>` (the tool that loaded the refused code; a refusal is that tool's compat error, as its
 * other compat errors are) with the first refusal, in place of all the units of the stage's tool it runs under:
 * whatever that reported after a refused load, swallowed or not, can't be trusted. A run that threw for another reason
 * keeps that as a `web:source` error unit.
 */
export async function guardedSource(root: string, run: () => Promise<CheckUnitResult[]>): Promise<CheckUnitResult[]> {
  const guard = enter(root);
  let units: CheckUnitResult[] = [];
  let failure: { err: unknown } | null = null;
  try {
    units = await run();
  } catch (err) {
    failure = { err };
  } finally {
    leave(guard);
  }
  if (guard.refusals.length === 0) {
    if (failure !== null) throw failure.err;
    return units;
  }
  // each refusal is the compat error of the tool that loaded the refused code (`web:compat:<tool>`, as the tool's other
  // compat errors are), and replaces the units of the stage's tool it runs under (unitTool)
  const refused = new Map<string, ToolRefusedError>();
  for (const r of guard.refusals) if (!refused.has(r.tool)) refused.set(r.tool, r);
  const dropped = new Set([...refused.keys()].map(unitTool));
  const owned = (unit: string) => [...dropped].some((t) => unit === `web:source:${t}` || unit.startsWith(`web:source:${t}:`));
  const out = units.filter((u) => !owned(u.unit));
  if (failure !== null && !(failure.err instanceof ToolRefusedError && guard.refusals.includes(failure.err))) {
    out.push(errorUnit('web:source', failure.err instanceof Error ? failure.err.message : String(failure.err)));
  }
  for (const [tool, r] of refused) out.push(errorUnit(`web:compat:${tool}`, r.message));
  return out.sort((a, b) => Buffer.compare(Buffer.from(a.unit), Buffer.from(b.unit))); // run-source.ts's order
}
