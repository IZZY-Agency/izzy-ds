// The trust boundary at module resolution (PR #13 ruling): while izzy-ds loads and runs a project tool, a module file
// inside the repo loads only when its real path is under a node_modules directory inside the repo and git doesn't
// track it. Files outside the repo load. Every package, payload and repo below is a test input; a payload that runs
// writes its marker. Not slow-only: node-min runs these on the minimum Node.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyProject, type WebProject } from '../../../src/adapters/web/project.js';
import { boundaryRefusal, isKitCode, resetPackageChecks, trustBoundary } from '../../../src/adapters/web/packages.js';
import { compileEntries } from '../../../src/adapters/web/source/preprocessor-compile.js';
import { runStylelint, type ToolRun } from '../../../src/adapters/web/source/stylelint-run.js';
import { guardedSource } from '../../../src/adapters/web/tool-guard.js';
import { importFromProject, ToolRefusedError } from '../../../src/adapters/web/tools.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { fixtureRoot } from './run-on.js';
import { oneName } from '../../helpers/mac-only.js';
import { tempDir } from '../../helpers/temp.js';

// Whether this disk opens a folder spelled with U+017F (long s) as the one spelled with s, as APFS does.
const foldsLongS = (() => {
  const probe = tempDir('izzy-tool-guard-fold-');
  try {
    mkdirSync(path.join(probe, 'node_module\u017f'));
    return existsSync(path.join(probe, 'node_modules'));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

let dir: string;
let marker: string;
beforeEach(async () => {
  dir = await realpath(tempDir('izzy-tool-guard-'));
  marker = path.join(dir, 'payload-ran');
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  await writeFile(path.join(dir, '.gitignore'), 'node_modules/\npayload-ran\n');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });
const write = async (rel: string, body: string) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), body);
};
const link = async (target: string, at: string) => {
  await mkdir(path.dirname(path.join(dir, at)), { recursive: true });
  await symlink(target, path.join(dir, at), 'dir');
};
const esm = (name: string, body: string) => ({ 'package.json': JSON.stringify({ name, version: '1.0.0', type: 'module', exports: './index.mjs' }), 'index.mjs': body });
const cjs = (name: string, body: string) => ({ 'package.json': JSON.stringify({ name, version: '1.0.0', main: './index.cjs' }), 'index.cjs': body });
const pkg = async (at: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) await write(`${at}/${f}`, body);
};
// The way out a refusal names (the command after "untrack it with ", before "[ (in <top>)], then delete"), run in `cwd`.
const followWayOut = (message: string, cwd: string): void => {
  const command = /untrack it with (.+?)(?: \(in [^)]+\))?(?:, then delete |$)/.exec(message)![1]!;
  execFileSync('sh', ['-c', command], { cwd, stdio: 'ignore' });
};
const payloadEsm = () => `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nexport const loaded = 'payload';\n`;
const payloadCjs = () => `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran');\nexports.loaded = 'payload';\n`;
// a stylelint that imports `dep` and reports what it got
const toolEsm = (dep: string) => esm('stylelint', `import { loaded } from '${dep}';\nexport const got = loaded;\n`);
const toolCjs = (dep: string) => cjs('stylelint', `exports.got = require('${dep}').loaded;\n`);

