// Hardening round 2, row 10: run-build.test.ts failed once with `ENOENT: lstat '.git/objects/maintenance.lock'`: git 2.56
// starts a detached auto-maintenance after a commit, which creates and removes that lock while the test's `listing` walks
// the repository. The walk is the test's own (product code never reads .git). Every path below is a test input.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { git, initRepo, isolateGit } from '../support/git.js';
import { listing } from '../support/listing.js';
import { tempDir } from '../helpers/temp.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('listing', () => {
  it('skips an entry that vanishes between the directory read and its stat, and a directory that vanishes', () => {
    const dir = tempDir('izzy-listing-');
    fs.mkdirSync(path.join(dir, 'objects'));
    fs.writeFileSync(path.join(dir, 'objects', 'maintenance.lock'), '');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    fs.mkdirSync(path.join(dir, 'gone'));
    const real = fs.lstatSync;
    // the race: git removes the lock (and a directory) after readdir listed them
    vi.spyOn(fs, 'lstatSync').mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
      const name = String(p);
      if (name.endsWith('maintenance.lock') || name.endsWith(`${path.sep}gone`)) throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${name}'`), { code: 'ENOENT' });
      return (real as (...a: unknown[]) => fs.Stats)(p, ...rest);
    }) as typeof fs.lstatSync);
    const seen = listing(dir).map((l) => l.split(' ')[0]);
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(seen).toEqual(['a.txt', 'objects/']);
  });
  it('still throws any other error', () => {
    const dir = tempDir('izzy-listing-');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    vi.spyOn(fs, 'lstatSync').mockImplementation((() => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); }) as never);
    const run = () => listing(dir);
    expect(run).toThrow('EACCES');
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a test repository never auto-maintains', () => {
  it('git() and isolateGit() turn maintenance and gc off, for the commit and for any git the code under test starts', () => {
    isolateGit();
    const dir = tempDir('izzy-listing-');
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    initRepo(dir);
    expect(git(dir, 'config', '--get', 'maintenance.auto').trim()).toBe('false');
    expect(execFileSync('git', ['config', '--get', 'maintenance.auto'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('false');
    expect(execFileSync('git', ['config', '--get', 'gc.auto'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('0');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  it('git() alone, without isolateGit(), also runs with them off', () => {
    const dir = tempDir('izzy-listing-');
    git(dir, 'init', '-q');
    expect(git(dir, 'config', '--get', 'maintenance.auto').trim()).toBe('false');
    expect(git(dir, 'config', '--get', 'gc.auto').trim()).toBe('0');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
