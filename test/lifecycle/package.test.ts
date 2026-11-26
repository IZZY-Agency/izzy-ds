import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { cliCommand, kitVersion, localCli } from '../../src/lifecycle/package.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// Every version and package root below is a test input.
const UNVERSIONED = /npx izzy-ds(?!@\d)/;
const pkgJson = (version: string) => JSON.stringify({ name: 'izzy-ds', version }) + '\n';

describe('kitVersion', () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const r of roots.splice(0)) await removeRepo(r);
  });

  it("returns the version in that package root's package.json", async () => {
    const pkgRoot = await makeRepo({ 'package.json': pkgJson('9.9.9') });
    roots.push(pkgRoot);
    expect(kitVersion(pkgRoot)).toBe('9.9.9');
  });

  it("defaults to this repo's own package.json", () => {
    const own = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    expect(kitVersion()).toBe(own.version);
  });

  it('refuses a package root that is not izzy-ds, or a version that is not exact', async () => {
    const other = await makeRepo({ 'package.json': JSON.stringify({ name: 'other', version: '1.0.0' }) });
    const loose = await makeRepo({ 'package.json': pkgJson('^1.0.0') });
    roots.push(other, loose);
    expect(() => kitVersion(other)).toThrow(/izzy-ds/);
    expect(() => kitVersion(loose)).toThrow(/\^1\.0\.0/);
  });
});

describe('localCli', () => {
  it('names the package dir binary', () => {
    expect(localCli('.')).toBe('./node_modules/.bin/izzy-ds');
    expect(localCli('web')).toBe('web/node_modules/.bin/izzy-ds');
    expect(localCli('apps/site')).toBe('apps/site/node_modules/.bin/izzy-ds');
    // PR #21 review: a path outside [A-Za-z0-9@+._/-] is one quoted shell word (test inputs)
    expect(localCli('web app')).toBe("'web app/node_modules/.bin/izzy-ds'");
    expect(localCli("a;b'c")).toBe("'a;b'\\''c/node_modules/.bin/izzy-ds'");
  });
});

describe('cliCommand', () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const r of roots.splice(0)) await removeRepo(r);
  });
  async function setup(repoFiles: Record<string, string>): Promise<{ root: string; pkgRoot: string }> {
    const pkgRoot = await makeRepo({ 'package.json': pkgJson('9.9.9') });
    const root = await makeRepo(repoFiles);
    roots.push(pkgRoot, root);
    return { root, pkgRoot };
  }

  it('pins npx to the running version while izzy-ds is not installed', async () => {
    const { root, pkgRoot } = await setup({ 'package.json': '{}\n' });
    const out = await cliCommand(root, '.', pkgRoot);
    expect(out).toBe('npx izzy-ds@9.9.9');
    expect(out).not.toMatch(UNVERSIONED);
  });

  it('names the local binary when the installed izzy-ds is the running version', async () => {
    const { root, pkgRoot } = await setup({ 'node_modules/izzy-ds/package.json': pkgJson('9.9.9') });
    expect(await cliCommand(root, '.', pkgRoot)).toBe('./node_modules/.bin/izzy-ds');
  });

  it('pins npx when the installed izzy-ds is another version', async () => {
    const { root, pkgRoot } = await setup({ 'node_modules/izzy-ds/package.json': pkgJson('9.9.8') });
    const out = await cliCommand(root, '.', pkgRoot);
    expect(out).toBe('npx izzy-ds@9.9.9');
    expect(out).not.toMatch(UNVERSIONED);
  });

  it('looks under packageDir', async () => {
    const { root, pkgRoot } = await setup({ 'web/node_modules/izzy-ds/package.json': pkgJson('9.9.9') });
    expect(await cliCommand(root, 'web', pkgRoot)).toBe('web/node_modules/.bin/izzy-ds');
    // the root install does not count for another packageDir
    const other = await setup({ 'node_modules/izzy-ds/package.json': pkgJson('9.9.9') });
    expect(await cliCommand(other.root, 'web', other.pkgRoot)).toBe('npx izzy-ds@9.9.9');
  });

  it('pins npx when the installed package.json is unreadable JSON, or packageDir leaves the repo', async () => {
    const { root, pkgRoot } = await setup({ 'node_modules/izzy-ds/package.json': '{nope' });
    expect(await cliCommand(root, '.', pkgRoot)).toBe('npx izzy-ds@9.9.9');
    expect(await cliCommand(root, '../x', pkgRoot)).toBe('npx izzy-ds@9.9.9');
  });
});
