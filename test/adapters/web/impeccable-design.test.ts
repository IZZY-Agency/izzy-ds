// The DESIGN.md lookup mirror (src/adapters/web/source/impeccable-design.ts) against the engine itself: for each
// workspace layout, the mirror finds the root's DESIGN.md exactly when impeccable reports drift from it. Every tree here
// is a test input: a repo (with `.git`) whose root holds DESIGN.md and whose `apps/web` package uses Inter.
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { classifyProject } from '../../../src/adapters/web/project.js';
import { designLookups } from '../../../src/adapters/web/source/impeccable-design.js';
import { runImpeccable } from '../../../src/adapters/web/source/impeccable-run.js';
import { tempDir } from '../../helpers/temp.js';
import { STORED_CLI as CLI } from '../../lifecycle/helpers/printed.js';

// Every fs/promises call goes through the real one; the outside tests check which folders and files were opened.
vi.mock('node:fs/promises', { spy: true });

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const design = readFileSync(path.join(import.meta.dirname, '../../fixtures/web-impeccable/DESIGN.md'), 'utf8');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = realpathSync(tempDir('izzy-ds-impeccable-workspace-'));
  dirs.push(root);
  const all: Record<string, string> = {
    'DESIGN.md': design,
    'apps/web/package.json': '{ "name": "web", "private": true }\n',
    'apps/web/src/a.css': '.a { font-family: Inter; }\n',
    ...files,
  };
  mkdirSync(path.join(root, '.git'));
  for (const [f, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    writeFileSync(path.join(root, f), text);
  }
  return root;
}

describe('a workspace root shares its DESIGN.md as impeccable does', () => {
  it.each([
    ['a pnpm-workspace.yaml list', { 'pnpm-workspace.yaml': "packages:\n  - 'apps/*' # the apps\n" }, true],
    ['a pnpm-workspace.yaml flow sequence', { 'pnpm-workspace.yaml': 'packages: ["apps/*"]\n' }, true],
    ['lerna.json packages', { 'lerna.json': '{ "packages": ["apps/*"] }' }, true],
    ['impeccable projectRoots', { '.impeccable/config.json': '{ "projectRoots": ["apps/web"] }' }, true],
    ['a turbo.json with apps/<name>', { 'turbo.json': '{}' }, true],
    ['package.json workspaces with a negation', { 'package.json': '{ "private": true, "workspaces": ["apps/*", "!apps/web"] }' }, false],
    ['no workspace declaration', { 'package.json': '{ "private": true }' }, false],
  ])('%s', async (_, files, inherits) => {
    const root = tree(files);
    const target = path.join(root, 'apps/web/src/a.css');
    const lookup = await designLookups(root)(target);
    expect(lookup).toMatchObject(inherits ? { kind: 'found', dir: root } : { kind: 'none', dir: path.join(root, 'apps/web') });
    const run = await runImpeccable({ ...classifyProject({}, {}), root, dir: repoRoot }, [target], { cli: CLI });
    expect(run.failed).toEqual([]);
    expect(run.raw.some((f) => f.antipattern === 'design-system-font')).toBe(inherits); // the engine agrees
  }, 60_000);
});

