// scripts/check-packed.mjs (review 1 of PR #80): the pack job's check of what `npm pack --json` packed. One case packs a
// temp copy for real (`npm pack --dry-run --json`, nothing written, nothing published); the others are npm pack outputs
// written in the test (test inputs).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROOT, runScript, scratchRepo, writeAt } from '../helpers/release-scratch.js';

const SCRIPT = 'scripts/check-packed.mjs';
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as { name: string; version: string };

function withManifest(): string {
  const repo = scratchRepo([SCRIPT, 'scripts/write-native-manifest.mjs', 'package.json', 'compat.json']);
  writeAt(repo, 'native-dist/ios/tool', 'test input\n');
  expect(runScript(repo, 'scripts/write-native-manifest.mjs').status).toBe(0);
  return repo;
}

/** An npm pack --json output for one tarball of `paths` (test input). */
function packOutput(repo: string, paths: string[], over: Record<string, unknown> = {}): string {
  const file = path.join(repo, 'pack.json');
  const entry = { name: pkg.name, version: pkg.version, filename: `${pkg.name}-${pkg.version}.tgz`, files: paths.map((p) => ({ path: p, size: 1, mode: 420 })), ...over };
  writeFileSync(file, JSON.stringify([entry]));
  return file;
}

const GOOD = ['package.json', 'README.md', 'LICENSE', 'compat.json', 'dist/cli/index.js', 'native-dist/manifest.json', 'native-dist/ios/tool'];

describe('check-packed.mjs', () => {
  it("accepts npm's own pack output of a copy holding the manifest and its native file", () => {
    const repo = withManifest();
    const r = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: repo, encoding: 'utf8', shell: process.platform === 'win32' });
    expect(r.status, r.stderr).toBe(0);
    writeFileSync(path.join(repo, 'pack.json'), r.stdout);
    const out = runScript(repo, SCRIPT, [path.join(repo, 'pack.json')]);
    expect(out.status, out.out).toBe(0);
  });

  it('accepts a full listing of files inside package.json files', () => {
    const repo = withManifest();
    expect(runScript(repo, SCRIPT, [packOutput(repo, GOOD)]).status).toBe(0);
  });

  const refusals: [string, (repo: string) => string, string][] = [
    ['no native manifest', (repo) => packOutput(repo, GOOD.filter((p) => p !== 'native-dist/manifest.json')), 'native-dist/manifest.json'],
    ['a listed native file missing', (repo) => packOutput(repo, GOOD.filter((p) => p !== 'native-dist/ios/tool')), 'native-dist/ios/tool'],
    ['a file outside package.json files', (repo) => packOutput(repo, [...GOOD, 'test/repo/release.test.ts']), 'test/repo/release.test.ts'],
    ['another version', (repo) => packOutput(repo, GOOD, { version: '9.9.9' }), '9.9.9'],
    ['two tarballs', (repo) => {
      const file = packOutput(repo, GOOD);
      const one = JSON.parse(readFileSync(file, 'utf8')) as unknown[];
      writeFileSync(file, JSON.stringify([...one, ...one]));
      return file;
    }, 'one tarball'],
  ];
  for (const [what, make, names] of refusals) {
    it(`refuses ${what}, naming it`, () => {
      const repo = withManifest();
      const r = runScript(repo, SCRIPT, [make(repo)]);
      expect(r.status, r.out).toBe(1);
      expect(r.out).toContain(names);
    });
  }
});
