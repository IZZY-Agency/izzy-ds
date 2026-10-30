// The DESIGN.md lookup mirror (src/adapters/web/source/impeccable-design.ts) against the engine itself: for each
// workspace layout, the mirror finds the root's DESIGN.md exactly when impeccable reports drift from it. Every tree here
// is a test input: a repo (with `.git`) whose root holds DESIGN.md and whose `apps/web` package uses Inter.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { classifyProject } from '../../../src/adapters/web/project.js';
import { designLookups } from '../../../src/adapters/web/source/impeccable-design.js';
import { runImpeccable } from '../../../src/adapters/web/source/impeccable-run.js';

const repoRoot = path.resolve(import.meta.dirname, '../../..');
const design = readFileSync(path.join(import.meta.dirname, '../../fixtures/web-impeccable/DESIGN.md'), 'utf8');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tree(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'izzy-ds-impeccable-workspace-')));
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
    const run = await runImpeccable({ ...classifyProject({}, {}), root, dir: repoRoot }, [target]);
    expect(run.failed).toEqual([]);
    expect(run.raw.some((f) => f.antipattern === 'design-system-font')).toBe(inherits); // the engine agrees
  }, 60_000);
});
