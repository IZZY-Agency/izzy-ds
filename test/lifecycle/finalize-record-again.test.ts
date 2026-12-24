// A kit file whose bytes are what the plan would write, while the manifest holds the digest of an earlier rendering: a team
// changed it by hand into what the kit writes now (review 1 of #201). It is the kit's file: the plan keeps the step, apply
// records the new digest and writes nothing, and the plan says so. The web workflow stands for every kit file here, since all
// of them take this path. Repos, records and dates are test inputs; the workflow is what the installer renders.
import { readFileSync, statSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renderWebWorkflow } from '../../src/adapters/web/install.js';
import { loadCompat } from '../../src/core/compat.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { ApplyError, applyPlan } from '../../src/lifecycle/plan/apply.js';
import { renderPlanDiff } from '../../src/lifecycle/plan/diff.js';
import { MANIFEST_PATH, loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import type { ApplyStep } from '../../src/lifecycle/plan/types.js';
import { writeRepoFile } from '../support/repo.js';
import { applyOpts, draft, dropFixture, fakeRunner, makeFixture, planned, type Fixture } from './helpers/apply-fixture.js';

const WORKFLOW = '.github/workflows/izzy-ds-web.yml';
const NOTE = `nothing is written to ${WORKFLOW}: it already holds what izzy-ds would write, and apply records it as izzy-ds's own file again`;
const LONG_AGO = new Date('2026-01-02T03:04:05Z');

let f: Fixture;
let now = ''; // what the kit writes now
let before = ''; // an earlier rendering, which the manifest records
beforeEach(async () => {
  f = await makeFixture();
  const image = (await loadCompat()).tools['playwright-image']!;
  now = renderWebWorkflow('npm', '.', image);
  before = renderWebWorkflow('pnpm', '.', image);
  expect(now).not.toBe(before);
});
afterEach(async () => {
  await dropFixture(f);
});

const step = (): ApplyStep => ({ kind: 'create', path: WORKFLOW, contents: now, owner: 'kit' });
const plan = (...steps: ApplyStep[]) => planned(f, draft('update', steps, { packageManager: 'npm' }));
const record = async (contents: string) => saveManifest(f.root, { ...(await loadManifest(f.root)), files: { [WORKFLOW]: { digest: sha256(contents), source: null } } });
const onDisk = async (contents: string) => {
  await writeRepoFile(f.root, WORKFLOW, contents);
  utimesSync(path.join(f.root, WORKFLOW), LONG_AGO, LONG_AGO);
};
/** The file as it stands: its bytes, its time and which file it is (a write through a rename gives another). */
const file = () => {
  const s = statSync(path.join(f.root, WORKFLOW));
  return { text: readFileSync(path.join(f.root, WORKFLOW), 'utf8'), mtime: s.mtimeMs, ino: s.ino };
};

describe('a kit file that already holds the new output, recorded at an older one', () => {
  beforeEach(async () => {
    await onDisk(now);
    await record(before);
  });

  it('is planned as its one step, and both texts say that nothing is written', async () => {
    const p = await plan(step());
    expect(p.conflicts).toEqual([]);
    expect(p.steps).toEqual([step()]);
    expect(p.notes).toEqual([NOTE]);
    const diff = await renderPlanDiff(f.root, p);
    expect(diff).toContain(`- ${NOTE}\n`);
    expect(diff).toContain(`# nothing is written: the file already holds this, and apply records it as izzy-ds's own again\n`);
    expect(diff).not.toMatch(/^@@/m);
  });

  it('apply records the new digest and leaves the file as it is; the next plan has nothing to do', async () => {
    const was = file();
    const p = await plan(step());
    expect((await applyPlan(f.root, applyOpts(f, p))).status).toBe('applied');
    expect((await loadManifest(f.root)).files[WORKFLOW]?.digest).toBe(sha256(now));
    expect(file()).toEqual(was);
    const again = await plan(step());
    expect({ steps: again.steps, conflicts: again.conflicts, notes: again.notes }).toEqual({ steps: [], conflicts: [], notes: [] });
  });

  it('an apply that a later step ends leaves the manifest at the old digest, and the file as it is', async () => {
    const was = file();
    const manifest = readFileSync(path.join(f.root, MANIFEST_PATH), 'utf8');
    const p = await plan(step(), { kind: 'run', command: ['npm', 'install'], description: 'install' });
    expect(p.steps[0]).toEqual(step());
    const err = await applyPlan(f.root, applyOpts(f, p, { runner: fakeRunner(async () => 1).runner })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApplyError);
    expect((err as ApplyError).restored).toEqual([]);
    expect(readFileSync(path.join(f.root, MANIFEST_PATH), 'utf8')).toBe(manifest);
    expect((await loadManifest(f.root)).files[WORKFLOW]?.digest).toBe(sha256(before));
    expect(file()).toEqual(was);
  });

  it('is recorded once when a plan names it twice', async () => {
    const p = await plan(step(), step());
    expect(p.steps).toEqual([step()]);
    expect(p.notes).toEqual([NOTE]);
  });
});

describe('its neighbours stay as they were', () => {
  it('a file with no record that holds the output is dropped', async () => {
    await onDisk(now);
    const p = await plan(step());
    expect({ steps: p.steps, conflicts: p.conflicts, notes: p.notes }).toEqual({ steps: [], conflicts: [], notes: [] });
  });

  it('a file recorded at the output is dropped', async () => {
    await onDisk(now);
    await record(now);
    const p = await plan(step());
    expect({ steps: p.steps, conflicts: p.conflicts, notes: p.notes }).toEqual({ steps: [], conflicts: [], notes: [] });
  });

  it('a file that is neither the record nor the output is modified locally', async () => {
    await onDisk(`${before}# a line of the team's\n`);
    await record(before);
    const p = await plan(step());
    expect(p.steps).toEqual([]);
    expect(p.conflicts).toEqual([{ path: WORKFLOW, reason: 'modified locally' }]);
    expect(p.notes).toEqual([]);
  });
});
