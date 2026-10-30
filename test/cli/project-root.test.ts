// How the CLI finds the project root (W1 guide final check): from the current folder up to the nearest one holding
// .izzy-ds/config.json, never above the git work tree's top (outside git, up to the filesystem root); a global
// --root overrides the walk. The folders and the (empty) config files below are test inputs.
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { projectRoot } from '../../src/cli/project-root.js';
import { ConfigError } from '../../src/core/config.js';
import { tempDir } from '../helpers/temp.js';

const GUIDE = "izzy-ds init isn't built yet: set the project up by hand (https://github.com/IZZY-Agency/izzy-ds/blob/main/docs/guides/web-w1-setup.md)";
let tmp: string;
beforeEach(() => {
  tmp = realpathSync(tempDir('izzy-ds-root-'));
});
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
    expect(await notFound(cwd)).toBe(`(file): .izzy-ds/config.json not found (searched ${cwd}, ${path.join(tmp, 'outer', 'repo')}); ${GUIDE}`);
  });

  // Intended: a nested project (a config in a folder below the repo's) is its own project from inside it.
  it('takes a nested config closer to the current folder', async () => {
    gitInit(dir('repo'));
    config('repo');
    config('repo', 'app');
    expect(await projectRoot(dir('repo', 'app', 'src'), undefined)).toBe(path.join(tmp, 'repo', 'app'));
  });

  it('outside git, walks up to the filesystem root, and names every folder when there is none', async () => {
    config('plain');
    expect(await projectRoot(dir('plain', 'a', 'b'), undefined)).toBe(path.join(tmp, 'plain'));
    const cwd = dir('none', 'x', 'y');
    expect(await notFound(cwd)).toBe(`(file): .izzy-ds/config.json not found (searched ${upTo(cwd, path.parse(cwd).root).join(', ')}); ${GUIDE}`);
  });
});
