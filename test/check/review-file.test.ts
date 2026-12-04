// The one accessor of review records (review round 1: A01, A06, A10). Every repo and file here is a labelled test input.
import { mkdir, readFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readReviewFile, REVIEW_MAX_BYTES, ReviewFileError, writeReviewFile } from '../../src/check/review-file.js';
import { makeRepo } from '../support/repo.js';

const REL = '.izzy-ds/reviews/button.json';
const exists = (root: string, rel: string) => readFile(path.join(root, rel)).then(() => true, () => false);

describe('readReviewFile', () => {
  it('reads a regular file at its exact spelling', async () => {
    const root = await makeRepo({ [REL]: '{}\n' });
    const r = await readReviewFile(root, REL);
    expect(r.kind).toBe('ok');
    expect(r.kind === 'ok' && new TextDecoder().decode(r.bytes)).toBe('{}\n');
  });

  it("is 'missing' when the file or a folder is absent", async () => {
    expect((await readReviewFile(await makeRepo({}), REL)).kind).toBe('missing');
    expect((await readReviewFile(await makeRepo({ '.izzy-ds/config.json': '{}' }), REL)).kind).toBe('missing');
  });

  it('refuses a symlinked reviews folder, even one inside the repo (A01)', async () => {
    const root = await makeRepo({ 'docs/reviews/button.json': '{}\n', '.izzy-ds/config.json': '{}' });
    await symlink(path.join(root, 'docs/reviews'), path.join(root, '.izzy-ds/reviews'));
    const r = await readReviewFile(root, REL);
    expect(r).toMatchObject({ kind: 'refused' });
    expect(r.kind === 'refused' && r.reason).toContain('.izzy-ds/reviews is a symlink');
  });

  it('refuses a symlinked .izzy-ds folder and a symlinked record (A01)', async () => {
    const a = await makeRepo({ 'elsewhere/reviews/button.json': '{}\n' });
    await symlink(path.join(a, 'elsewhere'), path.join(a, '.izzy-ds'));
    expect(await readReviewFile(a, REL)).toMatchObject({ kind: 'refused' });
    const b = await makeRepo({ 'docs/x.json': '{}\n', '.izzy-ds/reviews/other.json': '{}' });
    await symlink(path.join(b, 'docs/x.json'), path.join(b, REL));
    const r = await readReviewFile(b, REL);
    expect(r.kind === 'refused' && r.reason).toContain(`${REL} is a symlink`);
  });

  it('refuses a record that is not a regular file', async () => {
    const root = await makeRepo({ '.izzy-ds/reviews/other.json': '{}' });
    await mkdir(path.join(root, REL));
    expect(await readReviewFile(root, REL)).toMatchObject({ kind: 'refused' });
  });

  it('refuses another spelling of the name on every file system (A06)', async () => {
    const root = await makeRepo({ '.izzy-ds/reviews/Button.json': '{}\n' });
    const r = await readReviewFile(root, REL);
    expect(r).toMatchObject({ kind: 'refused' });
    expect(r.kind === 'refused' && r.reason).toContain('.izzy-ds/reviews/Button.json');
  });

  it("is 'too-large' past the cap, without reading it whole (A10)", async () => {
    const root = await makeRepo({ [REL]: 'x'.repeat(REVIEW_MAX_BYTES + 1) });
    expect((await readReviewFile(root, REL)).kind).toBe('too-large');
    const fits = await makeRepo({ [REL]: 'x'.repeat(REVIEW_MAX_BYTES) });
    expect((await readReviewFile(fits, REL)).kind).toBe('ok');
  });
});

describe('writeReviewFile', () => {
  it('writes the record, making the folders', async () => {
    const root = await makeRepo({});
    await writeReviewFile(root, REL, '{}\n');
    expect(await readFile(path.join(root, REL), 'utf8')).toBe('{}\n');
  });

  it('refuses to write through a symlinked reviews folder (A01)', async () => {
    const root = await makeRepo({ 'docs/reviews/keep.md': 'x\n', '.izzy-ds/config.json': '{}' });
    await symlink(path.join(root, 'docs/reviews'), path.join(root, '.izzy-ds/reviews'));
    await expect(writeReviewFile(root, REL, '{}\n')).rejects.toThrow(ReviewFileError);
    expect(await exists(root, 'docs/reviews/button.json')).toBe(false);
  });

  it('refuses a record spelled otherwise on disk (A06), and a record past the cap (A10)', async () => {
    const root = await makeRepo({ '.izzy-ds/reviews/Button.json': '{}\n' });
    await expect(writeReviewFile(root, REL, '{}\n')).rejects.toThrow(/Button\.json/);
    const big = await makeRepo({});
    await expect(writeReviewFile(big, REL, 'x'.repeat(REVIEW_MAX_BYTES + 1))).rejects.toThrow(/too large/);
    expect(await exists(big, REL)).toBe(false);
  });
});
