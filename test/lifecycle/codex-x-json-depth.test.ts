// Codex review of PR #21, A1-11 (cross item a/4): every reader of repository JSON that refused forbidden keys walked the
// value recursively, copying the ancestor path at each level; a deep value overflowed the stack before any check. Each
// reader now asks the one iterative jsonValueProblem (json.ts). The JSON texts here are test inputs.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseManifest } from '../../src/lifecycle/plan/manifest.js';
import { loadJournal } from '../../src/lifecycle/plan/journal.js';
import { parseArtifact, ArtifactError } from '../../src/lifecycle/home/artifact.js';
import { JOURNAL_PATH } from '../../src/lifecycle/plan/paths.js';
import { PlanError } from '../../src/lifecycle/plan/types.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';

const deep = `${'['.repeat(200_000)}${']'.repeat(200_000)}`;

describe('a deeply nested repository JSON value (A1-11, every reader)', () => {
  it('is refused as invalid by the manifest reader, never a RangeError', () => {
    let err: unknown;
    try { parseManifest(`{"version":1,"x":${deep}}`); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(PlanError);
    expect((err as Error).message).toMatch(/nested deeper than/);
  }, limit(60_000));

  it('is refused as invalid by the journal reader', async () => {
    const root = fs.realpathSync.native(tempDir('izzy-ds-codex-x-depth-'));
    fs.mkdirSync(path.join(root, '.izzy-ds'));
    fs.writeFileSync(path.join(root, JOURNAL_PATH), `{"version":1,"x":${deep}}`);
    const err = await loadJournal(root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanError);
    expect((err as Error).message).toMatch(/nested deeper than/);
  }, limit(60_000));

  it('is refused by the artifact reader', () => {
    let err: unknown;
    try { parseArtifact(`{"version":1,"x":${deep}}`); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(ArtifactError);
    expect((err as Error).message).toMatch(/nested deeper than|not readable/);
  }, limit(60_000));
});
