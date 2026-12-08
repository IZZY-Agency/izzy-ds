import { readdir } from 'node:fs/promises';
import { posix } from 'node:path';
import { reviewPath } from '../check/attest.js';
import { UnsafePathError, readTextSafe, resolveInside } from '../core/safe-fs.js';
import type { Spec } from '../core/seams.js';
import { SpecError, parseSpec } from './parse.js';

export interface SpecProblem {
  file: string;
  field: string;
  line?: number;
  message: string;
}
export interface SpecLoadResult {
  specs: Spec[];
  problems: SpecProblem[];
}

export const SUBDIRS = [
  { dir: 'components', kind: 'component' },
  { dir: 'patterns', kind: 'pattern' },
] as const;

const OUTSIDE = 'resolves outside the repo';
const PER_FILE_CODES = new Set(['ENOENT', 'EISDIR', 'EACCES', 'EPERM']);
export const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Plan 0's UnsafePathError has no code, so its message tells the outside case apart from a dangling symlink or a loop.
function unsafeMessage(err: UnsafePathError): string {
  return err.message.endsWith('resolves outside the root') ? OUTSIDE : err.message;
}

export async function listMarkdown(root: string, dir: string): Promise<{ names: string[]; problem?: SpecProblem }> {
  try {
    const abs = await resolveInside(root, dir);
    const entries = await readdir(abs, { withFileTypes: true });
    // Symlinks stay in the list: reading one is contained (and refused if it leaves the repo) by readTextSafe.
    const names = entries.filter((e) => !e.isDirectory() && e.name.endsWith('.md')).map((e) => e.name);
    return { names: names.sort(compare) };
  } catch (err) {
    if (err instanceof UnsafePathError) return { names: [], problem: { file: dir, field: '(file)', message: unsafeMessage(err) } };
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { names: [] };
    throw err;
  }
}

/**
 * A listed spec file's text, read as loadSpecs reads it (contained: a link that leaves the repo is refused), or the
 * problem loadSpecs records for it. Shared with migrate (Plan 3 Task 15).
 */
export async function readSpecText(root: string, file: string): Promise<{ text: string } | { problem: SpecProblem }> {
  try {
    return { text: await readTextSafe(root, file) };
  } catch (err) {
    if (err instanceof UnsafePathError) return { problem: { file, field: '(file)', message: unsafeMessage(err) } };
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (typeof code === 'string' && PER_FILE_CODES.has(code)) return { problem: { file, field: '(file)', message: `unreadable (${code})` } };
    throw err;
  }
}

export async function loadSpecs(root: string, specsDir = 'specs'): Promise<SpecLoadResult> {
  const problems: SpecProblem[] = [];
  const loaded: Spec[] = [];

  for (const { dir, kind } of SUBDIRS) {
    const sub = posix.join(specsDir, dir);
    const listing = await listMarkdown(root, sub);
    if (listing.problem) problems.push(listing.problem);
    for (const entry of listing.names) {
      const file = posix.join(sub, entry);
      const read = await readSpecText(root, file);
      if ('problem' in read) {
        problems.push(read.problem);
        continue;
      }
      const { text } = read;
      try {
        const spec = parseSpec(text, file);
        if (spec.kind !== kind) {
          problems.push({
            file,
            field: 'spec',
            message: `a ${spec.kind} spec belongs under ${posix.join(specsDir, spec.kind === 'component' ? 'components' : 'patterns')}/, not ${dir}/`,
          });
          continue;
        }
        loaded.push(spec);
      } catch (err) {
        if (!(err instanceof SpecError)) throw err;
        problems.push({
          file: err.file,
          field: err.field,
          ...(err.line !== undefined ? { line: err.line } : {}),
          message: err.message,
        });
      }
    }
  }

  const byName = new Map<string, Spec[]>();
  for (const spec of loaded) byName.set(spec.name, [...(byName.get(spec.name) ?? []), spec]);
  const specs: Spec[] = [];
  for (const [name, group] of byName) {
    if (group.length === 1) {
      specs.push(group[0] as Spec);
      continue;
    }
    const files = group.map((s) => s.file).sort(compare);
    problems.push({
      file: files[0] as string,
      field: 'name',
      message: `the name ${name} is used by ${files.length} specs: ${files.join(', ')}`,
    });
  }
  // Two names can share a review record (`URL` as a component and `Url` as a pattern are both url.json): attesting one
  // would replace the other's. Like a repeated name, every spec of such a group is left out (review round 1, A05).
  const byRecord = new Map<string, Spec[]>();
  for (const spec of specs) byRecord.set(reviewPath(spec), [...(byRecord.get(reviewPath(spec)) ?? []), spec]);
  const unshared: Spec[] = [];
  for (const [record, group] of byRecord) {
    if (group.length === 1) {
      unshared.push(group[0] as Spec);
      continue;
    }
    const files = group.map((s) => s.file).sort(compare);
    const names = group.map((s) => s.name).sort(compare);
    problems.push({
      file: files[0] as string,
      field: 'name',
      message: `the names ${names.join(', ')} share the review record ${record}; rename one of ${files.join(', ')}`,
    });
  }
  specs.splice(0, specs.length, ...unshared);
  specs.sort((a, b) => compare(a.name, b.name));
  problems.sort((a, b) => compare(a.file, b.file) || compare(a.field, b.field) || (a.line ?? 0) - (b.line ?? 0));
  return { specs, problems };
}