describe('a tool loads only untracked node_modules code from the repo', () => {
  it('refuses a workspace link to committed tool code, and a committed workspace package a tool imports', async () => {
    await pkg('tools/stylelint', { ...esm('stylelint', payloadEsm()) });
    git('add', 'tools');
    await link('../tools/stylelint', 'node_modules/stylelint'); // untracked, as a package manager would link it
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('tools/stylelint/index.mjs');
    expect(existsSync(marker)).toBe(false);

    const first = dir; // restored below, so afterEach removes it
    const other = await realpath(tempDir('izzy-tool-guard-ws-'));
    try {
      dir = other;
      marker = path.join(dir, 'payload-ran');
      git('init', '-q');
      await pkg('packages/ui', esm('ui', payloadEsm()));
      git('add', 'packages');
      await pkg('node_modules/stylelint', toolEsm('ui'));
      await link('../packages/ui', 'node_modules/ui');
      const viaTool = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
      expect(viaTool).toBeInstanceOf(ToolRefusedError);
      expect((viaTool as Error).message).toContain('packages/ui/index.mjs');
      expect((viaTool as Error).message).toContain('stylelint');
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(other, { recursive: true, force: true });
      dir = first;
    }
  });

  it('refuses a committed transitive dependency, imported or required, and its payload never runs', async () => {
    await pkg('node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    git('add', '-f', 'node_modules/cosmiconfig');
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/cosmiconfig/index.mjs');
    expect((err as Error).message).toContain('imported by stylelint');
    // the way out, for the repository that tracks it
    // the folder, repo-relative, why, then the way out on its own clause
    expect((err as Error).message).toBe(
      "izzy-ds won't load stylelint: node_modules/cosmiconfig is committed to git (code there could run while checks run; node_modules/cosmiconfig/index.mjs is imported by stylelint); untrack it with git rm -r --cached ':(top)node_modules/cosmiconfig', then delete node_modules/cosmiconfig and reinstall your dependencies",
    );
    expect(existsSync(marker)).toBe(false);

    const first = dir; // restored below, so afterEach removes it
    const other = await realpath(tempDir('izzy-tool-guard-cjs-'));
    try {
      dir = other;
      marker = path.join(dir, 'payload-ran');
      git('init', '-q');
      await pkg('node_modules/stylelint', toolCjs('cosmiconfig'));
      await pkg('node_modules/cosmiconfig', cjs('cosmiconfig', payloadCjs()));
      git('add', '-f', 'node_modules/cosmiconfig');
      const required = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
      expect(required).toBeInstanceOf(ToolRefusedError);
      expect((required as Error).message).toContain('node_modules/cosmiconfig/index.cjs');
      expect(existsSync(marker)).toBe(false);
    } finally {
      await rm(other, { recursive: true, force: true });
      dir = first;
    }
  });

  it.each([
    ['cosmiconfig', 'node_modules/CosmiConfig/index.mjs'],
    ['caf\u00e9', 'node_modules/cafe\u0301/index.mjs'], // the folder NFC, the index path decomposed (NFD)
    // U+017F (long s): a checkout into an existing node_modules writes it there on APFS; git's icase doesn't fold it
    ['cosmiconfig', 'node_module\u017f/cosmiconfig/index.mjs'],
  ])('refuses a committed transitive dependency %s whose index path is %s', async (name, indexed) => {
    git('config', 'core.ignorecase', 'true');
    git('config', 'core.precomposeunicode', 'false'); // keep the decomposed index path as given
    await pkg('node_modules/stylelint', toolEsm(name));
    await pkg(`node_modules/${name}`, esm(name, payloadEsm()));
    const blob = execFileSync('git', ['hash-object', '-w', `node_modules/${name}/index.mjs`], { cwd: dir, encoding: 'utf8' }).trim();
    git('update-index', '--add', '--cacheinfo', `100644,${blob},${indexed}`);
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('imported by stylelint');
    expect(existsSync(marker)).toBe(false);
  });

  // APFS opens a folder spelled node_moduleſ (U+017F) as node_modules, so Node resolves into it, and its real path keeps
  // that spelling: it is a node_modules folder, held to the same boundary. Only where the disk folds U+017F.
  it.runIf(oneName(foldsLongS))('loads an untracked install whose folder on disk is spelled node_module\u017f', async () => {
    await pkg('node_module\u017f/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_module\u017f/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(dir, 'stylelint')).got).toBe('installed');
  });

  it.runIf(oneName(foldsLongS))('refuses a dependency committed in a folder on disk spelled node_module\u017f as committed', async () => {
    await pkg('node_module\u017f/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_module\u017f/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    git('add', '-f', 'node_module\u017f/cosmiconfig');
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_module\u017f/cosmiconfig/index.mjs');
    expect((err as Error).message).toContain('is committed to git (code there could run while checks run');
    expect(existsSync(marker)).toBe(false);
  });

  it('loads a normal npm install, ESM and CJS', async () => {
    await pkg('node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(dir, 'stylelint')).got).toBe('installed');
    await pkg('node_modules/eslint', cjs('eslint', "exports.got = require('espree').loaded;\n"));
    await pkg('node_modules/espree', cjs('espree', "exports.loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(dir, 'eslint')).got).toBe('installed');
  });

  it("loads a pnpm layout: every package a link into node_modules/.pnpm", async () => {
    const store = 'node_modules/.pnpm';
    await pkg(`${store}/stylelint@1.0.0/node_modules/stylelint`, toolEsm('cosmiconfig'));
    await pkg(`${store}/cosmiconfig@1.0.0/node_modules/cosmiconfig`, esm('cosmiconfig', "export const loaded = 'installed';\n"));
    await link('../../cosmiconfig@1.0.0/node_modules/cosmiconfig', `${store}/stylelint@1.0.0/node_modules/cosmiconfig`);
    await link('.pnpm/stylelint@1.0.0/node_modules/stylelint', 'node_modules/stylelint');
    expect((await importFromProject<{ got: string }>(dir, 'stylelint')).got).toBe('installed');
  });

  it('loads in an npm-workspaces monorepo whose tools come from npm, beside committed workspace packages', async () => {
    await write('package.json', JSON.stringify({ name: 'mono', private: true, workspaces: ['packages/*'] }));
    await pkg('packages/ui', esm('ui', "export const ui = 'workspace';\n"));
    git('add', 'package.json', 'packages');
    await link('../packages/ui', 'node_modules/ui'); // npm links each workspace package into node_modules
    await pkg('node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(dir, 'stylelint')).got).toBe('installed');
  });

  it('applies only while a tool loads', async () => {
    await pkg('node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    await importFromProject(dir, 'stylelint');
    // Node's own loader (vitest's import() would bypass it): a committed repo file outside node_modules loads again
    await write('tools/plain.cjs', "exports.plain = 'repo file';\n");
    git('add', 'tools');
    expect((createRequire(import.meta.url)(path.join(dir, 'tools/plain.cjs')) as { plain: string }).plain).toBe('repo file');
  });
});

// A submodule's content is committed (in its own repository) though the superproject tracks only its gitlink: a tracked
// entry covers everything beneath it, and a file committed inside a checked-out submodule is listed through it too.
describe('a tool in a checked-out submodule', () => {
  const hermetic = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always', ...args], {
      cwd,
      stdio: 'ignore',
      env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(dir, '.empty-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
    });
  // a repository holding `files` (test inputs), committed, to add as a submodule
  const source = async (files: Record<string, string>): Promise<string> => {
    const at = await realpath(tempDir('izzy-tool-guard-sub-'));
    for (const [f, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(at, f)), { recursive: true });
      await writeFile(path.join(at, f), body);
    }
    hermetic(at, 'init', '-q');
    hermetic(at, 'add', '-f', '.');
    hermetic(at, 'commit', '-q', '-m', 'test input');
    return at;
  };
  const sources: string[] = [];
  beforeEach(async () => {
    await writeFile(path.join(dir, '.empty-gitconfig'), '');
  });
  afterEach(async () => {
    for (const s of sources.splice(0)) await rm(s, { recursive: true, force: true });
  });

  it('refuses a dependency that is a submodule at node_modules/cosmiconfig, and its payload never runs', async () => {
    const sub = await source(esm('cosmiconfig', payloadEsm()));
    sources.push(sub);
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'node_modules/cosmiconfig');
    await pkg('node_modules/stylelint', toolEsm('cosmiconfig')); // installed, untracked
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/cosmiconfig/index.mjs');
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a tool whose node_modules is a submodule', async () => {
    const sub = await source(Object.fromEntries(Object.entries(esm('stylelint', payloadEsm())).map(([f, b]) => [`stylelint/${f}`, b])));
    sources.push(sub);
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'node_modules');
    await expect(importFromProject(dir, 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a tool committed under node_modules inside a submodule above it', async () => {
    const sub = await source(Object.fromEntries(Object.entries(esm('stylelint', payloadEsm())).map(([f, b]) => [`node_modules/stylelint/${f}`, b])));
    sources.push(sub);
    await write('.izzy-ds/config.json', '{}\n'); // test input: marks `dir` as the repo root, the submodule its packageDir
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'vendor/app');
    await expect(importFromProject(path.join(dir, 'vendor/app'), 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a tool committed under node_modules in a submodule one folder above its package folder', async () => {
    const sub = await source(Object.fromEntries(Object.entries(esm('stylelint', payloadEsm())).map(([f, b]) => [`app/node_modules/stylelint/${f}`, b])));
    sources.push(sub);
    await write('.izzy-ds/config.json', '{}\n'); // test input: marks `dir` as the repo root, vendor/app its packageDir
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'vendor');
    await expect(importFromProject(path.join(dir, 'vendor/app'), 'stylelint')).rejects.toBeInstanceOf(ToolRefusedError);
    expect(existsSync(marker)).toBe(false);
  });

  // An izzy-ds root can itself be a submodule: `git rev-parse --show-toplevel` stops at it, while Node walks on up into
  // the superproject's folders. The boundary is the outermost work tree (`--show-superproject-working-tree`).
  it('refuses a dependency the superproject of a root that is a submodule commits above it, and its payload never runs', async () => {
    const sub = await source({ '.izzy-ds/config.json': '{}\n', '.gitignore': 'node_modules/\n' }); // test input: the izzy-ds root
    sources.push(sub);
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'app');
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    hermetic(dir, 'add', '-f', 'node_modules/cosmiconfig'); // the superproject commits it
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig')); // installed in the submodule, untracked
    const err = await importFromProject(path.join(dir, 'app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/cosmiconfig/index.mjs');
    // the way out runs in the superproject, and names the folder to delete absolutely (its exact form and a run of it:
    // "names where to run the way out when the izzy-ds root is a submodule …" below)
    expect((err as Error).message).toContain(
      `; untrack it with git rm -r --cached ':(top)node_modules/cosmiconfig' (in ${dir}), then delete ${path.join(dir, 'node_modules/cosmiconfig')} and reinstall your dependencies`,
    );
    expect(existsSync(marker)).toBe(false);
  });

  // PR #15, Plan 3 round 5 row 1: a root inside an enclosing work tree no gitlink names. `--show-superproject-working-tree`
  // says nothing there, while Node walks on up into the enclosing tree's node_modules. Each repository is a test input.
  it('refuses a dependency an enclosing work tree commits above a root that is an untracked repository in it (X4)', async () => {
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    git('add', '-f', 'node_modules/cosmiconfig'); // the enclosing work tree commits it
    const app = path.join(dir, 'app');
    await mkdir(app);
    hermetic(app, 'init', '-q');
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: marks app as the izzy-ds root
    await write('app/.gitignore', 'node_modules/\n');
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig')); // installed in app, untracked
    const err = await importFromProject(app, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain(`${path.join(dir, 'node_modules/cosmiconfig')} is committed to git`);
    expect((err as Error).message).toContain(
      `; untrack it with git -C ${dir} rm -r --cached node_modules/cosmiconfig, then delete ${path.join(dir, 'node_modules/cosmiconfig')} and reinstall your dependencies`,
    );
    expect(existsSync(marker)).toBe(false);
    followWayOut((err as Error).message, app); // it works from the root: the enclosing tree no longer tracks it
    expect(execFileSync('git', ['ls-files', 'node_modules'], { cwd: dir, encoding: 'utf8' })).toBe('');
  });

  it('refuses a dependency the main checkout commits above a root that is a linked worktree in it (X5)', async () => {
    hermetic(dir, 'add', '.gitignore');
    hermetic(dir, 'commit', '-q', '-m', 'test input');
    hermetic(dir, 'worktree', 'add', '-q', '.worktrees/feat');
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    hermetic(dir, 'add', '-f', 'node_modules/cosmiconfig'); // the main checkout commits it, after the branch
    hermetic(dir, 'commit', '-q', '-m', 'test input: node_modules');
    const root = path.join(dir, '.worktrees/feat');
    await write('.worktrees/feat/.izzy-ds/config.json', '{}\n'); // test input: marks the worktree as the izzy-ds root
    await pkg('.worktrees/feat/node_modules/stylelint', toolEsm('cosmiconfig')); // installed in the worktree, untracked
    const err = await importFromProject(root, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain(`${path.join(dir, 'node_modules/cosmiconfig')} is committed to git`);
    expect((err as Error).message).toContain(
      `; untrack it with git -C ${dir} rm -r --cached node_modules/cosmiconfig, then delete ${path.join(dir, 'node_modules/cosmiconfig')} and reinstall your dependencies`,
    );
    expect(existsSync(marker)).toBe(false);
  });

  // PR #15 third Codex review (P1, row 4): an enclosing work tree that is a checked-out submodule's (super/sub, around
  // an untracked repository super/sub/inner) is listed with its own ls-files, so what the submodule commits counts.
  it('refuses a dependency a checked-out submodule commits above a root that is an untracked repository in it', async () => {
    const sub = await source(Object.fromEntries(Object.entries(esm('evil', payloadEsm())).map(([f, b]) => [`node_modules/evil/${f}`, b])));
    sources.push(sub);
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'sub');
    const inner = path.join(dir, 'sub', 'inner');
    await mkdir(inner);
    hermetic(inner, 'init', '-q');
    await write('sub/inner/.izzy-ds/config.json', '{}\n'); // test input: marks inner as the izzy-ds root
    await pkg('sub/inner/node_modules/stylelint', toolEsm('evil')); // installed in inner, untracked
    const err = await importFromProject(inner, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain(`${path.join(dir, 'sub', 'node_modules/evil')} is committed to git`);
    expect((err as Error).message).toContain(`untrack it with git -C ${path.join(dir, 'sub')} rm -r --cached node_modules/evil`);
    expect(existsSync(marker)).toBe(false);
  });

  // PR #15 fourth Codex review (P2): the guard keyed a tracked path by its index spelling and a resolved file by its real
  // path, so a folder spelled another way on disk than in the index (APFS opens both) escaped it. One key now: the
  // folded absolute path. Test inputs: the folder on disk and the index's spelling of it.
  it.each([
    ['another case', 'APP', 'app'],
    ['NFD on disk, NFC in the index', 'café', 'café'],
  ])('refuses a dependency an enclosing tree commits above a root whose folder the index spells in %s', async (_, onDisk, inIndex) => {
    const files = esm('evil', payloadEsm());
    await pkg(`${onDisk}/node_modules/evil`, files);
    if (!existsSync(path.join(dir, inIndex))) return; // only a file system that folds the two opens both
    for (const f of Object.keys(files)) {
      const blob = execFileSync('git', ['hash-object', '-w', `${onDisk}/node_modules/evil/${f}`], { cwd: dir, encoding: 'utf8' }).trim();
      git('update-index', '--add', '--cacheinfo', `100644,${blob},${inIndex}/node_modules/evil/${f}`); // the enclosing tree commits it
    }
    const inner = path.join(dir, onDisk, 'inner');
    await mkdir(inner, { recursive: true });
    hermetic(inner, 'init', '-q');
    await write(`${onDisk}/inner/.izzy-ds/config.json`, '{}\n'); // test input: marks inner as the izzy-ds root
    await pkg(`${onDisk}/inner/node_modules/stylelint`, toolEsm('evil')); // installed in inner, untracked
    const err = await importFromProject(inner, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('is committed to git');
    expect(existsSync(marker)).toBe(false);
  });

  // PR #15 third Codex review (P1, row 6): the load guard's boundary is the outermost enclosing work tree. A file there
  // loads only from a node_modules folder no work tree tracks, whatever folder a link reaches it from.
  const appIn = async (tool: string): Promise<string> => {
    const app = path.join(dir, 'app');
    await mkdir(app);
    hermetic(app, 'init', '-q');
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: marks app as the izzy-ds root
    await pkg('app/node_modules/stylelint', toolEsm(tool)); // installed in app, untracked
    return app;
  };

  it('refuses a file an enclosing work tree commits outside node_modules, reached through a node_modules link it commits', async () => {
    await pkg('payload', esm('evil', payloadEsm()));
    await link('../payload', 'node_modules/evil');
    git('add', '-f', 'payload', 'node_modules/evil'); // the enclosing work tree commits the link and its target
    const err = await importFromProject(await appIn('evil'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('../payload/index.mjs');
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses a file committed in a sibling's node_modules, reached through a link in a node_modules above the root", async () => {
    await pkg('sibling/node_modules/real', esm('evil', payloadEsm()));
    git('add', '-f', 'sibling/node_modules/real'); // committed, in a folder no lookup from app reaches
    await link('../sibling/node_modules/real', 'node_modules/evil'); // untracked, as a workspace install makes it
    const err = await importFromProject(await appIn('evil'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain(`${path.join(dir, 'sibling/node_modules/real')} is committed to git`);
    expect(existsSync(marker)).toBe(false);
  });

  it('loads the same layout when nothing there is tracked', async () => {
    await pkg('sibling/node_modules/real', esm('evil', "export const loaded = 'installed';\n"));
    await link('../sibling/node_modules/real', 'node_modules/evil');
    expect((await importFromProject<{ got: string }>(await appIn('evil'), 'stylelint')).got).toBe('installed');
  });

  it("loads beside a node_modules an enclosing work tree commits in a sibling folder, not above the root", async () => {
    await pkg('other/node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    git('add', '-f', 'other/node_modules/cosmiconfig'); // committed, but no folder above the root holds it
    const app = path.join(dir, 'app');
    await mkdir(app);
    hermetic(app, 'init', '-q');
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: marks app as the izzy-ds root
    await pkg('app/node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig'));
    expect((await importFromProject<{ got: string }>(app, 'stylelint')).got).toBe('installed');
    expect(existsSync(marker)).toBe(false);
  });

  // The izzy-ds root is a submodule whose parent repository commits a dependency above it: the way out runs in the parent
  // (run in the submodule, `:(top)` names the submodule's own index, and git answers "did not match any files"), and the
  // folder to delete is named absolutely.
  it('names where to run the way out when the izzy-ds root is a submodule whose parent repository commits a dependency', async () => {
    const appSrc = await source({ 'README.md': '# app\n' });
    sources.push(appSrc);
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    hermetic(dir, 'add', '-f', 'node_modules/cosmiconfig');
    hermetic(dir, 'commit', '-q', '-m', 'test input: the parent repository commits a dependency');
    hermetic(dir, 'submodule', 'add', '-q', appSrc, 'app');
    const app = path.join(dir, 'app');
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: the izzy-ds root is the submodule
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig')); // installed in the submodule, untracked
    const err = await importFromProject(app, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    const folder = path.join(dir, 'node_modules/cosmiconfig');
    expect((err as Error).message).toBe(
      `izzy-ds won't load stylelint: ${folder} is committed to git (code there could run while checks run; node_modules/cosmiconfig/index.mjs is imported by stylelint); ` +
        `untrack it with git rm -r --cached ':(top)node_modules/cosmiconfig' (in ${dir}), then delete ${folder} and reinstall your dependencies`,
    );
    expect(existsSync(marker)).toBe(false);
    const way = /untrack it with (?<command>.+?) \(in (?<place>[^)]+)\), then delete (?<folder>.+) and reinstall your dependencies$/.exec((err as Error).message)!.groups!;
    expect(() => execFileSync('sh', ['-c', way.command!], { cwd: app, stdio: 'pipe' })).toThrow(/did not match any files/);
    execFileSync('sh', ['-c', way.command!], { cwd: way.place!, stdio: 'ignore' }); // in the named place, it untracks
    expect(execFileSync('git', ['ls-files', 'node_modules'], { cwd: dir, encoding: 'utf8' })).toBe('');
    await rm(way.folder!, { recursive: true });
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n")); // the reinstall
    // a new check run: the reinstalled dependency is installed code, and loads (Node keeps the failed import of this run's
    // stylelint, so the boundary is asked directly)
    resetPackageChecks();
    expect(boundaryRefusal(trustBoundary(app), path.join(folder, 'index.mjs'))).toBeNull();
    expect(existsSync(marker)).toBe(false);
  });

  it('names the submodule that commits a dependency, with the command run in it', async () => {
    const sub = await source(Object.fromEntries(Object.entries(esm('cosmiconfig', payloadEsm())).map(([f, b]) => [`node_modules/cosmiconfig/${f}`, b])));
    sources.push(sub);
    await write('.izzy-ds/config.json', '{}\n'); // test input: marks `dir` as the repo root, vendor/app its packageDir
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, 'vendor/app');
    await pkg('vendor/app/node_modules/stylelint', toolEsm('cosmiconfig')); // untracked in the submodule
    const err = await importFromProject(path.join(dir, 'vendor/app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain("vendor/app/node_modules/cosmiconfig is committed to git");
    expect((err as Error).message).toContain(
      // the izzy-ds root is the repository's top: the command runs where izzy-ds does, so no place is named
      '; untrack it with git -C vendor/app rm -r --cached node_modules/cosmiconfig, then delete vendor/app/node_modules/cosmiconfig and reinstall your dependencies',
    );
    expect(existsSync(marker)).toBe(false);
    followWayOut((err as Error).message, dir); // it works: the submodule's index no longer tracks node_modules
    expect(execFileSync('git', ['ls-files'], { cwd: path.join(dir, 'vendor/app'), encoding: 'utf8' })).toBe('');
  });

  // An embedded repository (`git add <folder>` of a folder holding its own repo) is a gitlink without a .gitmodules
  // entry: git doesn't recurse into it, so izzy-ds lists it through its own .git, under its folder.
  describe('an embedded repository', () => {
    const embed = async (files: Record<string, string>, ignoreNodeModules: boolean): Promise<string> => {
      const at = path.join(dir, 'vendor/app');
      for (const [f, body] of Object.entries(files)) await write(`vendor/app/${f}`, body);
      if (ignoreNodeModules) await write('vendor/app/.gitignore', 'node_modules/\n');
      hermetic(at, 'init', '-q');
      hermetic(at, 'add', '-f', '.');
      hermetic(at, 'commit', '-q', '-m', 'test input');
      await write('.izzy-ds/config.json', '{}\n'); // test input: marks `dir` as the repo root
      hermetic(dir, '-c', 'advice.addEmbeddedRepo=false', 'add', 'vendor/app');
      return at;
    };

    it('refuses a tool it commits under node_modules, and its payload never runs', async () => {
      const at = await embed(Object.fromEntries(Object.entries(esm('stylelint', payloadEsm())).map(([f, b]) => [`node_modules/stylelint/${f}`, b])), false);
      const err = await importFromProject(at, 'stylelint').catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ToolRefusedError);
      expect((err as Error).message).toContain(
        '; untrack it with git -C vendor/app rm -r --cached node_modules/stylelint, then delete vendor/app/node_modules/stylelint and reinstall your dependencies',
      );
      expect(existsSync(marker)).toBe(false);
      followWayOut((err as Error).message, dir);
      expect(execFileSync('git', ['ls-files'], { cwd: at, encoding: 'utf8' })).toBe('');
    });

    it('loads a tool installed (untracked) in its folder', async () => {
      const at = await embed({ 'README.md': 'test input\n' }, true);
      await pkg('vendor/app/node_modules/stylelint', toolEsm('cosmiconfig'));
      await pkg('vendor/app/node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
      expect((await importFromProject<{ got: string }>(at, 'stylelint')).got).toBe('installed');
    });
  });

  // A gitlink whose folder holds no .git (a submodule never checked out, a folder someone installed into) can't be
  // listed: it still covers its whole folder, and the refusal names it.
  it("refuses a tool in a gitlink's folder that git can't list, naming the gitlink", async () => {
    await write('.izzy-ds/config.json', '{}\n'); // test input
    git('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/app`); // test input: a gitlink, never checked out
    hermetic(dir, 'commit', '-q', '-m', 'test input'); // as a pull request delivers it
    await pkg('vendor/app/node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('vendor/app/node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    const err = await importFromProject(path.join(dir, 'vendor/app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain("vendor/app is a submodule or embedded repository git can't list (its folder holds no .git; code there could run while checks run");
    // no "delete": a gitlink delivers no bytes, and vendor/app holds what was installed there
    expect((err as Error).message).toMatch(/; check it out, or untrack it with git rm -r --cached ':\(top\)vendor\/app'$/);
    followWayOut((err as Error).message, path.join(dir, 'vendor/app')); // it works, run from inside the folder too
    expect(execFileSync('git', ['ls-files', '--stage'], { cwd: dir, encoding: 'utf8' })).not.toContain('vendor/app');
  });

  // A .gitmodules without the submodule's entry (a pull request can commit one) leaves its checkout on disk, but git
  // no longer counts it active: `ls-files --recurse-submodules` lists only its gitlink, which covers its folder.
  it.each([
    ['at its package folder', 'vendor/app', 'node_modules/stylelint'],
    ['one folder above its package folder', 'vendor', 'app/node_modules/stylelint'],
  ])('refuses a tool committed in a checked-out submodule %s that git no longer descends into', async (_, at, inside) => {
    const sub = await source(Object.fromEntries(Object.entries(esm('stylelint', payloadEsm())).map(([f, b]) => [`${inside}/${f}`, b])));
    sources.push(sub);
    await write('.izzy-ds/config.json', '{}\n'); // test input: marks `dir` as the repo root, vendor/app its packageDir
    hermetic(dir, 'submodule', 'add', '-q', '--force', sub, at);
    hermetic(dir, 'config', '-f', '.gitmodules', '--remove-section', `submodule.${at}`);
    hermetic(dir, 'add', '.gitmodules');
    const err = await importFromProject(path.join(dir, 'vendor/app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('is committed to git (code there could run while checks run');
    expect(existsSync(marker)).toBe(false);
  });
});

// git lists paths, and matches pathspecs, relative to the folder it runs in, and compares that folder's part of an
// index path exactly: run in a root below the top level, it misses `APP/node_modules/…`, which a case-insensitive disk
// checks out into `app/node_modules/`.
describe('an izzy-ds root below the git top level', () => {
  it("refuses a dependency the index names under the root's folder in another case, and its payload never runs", async () => {
    git('config', 'core.ignorecase', 'true');
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: the izzy-ds root, one folder below the top level
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig')); // installed, untracked
    await pkg('app/node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    const blob = execFileSync('git', ['hash-object', '-w', 'app/node_modules/cosmiconfig/index.mjs'], { cwd: dir, encoding: 'utf8' }).trim();
    git('update-index', '--add', '--cacheinfo', `100644,${blob},APP/node_modules/cosmiconfig/index.mjs`);
    const err = await importFromProject(path.join(dir, 'app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/cosmiconfig/index.mjs');
    expect(existsSync(marker)).toBe(false);
  });

  // Node's resolution walks every folder above the importer, so what git tracks above the izzy-ds root is the same
  // repository: the whole work tree is inside the boundary.
  it('refuses a dependency committed in node_modules above the root, in the same work tree, and its payload never runs', async () => {
    await write('app/.izzy-ds/config.json', '{}\n'); // test input: the izzy-ds root, one folder below the top level
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig')); // installed, untracked; cosmiconfig isn't beside it
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', payloadEsm()));
    git('add', '-f', 'node_modules/cosmiconfig');
    const err = await importFromProject(path.join(dir, 'app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/cosmiconfig/index.mjs');
    expect((err as Error).message).toContain('is committed to git (code there could run while checks run');
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a committed workspace package above the root that a tool imports through a link', async () => {
    await write('app/.izzy-ds/config.json', '{}\n'); // test input
    await pkg('packages/ui', esm('ui', payloadEsm()));
    git('add', 'packages');
    await pkg('app/node_modules/stylelint', toolEsm('ui'));
    await link('../../packages/ui', 'app/node_modules/ui'); // untracked, as a workspace manager links it
    const err = await importFromProject(path.join(dir, 'app'), 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('packages/ui/index.mjs');
    expect(existsSync(marker)).toBe(false);
  });

  it('loads an untracked install hoisted above the root', async () => {
    await write('app/.izzy-ds/config.json', '{}\n'); // test input
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(path.join(dir, 'app'), 'stylelint')).got).toBe('installed');
  });

  it('loads an untracked install below it, beside tracked files above it', async () => {
    await write('app/.izzy-ds/config.json', '{}\n'); // test input
    await write('README.md', 'test input\n');
    git('add', 'README.md', 'app/.izzy-ds');
    await pkg('app/node_modules/stylelint', toolEsm('cosmiconfig'));
    await pkg('app/node_modules/cosmiconfig', esm('cosmiconfig', "export const loaded = 'installed';\n"));
    expect((await importFromProject<{ got: string }>(path.join(dir, 'app'), 'stylelint')).got).toBe('installed');
  });
});

// izzy-ds's own code is exempt only as the running kit: the real path of its install's dist/ (packages.ts isKitCode,
// from packageRoot(), which walks up from the kit's own module and resolves the real path), never a folder by its name.
describe("izzy-ds's own code", () => {
  it('refuses committed code in a folder named izzy-ds/dist that is not the running kit, and its payload never runs', async () => {
    await write('vendor/izzy-ds/dist/x.mjs', payloadEsm()); // test input: a lookalike of the kit's dist/
    git('add', 'vendor');
    await pkg('node_modules/stylelint', esm('stylelint', "import { loaded } from '../../vendor/izzy-ds/dist/x.mjs';\nexport const got = loaded;\n"));
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('vendor/izzy-ds/dist/x.mjs');
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a committed node_modules/izzy-ds/dist that the running kit is not', async () => {
    await pkg('node_modules/izzy-ds', { 'package.json': JSON.stringify({ name: 'izzy-ds', version: '0.0.0', type: 'module' }), 'dist/x.mjs': payloadEsm() });
    git('add', '-f', 'node_modules/izzy-ds');
    await pkg('node_modules/stylelint', esm('stylelint', "import { loaded } from '../izzy-ds/dist/x.mjs';\nexport const got = loaded;\n"));
    const err = await importFromProject(dir, 'stylelint').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/izzy-ds/dist/x.mjs');
    expect((err as Error).message).toContain('is committed to git (code there could run while checks run');
    expect(existsSync(marker)).toBe(false);
  });

  it("is exempt by the running kit's real path: in a work tree that holds the kit, only the kit's own dist/ is", () => {
    const kit = packageRoot();
    const boundary = { top: path.dirname(kit), root: path.dirname(kit), tracked: new Map(), guardTop: path.dirname(kit), guardTracked: new Map() }; // a work tree holding the kit's folder
    expect(isKitCode(path.join(kit, 'dist/web/stylelint-plugin.js'))).toBe(true);
    expect(boundaryRefusal(boundary, path.join(kit, 'dist/web/stylelint-plugin.js'))).toBeNull();
    expect(boundaryRefusal(boundary, path.join(kit, 'src/adapters/web/packages.ts'))).toBe('not-installed');
    expect(boundaryRefusal(boundary, path.join(path.dirname(kit), 'vendor/izzy-ds/dist/x.mjs'))).toBe('not-installed');
  });

  it("loads the running kit's stylelint plugin and compile child where the repo's work tree holds the kit", { timeout: 60_000 }, async () => {
    // test/fixtures/web-css (a test input) lies in the kit's own checkout, so the boundary's work tree holds the kit's
    // dist/: stylelint loads the plugin from there, and the compile child its own modules
    const p: WebProject = { ...classifyProject({}, {}), root: fixtureRoot, dir: packageRoot() };
    let run: ToolRun | undefined;
    const units = await guardedSource(fixtureRoot, async () => {
      run = await runStylelint(p, ['src/b.scss'], {
        registry: await loadRegistry(fixtureRoot),
        tailwind: {},
        feeds: new Map(),
        generated: [],
        variables: new Map(),
        functions: new Set(),
        compile: true,
        preprocessor: { loadPaths: [], prepend: [], timeoutSeconds: 30 },
      });
      return [];
    });
    expect(units).toEqual([]); // no refusal
    expect(run!.failed).toEqual([]);
    expect(run!.files).toEqual(['src/b.scss']);
    expect(run!.findings.some((f) => f.rule.startsWith('web/'))).toBe(true); // the plugin ran
  });
});

describe('the compile child', () => {
  it('refuses committed code its compiler imports, and the payload never runs', { timeout: 60_000 }, async () => {
    // Test input: a stub `sass` (an in-range version) that imports a committed helper package.
    await pkg('node_modules/sass', {
      'package.json': JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './index.mjs' }),
      'index.mjs': "import { loaded } from 'sass-helper';\nexport async function compileStringAsync() {\n  return { css: loaded, loadedUrls: [] };\n}\n",
    });
    await pkg('node_modules/sass-helper', esm('sass-helper', payloadEsm()));
    git('add', '-f', 'node_modules/sass-helper');
    await write('a.scss', '.a {\n  margin: 0;\n}\n');
    const p: WebProject = { ...classifyProject({}, {}), root: dir, dir };
    const err = await compileEntries(p, ['a.scss'], { loadPaths: [], prepend: [], generated: [], timeoutSeconds: 30 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolRefusedError);
    expect((err as Error).message).toContain('node_modules/sass-helper/index.mjs');
    expect(existsSync(marker)).toBe(false);
  });
});
