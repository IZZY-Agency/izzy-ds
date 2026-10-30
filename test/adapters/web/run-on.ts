// A test helper (Plan 4 Task 4): runs runStylelint on test-input sources written to a temp root.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { collectFeeds, collectScope } from '../../../src/adapters/web/source/feeds.js';
import { runStylelint, type ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';

// test/fixtures/web-css is a test input: its registry (prefix fx) serves every run here.
export const fixtureRoot = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-css'));

export interface RunOnOptions {
  variables?: 'run' | 'none'; // 'run': the definitions collectScope finds; default none
  compile?: boolean; // the compiled check (the CLI default); default off, for source-level tests
  tools?: (dir: string) => string; // the directory the project's packages resolve from (default: the kit's)
  run?: string[]; // the files the run covers (default: every source)
  generated?: string[];
  preprocessor?: { loadPaths?: string[]; prepend?: string[] };
  before?: (dir: string) => void; // called with the root once the sources are written
}

/** Writes `sources` (repo-relative path → text) to a temp root, runs runStylelint, and removes the root. */
export async function runOn(sources: Record<string, string>, opts: RunOnOptions = {}): Promise<ToolRun> {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-stylelint-run-')));
  try {
    for (const [file, text] of Object.entries(sources)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    opts.before?.(dir);
    const p: WebProject = { ...classifyProject({}, {}), root: dir, dir: opts.tools?.(dir) ?? fixtureRoot };
    const list = [...(opts.run ?? Object.keys(sources))].sort();
    // the run's files and the prepend files that are plain files in the root (a missing or linked one is the run's to report)
    const readable = (f: string) => existsSync(path.join(dir, f)) && !lstatSync(path.join(dir, f)).isSymbolicLink();
    const inputs = [...new Set([...list, ...(opts.preprocessor?.prepend ?? []).filter(readable)])].map((f) => ({ path: f, text: readFileSync(path.join(dir, f), 'utf8') }));
    const scope =
      opts.variables === 'run'
        ? await collectScope(inputs, p)
        : { feeds: await collectFeeds(inputs, p), variables: new Map<string, string[]>(), functions: new Set<string>() };
    return await runStylelint(p, list, {
      registry: await loadRegistry(fixtureRoot),
      tailwind: {},
      feeds: scope.feeds,
      generated: opts.generated ?? [],
      variables: scope.variables,
      functions: scope.functions,
      compile: opts.compile ?? false,
      ...(opts.preprocessor ? { preprocessor: { loadPaths: opts.preprocessor.loadPaths ?? [], prepend: opts.preprocessor.prepend ?? [] } } : {}),
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Links the kit's installed packages into `<dir>/node_modules`, and returns `dir` (the project's package directory). */
export function linkKitPackages(dir: string, names: readonly string[]): string {
  mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  for (const name of names) symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(dir, 'node_modules', name), 'dir');
  return dir;
}

/** The linters and syntaxes every run needs. */
export const LINTERS = ['stylelint', 'stylelint-declaration-strict-value', 'postcss-scss', 'postcss-less', 'postcss-html'] as const;

/** The compiled findings of a run, as [file, line, rule, snippet, the "(in the compiled CSS of …)" suffix], sorted. */
export const compiledRows = (run: ToolRun) =>
  run.findings
    .filter((f) => f.message.includes('(in the compiled CSS of '))
    .map((f) => [f.file, f.line, f.rule, f.snippet, f.message.slice(f.message.indexOf('(in the'))])
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
