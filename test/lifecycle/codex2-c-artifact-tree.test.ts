// Codex re-check, round 2, group c (R4-9): a home artifact's files must make a tree every consumer's disk can hold. The
// producer and every reader apply one rule (artifactTreeProblem): no character Windows refuses, and no two paths a
// case-insensitive disk takes for one file, or for a file and a folder, the artifact's own path among them. Every path,
// digest and file below is a test input.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { runBuild } from '../../src/build/run-build.js';
import { loadConfig } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ARTIFACT_PATH, ArtifactError, artifactTreeProblem, parseArtifact } from '../../src/lifecycle/home/artifact.js';
import { prettyJson } from '../../src/lifecycle/json.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

const D = 'sha256:' + 'c'.repeat(64);
function artifactJson(paths: string[]): string {
  const files = Object.fromEntries(paths.map((p) => [p, D]));
  return prettyJson({ version: 1, kit: '0.1.0', tools: {}, generators: [], sourceCommit: null, inputsDigest: sha256(prettyJson(files)), files });
}

describe('artifactTreeProblem (R4-9)', () => {
  it('accepts a tree every disk can hold', () => {
    expect(artifactTreeProblem(['specs/foundations/header.md', 'specs/foundations/notes/a.md', 'tokens-dist/registry.json', 'PRODUCT.md'])).toBeNull();
  });

  it('refuses a file and a folder that fold to one name, in either order', () => {
    expect(artifactTreeProblem(['specs/foundations/Header.md', 'specs/foundations/header.md/notes.md'])).toEqual({
      path: 'specs/foundations/header.md/notes.md',
      reason: 'needs a folder where specs/foundations/Header.md is a file on a case-insensitive disk',
    });
    expect(artifactTreeProblem(['specs/foundations/header.md', 'specs/foundations/Header.md/notes.md'])).toEqual({
      path: 'specs/foundations/header.md',
      reason: 'is a file where specs/foundations/Header.md/notes.md needs a folder of that name on a case-insensitive disk',
    });
  });

  it('refuses a folder at the artifact’s own path, and a file where tokens-dist/ must be a folder', () => {
    expect(artifactTreeProblem(['tokens-dist/Artifact.json/x.md'])?.reason).toBe(`needs a folder where ${ARTIFACT_PATH} is a file on a case-insensitive disk`);
    expect(artifactTreeProblem(['TOKENS-DIST'])?.reason).toBe(`is a file where ${ARTIFACT_PATH} needs a folder of that name on a case-insensitive disk`);
    expect(artifactTreeProblem(['tokens-dist/ARTIFACT.json'])?.reason).toBe(`and ${ARTIFACT_PATH} differ only in letter case or Unicode form, so a case-insensitive disk can't hold both`);
  });

  it('refuses folded duplicates and Unicode forms', () => {
    expect(artifactTreeProblem(['specs/b.md', 'specs/B.md'])?.path).toBe('specs/b.md');
    expect(artifactTreeProblem(['specs/café.md', 'specs/café.md'])).not.toBeNull();
  });

  it.each(['What?.md', 'a<b.md', 'a>b.md', 'say"hi".md', 'a|b.md', 'star*.md'])('refuses %s, which Windows can’t create', (name) => {
    expect(artifactTreeProblem([`specs/${name}`])?.reason).toMatch(/^holds ".+", which Windows can't put in a file name, so a consumer there can't mirror it$/);
  });
});

describe('every reader applies it: parseArtifact', () => {
  it('refuses an artifact whose files fold into a file and a folder', () => {
    expect(() => parseArtifact(artifactJson(['specs/foundations/Header.md', 'specs/foundations/header.md/notes.md']))).toThrow(ArtifactError);
    expect(() => parseArtifact(artifactJson(['specs/foundations/Header.md', 'specs/foundations/header.md/notes.md']))).toThrow(
      `${ARTIFACT_PATH} lists "specs/foundations/header.md/notes.md", which needs a folder where specs/foundations/Header.md is a file on a case-insensitive disk`,
    );
    expect(() => parseArtifact(artifactJson(['specs/What?.md']))).toThrow(/lists "specs\/What\?\.md", which holds "\?"/);
    expect(parseArtifact(artifactJson(['specs/a.md'])).files).toEqual({ 'specs/a.md': D });
  });
});

describe('the producer applies it: build', { timeout: 300_000 }, () => {
  // Windows can't create the name, which is the point; the rule itself is tested above on every OS
  it.skipIf(process.platform === 'win32')('refuses a spec named What?.md', async () => {
    const home = await copyFixture('basic');
    fs.mkdirSync(path.join(home, 'specs/components'), { recursive: true });
    fs.writeFileSync(path.join(home, 'specs/components/What?.md'), '# test input\n');
    await expect(runBuild(home, await loadConfig(home), generators)).rejects.toThrow(/specs\/components\/What\?\.md holds "\?", which Windows can't put in a file name/);
  });
});