describe('the lookup never lists or reads anything outside the repo', () => {
  // A repo (with `.git` and turbo.json, so the engine lists `apps` and `packages` for a project folder) beside an
  // outside folder. Every tree here is a test input.
  function linked() {
    const base = realpathSync(tempDir('izzy-ds-impeccable-outside-'));
    dirs.push(base);
    const outside = path.join(base, 'outside');
    mkdirSync(path.join(outside, 'private-project'), { recursive: true });
    writeFileSync(path.join(outside, 'package.json'), '{ "private": true, "workspaces": ["apps/*"] }\n');
    const root = path.join(base, 'repo');
    mkdirSync(path.join(root, '.git'), { recursive: true });
    mkdirSync(path.join(root, 'src'));
    writeFileSync(path.join(root, 'turbo.json'), '{}\n');
    writeFileSync(path.join(root, 'src/a.css'), '.a { font-family: Inter; }\n');
    return { outside, root, target: path.join(root, 'src/a.css') };
  }
  const refusal = "impeccable would look for DESIGN.md outside the repo from src/a.css; izzy-ds doesn't pass this file";
  const touched = (outside: string, root: string) =>
    [...vi.mocked(fsp.readdir).mock.calls, ...vi.mocked(fsp.opendir).mock.calls, ...vi.mocked(fsp.open).mock.calls]
      .map(([p]) => String(p))
      .filter((p) => p.startsWith(outside) || p.startsWith(path.join(root, 'apps')) || p.startsWith(path.join(root, 'package.json')));

  it('refuses a file whose walk would list a project folder linked outside (apps → outside), and never lists it', async () => {
    const { outside, root, target } = linked();
    symlinkSync(outside, path.join(root, 'apps'), 'dir');
    vi.mocked(fsp.readdir).mockClear();
    vi.mocked(fsp.opendir).mockClear();
    vi.mocked(fsp.open).mockClear();
    const lookup = await designLookups(root)(target);
    expect(touched(outside, root)).toEqual([]);
    expect(lookup).toEqual({ kind: 'outside' });
    const run = await runImpeccable({ ...classifyProject({}, {}), root, dir: repoRoot }, [target], { cli: CLI });
    expect(run.failed).toEqual([{ file: 'src/a.css', error: refusal }]);
  }, 60_000);

  it('refuses a file whose walk would read a workspace file linked outside (package.json → outside)', async () => {
    const { outside, root, target } = linked();
    symlinkSync(path.join(outside, 'package.json'), path.join(root, 'package.json'));
    vi.mocked(fsp.open).mockClear();
    expect(await designLookups(root)(target)).toEqual({ kind: 'outside' });
    expect(touched(outside, root)).toEqual([]);
  });

  it('still lists a project folder linked inside the repo', async () => {
    const { root, target } = linked();
    mkdirSync(path.join(root, 'real-apps/web'), { recursive: true });
    symlinkSync('real-apps', path.join(root, 'apps'), 'dir');
    vi.mocked(fsp.readdir).mockClear();
    expect(await designLookups(root)(target)).toEqual({ kind: 'none', dir: root });
    expect(vi.mocked(fsp.readdir).mock.calls.map(([p]) => String(p))).toContain(path.join(root, 'real-apps')); // by its real path
  });
});

describe('workspace globs match without backtracking', () => {
  // Test inputs: a repo root that declares a workspace pattern, and one package below it whose folder the pattern is
  // matched against. A backtracking matcher stalls on these patterns.
  function workspace(pattern: string, pkg: string[]) {
    const root = tree({ 'pnpm-workspace.yaml': `packages:\n  - '${pattern}'\n` });
    const dir = path.join(root, ...pkg);
    mkdirSync(path.join(dir, 'src'), { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), '{ "name": "pkg", "private": true }\n');
    writeFileSync(path.join(dir, 'src/a.css'), '.a { font-family: Inter; }\n');
    return { root, dir, target: path.join(dir, 'src/a.css') };
  }
  const timed = async <T>(f: () => Promise<T>) => {
    const t0 = performance.now();
    const value = await f();
    return { value, ms: performance.now() - t0 };
  };

  it('a segment pattern of many stars against a long folder name', async () => {
    const miss = workspace(`apps/${'*a'.repeat(32)}b`, ['apps', 'a'.repeat(42)]);
    const out = await timed(() => designLookups(miss.root)(miss.target));
    expect(out.value).toEqual({ kind: 'none', dir: miss.dir });
    expect(out.ms).toBeLessThan(1000);
    const hit = workspace(`apps/${'*a'.repeat(32)}b`, ['apps', `${'a'.repeat(42)}b`]);
    expect(await designLookups(hit.root)(hit.target)).toMatchObject({ kind: 'found', dir: hit.root });
  });

  it('a pattern of many ** segments against a deep folder', async () => {
    const deep = Array.from({ length: 24 }, (_, i) => `d${i}`);
    const miss = workspace(`${'**/'.repeat(24)}x`, deep);
    const out = await timed(() => designLookups(miss.root)(miss.target));
    expect(out.value).toEqual({ kind: 'none', dir: miss.dir });
    expect(out.ms).toBeLessThan(1000);
    const hit = workspace(`${'**/'.repeat(24)}d23`, deep);
    expect(await designLookups(hit.root)(hit.target)).toMatchObject({ kind: 'found', dir: hit.root });
  });
});
