// Codex re-check 4 T4-12: the S4-8 invariant (a walk lists each folder at most once) through its two real callers, not
// through a listing the test makes itself (codex3-c-artifact.test.ts): sync's deletes (syncSteps) and the home check
// (homeArtifactCheck.run). A home renamed 300 specs in one folder in letter case only; the consumer's mounted copy still
// holds the old spellings. Each caller asks listedTwin about all 300, which lists the folder to tell an alias from an
// entry; that costs one readdir of the folder per walk, never one per file (counted, not timed). So the test runs the same
// on a case-sensitive disk, lstat of a listed spelling is answered with the stat of the file on disk (same device and
// inode, as a case-insensitive disk answers), so listedTwin always reaches the listing. Every file is a test input; the
// spec text is the labelled fixture test/fixtures/specs/components/button.md.
import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_PATH, loadConfig, type Config, type HomePin } from '../../src/core/config.js';
import { HOME_DIR } from '../../src/core/layout.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, homeArtifactCheck, parseArtifact } from '../../src/lifecycle/home/artifact.js';
import { syncSteps } from '../../src/lifecycle/home/sync.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import { tempDir } from '../helpers/temp.js';
import { isolateGit } from '../support/git.js';

const LISTED = /([\\/])Button-(\d+)\.md$/; // the home's new spelling
const readdirs: string[] = [];
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    readdir: ((p: unknown, ...rest: unknown[]) => {
      readdirs.push(String(p));
      return (real.readdir as (...a: unknown[]) => unknown)(p, ...rest);
    }) as typeof real.readdir,
    // the listed spelling resolves to the file on disk, as a case-insensitive disk resolves it
    lstat: ((p: unknown, ...rest: unknown[]) => {
      const at = typeof p === 'string' ? p.replace(LISTED, '$1button-$2.md') : p;
      return (real.lstat as (...a: unknown[]) => unknown)(at, ...rest);
    }) as typeof real.lstat,
  };
});

beforeEach(() => isolateGit());

const N = 300;
const FOLDER = `${HOME_DIR}/specs/components`;
const SPEC = fs.readFileSync(path.resolve('test/fixtures/specs/components/button.md')); // test input
const write = (root: string, rel: string, data: string | Uint8Array) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const artifactText = (files: Record<string, string>) =>
  // test input: an artifact shaped as Task 8 writes it, listing `files`
  prettyJson({ version: 1, kit: '0.0.0-test', tools: {}, generators: [], sourceCommit: null, inputsDigest: sha256(prettyJson(files)), files });
function consumerConfig(home: HomePin): string {
  const config = {
    version: 1,
    role: 'consumer',
    prefix: 'fx',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'strict' },
    platforms: { web: { level: 'strict', gaps: [], source: [], generated: [], options: {} } },
    home,
  };
  return JSON.stringify(config, null, 2) + '\n';
}

// A consumer whose mounted home holds button-<i>.md, pinned to an artifact that lists Button-<i>.md (the same bytes).
function renamedHome() {
  const root = fs.realpathSync.native(tempDir('izzy-ds-t412-'));
  const listed: Record<string, string> = {};
  const files = new Map<string, Uint8Array>();
  for (let i = 0; i < N; i++) {
    write(root, `${FOLDER}/button-${i}.md`, SPEC);
    listed[`specs/components/Button-${i}.md`] = sha256(SPEC);
    files.set(`specs/components/Button-${i}.md`, SPEC);
  }
  const artifact = artifactText(listed);
  files.set(ARTIFACT_PATH, Buffer.from(artifact));
  write(root, `${HOME_DIR}/${ARTIFACT_PATH}`, artifact);
  // test inputs: the pin's url, ref and commit; its digest is the mounted artifact's own
  const pin: HomePin = { url: 'vendor/home', ref: 'izzy-ds-home@0.1.0', commit: 'a'.repeat(40), digest: sha256(artifact) };
  write(root, CONFIG_PATH, consumerConfig(pin));
  return { root, fetched: { commit: 'c'.repeat(40), digest: sha256(artifact), artifact: parseArtifact(artifact), files } };
}
const ofFolder = (root: string) => readdirs.filter((p) => path.resolve(p) === path.join(root, ...FOLDER.split('/'))).length;

describe('T4-12: one listing of a folder per walk, through sync and the home check', { timeout: 120_000 }, () => {
  it('syncSteps keeps all 300 case-only renames (listed twins) and lists their folder a bounded number of times', async () => {
    const { root, fetched } = renamedHome();
    const config = await loadConfig(root);
    readdirs.length = 0;
    const { steps } = await syncSteps(root, fetched, config, []);
    // every old spelling is the very file its listed spelling reaches: none is deleted
    expect(steps.filter((s) => s.kind === 'delete')).toEqual([]);
    // the walk that finds the mounted files lists the folder once, the twin check once more: never once per file
    expect(ofFolder(root)).toBeLessThanOrEqual(2);
    expect(readdirs.length).toBeLessThan(20);
  });

  it('the home check asks the same of all 300 and lists their folder a bounded number of times', async () => {
    const { root } = renamedHome();
    const config: Config = await loadConfig(root);
    readdirs.length = 0;
    const ctx = { root, config, registry: null, specs: [], tier: 'pr', scope: { all: true } } as unknown as Parameters<typeof homeArtifactCheck.run>[0];
    const result = await homeArtifactCheck.run(ctx);
    // the old spellings are no unlisted files; on a case-sensitive disk the listed spellings themselves can't be read
    // (only lstat answers for them here), so the verdict is asserted where the disk resolves them
    const caseInsensitive = fs.existsSync(path.join(root, FOLDER, 'Button-0.md'));
    if (caseInsensitive) expect(result).toEqual([expect.objectContaining({ outcome: 'pass' })]);
    else expect(JSON.stringify(result)).not.toContain('button-0.md');
    expect(ofFolder(root)).toBeLessThanOrEqual(2);
    expect(readdirs.length).toBeLessThan(20);
  });
});
