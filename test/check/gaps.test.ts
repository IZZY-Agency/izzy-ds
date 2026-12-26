// The words and units of a walk's gaps (issue #121). Paths below are test inputs.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { gapMessage, gapsInScope, gapUnits } from '../../src/check/gaps.js';
import type { RepoGap } from '../../src/core/glob.js';
import { makeRepo, removeRepo } from '../support/repo.js';
import { formsAreOne } from '../support/unicode.js';

const folder = (path: string, code = 'EACCES'): RepoGap => ({ path, kind: 'folder', why: 'unreadable', code });
const odd = (path: string, kind: 'file' | 'folder' = 'file'): RepoGap => ({ path, kind, why: 'name' });

describe('gapMessage', () => {
  it('names the folder, the code and what to do, never what the folder may hold', () => {
    expect(gapMessage(folder('src/locked'), 'platforms.web.source', 'linux')).toBe(
      "src/locked can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx src/locked from the repository root) or narrow platforms.web.source, then check again",
    );
    expect(gapMessage(folder("my app/it's"), undefined, 'linux')).toBe(
      "my app/it's can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx 'my app/it'\\''s' from the repository root), then check again",
    );
    expect(gapMessage(folder('.'), undefined, 'linux')).toBe(
      "the project's root folder can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx . from the repository root), then check again",
    );
  });

  it('says of a folder that can be listed and not entered what is wrong with it', () => {
    expect(gapMessage({ ...folder('src/locked'), listed: true }, undefined, 'linux')).toBe(
      "src/locked can't be entered (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx src/locked from the repository root), then check again",
    );
  });

  // review 1 of #255, finding 15
  it('writes a folder whose name begins with a dash as an operand, never as an option', () => {
    expect(gapMessage(folder('-private'), undefined, 'linux')).toContain('(run chmod u+rx ./-private from the repository root)');
    expect(gapMessage(folder('-my app'), undefined, 'linux')).toContain("(run chmod u+rx './-my app' from the repository root)");
  });

  it('gives no chmod where no mode refused: on Windows, and for EPERM', () => {
    for (const m of [gapMessage(folder('src/a'), undefined, 'win32'), gapMessage(folder('src/a', 'EPERM'), undefined, 'linux')]) {
      expect(m).toMatch(/^src\/a can't be listed \(E(?:ACCES|PERM)\), so what it holds was not checked; make the folder readable, then check again$/);
    }
  });

  it('asks for a new name for a name no path can hold', () => {
    expect(gapMessage(odd('src/bad\u0001name.css'), 'platforms.web.source')).toBe(
      '"src/bad\\u0001name.css" has a control character in its name, so izzy-ds can\'t check it; rename it, then check again',
    );
    expect(gapMessage(odd('src/a\\b', 'folder'))).toBe('"src/a\\\\b" has a backslash in its name, so izzy-ds can\'t check what it holds; rename it, then check again');
  });
});

it('gapUnits: one error unit per gap, an odd name quoted in the id', () => {
  const units = gapUnits([folder('src/locked'), odd('src/b\u0001.css')], { prefix: 'web:source', scope: 'web', stage: 'source' });
  expect(units.map((u) => [u.unit, u.outcome, u.scope, u.stage, u.findings])).toEqual([
    ['web:source:unread:src/locked', 'error', 'web', 'source', []],
    ['web:source:unread:"src/b\\u0001.css"', 'error', 'web', 'source', []],
  ]);
});

// review 2 of #255, finding 6: a folder whose own name holds the quotes is not the name gap spelled between them
it('gapUnits: two paths never share an id', () => {
  const units = gapUnits([odd('c:dir', 'folder'), folder('"c:dir"')], { prefix: 'web:spec:coverage', scope: 'web', stage: 'spec' });
  expect(units.map((u) => u.unit)).toEqual(['web:spec:coverage:unread:"c:dir"', 'web:spec:coverage:unread:"\\"c:dir\\""']);
});

it('gapsInScope: every gap for the whole scope; for files, only a gap one of them lies in', () => {
  const gaps = [folder('src/locked'), folder('src/lock'), odd('src/b\u0001.css')];
  const files = (...f: string[]) => ({ all: false as const, files: f, components: [] });
  const all = () => true;
  expect(gapsInScope('.', gaps, { all: true }, all)).toEqual(gaps);
  expect(gapsInScope('.', gaps, files('src/a.css', 'src/locked/deep/b.css'), all)).toEqual([gaps[0]]);
  expect(gapsInScope('.', gaps, files('src/a.css'), all)).toEqual([]);
  expect(gapsInScope('.', [folder('.')], files('src/a.css'), all)).toEqual([folder('.')]);
  expect(gapsInScope('.', [folder('.')], files(), all)).toEqual([]);
  expect(gapsInScope('.', [folder('.')], files('notes.md'), (f) => f.endsWith('.css'))).toEqual([]);
  // a file the walk would not take is none of its scope
  expect(gapsInScope('.', gaps, files('src/locked/notes.md'), (f) => f.endsWith('.css'))).toEqual([]);
  expect(gapsInScope('.', gaps, { all: true }, () => false)).toEqual(gaps);
  // a changed path the scope can't hold is judged as any other (review 2 of #255, finding 1)
  expect(gapsInScope('.', gaps, files(), all, ['src/b\u0001.css', 'src/locked/c\u0001.css'])).toEqual([gaps[0], gaps[2]]);
  expect(gapsInScope('.', gaps, files(), (f) => !f.includes('b\u0001'), ['src/b\u0001.css'])).toEqual([]);
});

// issue #121: macOS may list a name in another Unicode form than git gives it, and both are one entry there. Real entries,
// as gapsInScope asks the file system whether two spellings are one
const scope = (...files: string[]) => ({ all: false as const, files, components: [] });
const [composed, split] = ['src/\u00c9cran', 'src/E\u0301cran'];
it('gapsInScope: a path in the other Unicode form is the same path where the file system finds the entry by it', async () => {
  const counted = formsAreOne() ? 1 : 0;
  for (const [onDisk, named] of [[composed, split], [split, composed]] as const) {
    const root = await makeRepo({ [`${onDisk}/A.swift`]: '// test input\n' });
    const met = (file: string, takes: (f: string) => boolean = () => true) => gapsInScope(root, [folder(onDisk)], scope(file), takes);
    expect(met(`${onDisk}/A.swift`)).toEqual([folder(onDisk)]);
    expect(met(`${named}/A.swift`)).toHaveLength(counted);
    expect(met(`${named}s/A.swift`)).toEqual([]);
    // the globs may hold the folder in either form
    for (const g of [onDisk, named]) expect(met(`${named}/A.swift`, (f) => f.startsWith(`${g}/`))).toHaveLength(counted);
    expect(met(`${named}/A.md`, (f) => f.endsWith('.swift'))).toEqual([]);
    await removeRepo(root);
    // the folder is gone since the walk: which entry the name was can't be told, so the gap counts
    expect(met(`${named}/A.swift`)).toHaveLength(1);
  }
});

it.skipIf(process.platform === 'win32')('gapsInScope: a name no path can hold, too', async () => {
  const root = await makeRepo({ 'src/a.css': '' });
  writeFileSync(path.join(root, `${split}\u0001.css`), '');
  expect(gapsInScope(root, [odd(`${split}\u0001.css`)], scope(), () => true, [`${composed}\u0001.css`])).toHaveLength(formsAreOne() ? 1 : 0);
  await removeRepo(root);
});

// review 1 of #273, finding 2: ext4 holds both as two folders, and a gap in one says nothing of the other
it.skipIf(formsAreOne())('gapsInScope: two folders whose names differ only by Unicode form are two', async () => {
  const root = await makeRepo({ [`${composed}/A.swift`]: '// test input\n', [`${split}/A.swift`]: '// test input\n' });
  for (const [onDisk, other] of [[composed, split], [split, composed]] as const) {
    expect(gapsInScope(root, [folder(onDisk)], scope(`${other}/A.swift`), () => true)).toEqual([]);
    expect(gapsInScope(root, [folder(onDisk)], scope(`${onDisk}/A.swift`), () => true)).toEqual([folder(onDisk)]);
  }
  await removeRepo(root);
});
