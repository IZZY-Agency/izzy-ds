// How the CLI finds the project root (W1 guide final check): from the current folder up to the nearest one holding
// .izzy-ds/config.json, never above the git work tree's top (outside git, up to the filesystem root); a global
// --root overrides the walk. The folders and the (empty) config files below are test inputs.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectRoot } from '../../src/cli/project-root.js';
import { GitError } from '../../src/check/git.js';
import { ConfigError } from '../../src/core/config.js';
import { skipOrFail } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { cliAt } from '../lifecycle/helpers/printed.js';
const VERSION = kitVersion(); // the kit's own version, named by the missing-config message

const GUIDE = (start: string) => `set the project up with ${cliAt(start)} init`; // the neutral pinned form, naming the folder searched from (T3-10 ruling)
let tmp: string;
beforeEach(() => {
  tmp = realpathSync.native(tempDir('izzy-ds-root-'));
});
afterEach(() => {
  vi.unstubAllEnvs();
});
// whether the temp folder's file system folds case (APFS's default on macOS): a path spelled in upper case exists
const foldsCase = () => existsSync(tmp.toUpperCase());
const dir = (...parts: string[]) => {
  const d = path.join(tmp, ...parts);
  mkdirSync(d, { recursive: true });
  return d;
};
const config = (...parts: string[]) => writeFileSync(path.join(dir(...parts, '.izzy-ds'), 'config.json'), '{}\n');
const gitInit = (d: string) => execFileSync('git', ['init', '-q'], { cwd: d });
const notFound = async (cwd: string): Promise<string> => {
  const err = await projectRoot(cwd, undefined).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConfigError);
  expect((err as ConfigError).field).toBe('(file)');
  return (err as ConfigError).message;
};
// cwd and every folder above it, up to and including `top`
const upTo = (cwd: string, top: string) => {
  const out: string[] = [];
  for (let d = cwd; ; d = path.dirname(d)) {
    out.push(d);
    if (d === top || path.dirname(d) === d) return out;
  }
};

describe('projectRoot', () => {
  it('finds the config at the git top from a folder below it (app/src)', async () => {
    gitInit(dir('repo'));
    config('repo');
    expect(await projectRoot(dir('repo', 'app', 'src'), undefined)).toBe(path.join(tmp, 'repo'));
  });

  it('takes --root as given, without walking', async () => {
    gitInit(dir('repo'));
    config('repo');
    const other = dir('elsewhere');
    expect(await projectRoot(dir('repo', 'app', 'src'), other)).toBe(other);
    expect(await projectRoot(dir('repo', 'app', 'src'), '../..')).toBe(path.join(tmp, 'repo'));
  });

  it('ignores a config above the git top, and names the folders it searched', async () => {
    config('outer');
    gitInit(dir('outer', 'repo'));
    const cwd = dir('outer', 'repo', 'src');
    expect(await notFound(cwd)).toBe(`.izzy-ds/config.json not found (searched ${cwd}, ${path.join(tmp, 'outer', 'repo')}); ${GUIDE(cwd)}`);
  });

  // Intended: a nested project (a config in a folder below the repo's) is its own project from inside it.
  it('takes a nested config closer to the current folder', async () => {
    gitInit(dir('repo'));
    config('repo');
    config('repo', 'app');
    expect(await projectRoot(dir('repo', 'app', 'src'), undefined)).toBe(path.join(tmp, 'repo', 'app'));
  });

  // PR #15 Codex review (P2): git's top was compared as git spelled it, against the current folder's real path. With
  // GIT_WORK_TREE spelled in another case on a case-folding file system they never matched, and the walk went on past
  // the work tree to a parent project's config.
  it('stops at the work tree when git spells its top in another case, never taking a parent folder\'s config', async (ctx) => {
    if (!foldsCase()) skipOrFail(ctx, 'only a case-folding file system can spell one folder two ways');
    config('outer');
    gitInit(dir('outer', 'repo'));
    const cwd = dir('outer', 'repo', 'src');
    vi.stubEnv('GIT_WORK_TREE', path.join(tmp, 'outer', 'REPO'));
    expect(await notFound(cwd)).toBe(`.izzy-ds/config.json not found (searched ${cwd}, ${path.join(tmp, 'outer', 'repo')}); ${GUIDE(cwd)}`);
  });

  it("refuses, naming it, when git's work tree top can't be resolved, and never walks on", async () => {
    config('outer');
    gitInit(dir('outer', 'repo'));
    const nowhere = path.join(tmp, 'outer', 'nowhere');
    vi.stubEnv('GIT_WORK_TREE', nowhere);
    const err = await projectRoot(dir('outer', 'repo', 'src'), undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(`git's work tree top ${nowhere} can't be resolved (ENOENT), so izzy-ds can't tell where the project ends`);
  });

  it("refuses when the current folder is outside git's work tree top, and never walks on", async () => {
    config('outer');
    gitInit(dir('outer', 'repo'));
    const other = dir('outer', 'other');
    vi.stubEnv('GIT_WORK_TREE', other);
    const cwd = dir('outer', 'repo', 'src');
    const err = await projectRoot(cwd, undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitError);
    expect((err as GitError).message).toBe(`${cwd} is outside git's work tree ${other}, so izzy-ds can't tell where the project ends`);
  });

  it('outside git, walks up to the filesystem root, and names every folder when there is none', async () => {
    config('plain');
    expect(await projectRoot(dir('plain', 'a', 'b'), undefined)).toBe(path.join(tmp, 'plain'));
    const cwd = dir('none', 'x', 'y');
    expect(await notFound(cwd)).toBe(`.izzy-ds/config.json not found (searched ${upTo(cwd, path.parse(cwd).root).join(', ')}); ${GUIDE(cwd)}`);
  });
});
