// Codex re-check 3, group c, the home artifact. S4-6 invariant: every path the release commits, each listed file and
// tokens-dist/artifact.json itself, passes the one check that git commits the bytes the working tree holds. S4-8 invariant: a
// walk lists each folder at most once, so a case-only rename of many files in one folder costs one readdir of it, never
// one per file (counted, not timed). The token fixture is the labelled basic fixture; every other file is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { listedTwin, newListings } from '../../src/lifecycle/home/artifact.js';
import { oneName } from '../helpers/mac-only.js';
import { tempDir } from '../helpers/temp.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { git, isolateGit } from '../support/git.js';

// counts every readdir the code under test makes (the work, not the time)
const readdirs: string[] = [];
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    readdir: ((p: unknown, ...rest: unknown[]) => {
      readdirs.push(String(p));
      return (real.readdir as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof real.readdir,
  };
});

beforeEach(() => isolateGit());

const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};

describe('S4-6: an attribute on tokens-dist/artifact.json alone is refused', { timeout: 300_000 }, () => {
  it('a filter (Git LFS) on the generated manifest only refuses the build, naming tokens-dist/artifact.json', async () => {
    const home = fs.realpathSync.native(await copyFixture('basic'));
    git(home, 'init', '-q', '-b', 'main');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    write(home, '.gitattributes', 'tokens-dist/artifact.json filter=lfs\n');
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(/^tokens-dist\/artifact\.json has the git attribute filter=lfs, /);
    expect(fs.existsSync(path.join(home, 'tokens-dist/artifact.json'))).toBe(false);
  });

  it('builds once the attribute is unset for it', async () => {
    const home = fs.realpathSync.native(await copyFixture('basic'));
    git(home, 'init', '-q', '-b', 'main');
    write(home, 'PRODUCT.md', '# Product (test input)\n');
    write(home, '.gitattributes', 'tokens-dist/artifact.json filter=lfs\ntokens-dist/artifact.json -filter\n');
    await runBuild(home, await loadConfig(home), generators);
    expect(fs.existsSync(path.join(home, 'tokens-dist/artifact.json'))).toBe(true);
  });
});

// whether this disk resolves a name in another letter case to the same entry
function caseInsensitive(dir: string): boolean {
  fs.writeFileSync(path.join(dir, 'probe-a'), '');
  try {
    return fs.existsSync(path.join(dir, 'PROBE-A'));
  } finally {
    fs.rmSync(path.join(dir, 'probe-a'));
  }
}

describe('S4-8: one listing per folder per walk', () => {
  const root = fs.realpathSync.native(tempDir('izzy-ds-s48-'));
  it.runIf(oneName(caseInsensitive(root)))('a case-only rename of 300 files in one folder lists that folder once', async () => {
    const N = 300;
    const byFold = new Map<string, string>();
    const onDisk: string[] = [];
    for (let i = 0; i < N; i++) {
      const old = `.izzy-ds/home/specs/components/button-${i}.md`; // test input: the spelling on disk
      const listed = `.izzy-ds/home/specs/components/Button-${i}.md`; // the home's new spelling
      write(root, old, `# Button ${i} (test input)\n`);
      byFold.set(listed.toLowerCase(), listed);
      onDisk.push(old);
    }
    const listings = newListings();
    readdirs.length = 0;
    for (const p of onDisk) expect(await listedTwin(root, p, byFold, listings)).toBe(true); // one file, the listed spelling only resolves to it
    // one readdir per folder on the way (root, .izzy-ds, home, specs, components), whatever N is
    expect(readdirs.length).toBeLessThanOrEqual(5);
  });
});
