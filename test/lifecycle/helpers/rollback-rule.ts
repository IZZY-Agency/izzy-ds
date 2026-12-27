// Test helper (issue #224): the rule of a rollback, asserted after every rollback of a plan whose path runs, or ran, through
// a linked folder. A path is put back in its recorded place or kept and listed, nothing else in the repository changes, the
// rollback is over in one run, and what the apply left behind (its temporary files, the folders it made) is gone or listed
// (issue #232).
import { existsSync, lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { loadJournal } from '../../../src/lifecycle/plan/journal.js';
import { backupPath, stagingDir, tempNameFor } from '../../../src/lifecycle/plan/paths.js';
import type { Plan } from '../../../src/lifecycle/plan/types.js';
import { applyLockPath, pendingRecordPath } from '../../../src/lifecycle/user-dir.js';
import type { Fixture } from './apply-fixture.js';

export interface PlannedPath {
  path: string;
  /** Where it led when the apply began: a repo path with no link on it. */
  place: string;
  /** What it held then (null: no file). */
  begin: string | null;
  /** The test took its staged copy away: the list says so instead. */
  copyGone?: true;
  /** A copy of the steps that names no place: the list can't name it either. */
  placeUnknown?: true;
}
export interface RolledBack {
  /** What the rollback resolved to, or what it threw. */
  said: unknown;
  /** The paths it kept and listed. */
  kept: string[];
}

/** What a kept path's line ends with when a link is, or was, on its path: `place`, where its file was, and its copy. */
export const toUndo = (place: string, copy: string | null = null): string =>
  `. To undo it in the folder the apply worked in, ${copy === null ? `delete ${place}, if the apply created it` : `copy ${copy} over ${place}`}`;

/** The text of the regular file at `rel`, reached through no link; null when there is none, undefined when a link is on the way. */
function plainRead(root: string, rel: string): string | null | undefined {
  let abs = root;
  for (const segment of rel.split('/')) {
    abs = path.join(abs, segment);
    const st = lstatSync(abs, { throwIfNoEntry: false });
    if (st === undefined) return null;
    if (st.isSymbolicLink()) return undefined;
  }
  return lstatSync(abs).isFile() ? readFileSync(abs, 'utf8') : undefined;
}

/** Every folder and file of the repository but izzy-ds's own state, no link followed; a link is named, not where it leads. */
function everything(root: string, dir = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = dir === '' ? e.name : `${dir}/${e.name}`;
    if (rel === '.izzy-ds' || rel === '.git') continue;
    if (e.isDirectory()) {
      out.set(rel, '<folder>');
      for (const [k, v] of everything(root, rel)) out.set(k, v);
    } else out.set(rel, e.isSymbolicLink() ? '<link>' : `file: ${readFileSync(path.join(root, rel), 'utf8')}`);
  }
  return out;
}

/** What is at `rel`, reached through no link: its lstat, or null. */
function plainAt(root: string, rel: string) {
  let abs = root;
  for (const segment of rel.split('/').slice(0, -1)) {
    abs = path.join(abs, segment);
    if (lstatSync(abs, { throwIfNoEntry: false })?.isDirectory() !== true) return null;
  }
  return lstatSync(path.join(root, rel), { throwIfNoEntry: false }) ?? null;
}

/** Runs `rollback` and asserts the four checks. `made`: the folders the apply made, which the rollback may remove. */
export async function rollsBackByTheRule(f: Fixture, plan: Plan, paths: readonly PlannedPath[], rollback: () => Promise<unknown>, made: readonly string[] = []): Promise<RolledBack> {
  // the apply's own temporary files, at the recorded places only: one of these names anywhere else counts as any other file,
  // and so does a link or a folder at one of them, which is the team's (a link with its target)
  const temps = paths.map((p) => path.posix.join(path.posix.dirname(p.place), tempNameFor(plan.digest, 'file', p.path)));
  const places = new Set([...paths.map((p) => p.place), ...made]);
  const others = () =>
    Object.fromEntries(
      [...everything(f.root)].flatMap(([rel, held]): [string, string][] => {
        if (places.has(rel) || (temps.includes(rel) && held.startsWith('file: '))) return [];
        return [[rel, temps.includes(rel) && held === '<link>' ? `<link> ${readlinkSync(path.join(f.root, rel))}` : held]];
      }),
    );
  const before = others();
  const said = await rollback().then((r) => r, (e: unknown) => e);
  const message = said instanceof Error ? said.message : '';

  // (i) nothing outside the recorded places changed, a temporary file of the apply at one of them aside
  expect(others()).toEqual(before);

  // (ii) each path is as it was in its recorded place, or listed with its copy
  const kept: string[] = [];
  let copies = 0;
  for (const p of paths) {
    const listed = message.includes(`${p.path}: `);
    if (listed) kept.push(p.path);
    // issue #251: a line about a copy that may have gone with an earlier folder says nothing of the path as it is now
    const now = listed && !message.includes(`${p.path}: a copy the apply wrote may have gone with the folder that was at `);
    if (!now) expect({ path: p.path, holds: plainRead(f.root, p.place) }).toEqual({ path: p.path, holds: p.begin });
    if (!now) continue;
    if (!p.placeUnknown) expect(message).toContain(p.place);
    if (p.begin === null) {
      if (!p.placeUnknown) expect(message).toContain(toUndo(p.place));
      continue;
    }
    if (p.copyGone) continue;
    copies++;
    const copy = backupPath(plan.digest, p.path);
    expect(message).toContain(p.placeUnknown ? copy : toUndo(p.place, copy));
    expect({ copy, holds: plainRead(f.root, copy) }).toEqual({ copy, holds: p.begin });
  }

  // (iii) it is over: nothing pending, no lock, and the copies stay exactly when a listed path has one
  expect((await loadJournal(f.root)).pending).toBeNull();
  const record = pendingRecordPath(f.env);
  if (existsSync(record)) expect(readFileSync(record, 'utf8')).not.toContain(plan.digest);
  expect(existsSync(applyLockPath(realpathSync.native(f.root), f.env))).toBe(false);
  expect(existsSync(path.join(f.root, ...stagingDir(plan.digest).split('/')))).toBe(copies > 0);

  // (iv) each leftover of the apply is gone from its recorded place, or listed, or is a folder that holds the team's files
  const planned = new Map(paths.map((p) => [p.place, plan.steps.flatMap((s) => (s.kind === 'create' && s.path === p.path ? [`file: ${s.contents}`] : []))]));
  const teams = (dir: string) => [...everything(f.root, dir)].some(([rel, held]) => held !== '<folder>' && !(temps.includes(rel) && held.startsWith('file: ')) && planned.get(rel)?.includes(held) !== true);
  const spelled = (dir: string) => paths.filter((p) => p.place.startsWith(`${dir}/`)).map((p) => p.path.split('/').slice(0, dir.split('/').length - p.place.split('/').length).join('/'));
  for (const rel of temps) expect({ leftover: rel, unsaid: plainAt(f.root, rel)?.isFile() === true && !message.includes(`${rel}: `) }).toEqual({ leftover: rel, unsaid: false });
  for (const rel of made) {
    const unsaid = plainAt(f.root, rel)?.isDirectory() === true && !spelled(rel).some((s) => message.includes(`${s}: `)) && !teams(rel);
    expect({ leftover: rel, unsaid }).toEqual({ leftover: rel, unsaid: false });
  }
  return { said, kept };
}
