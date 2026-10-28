import { readdir } from 'node:fs/promises';
import { posix } from 'node:path';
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

const SUBDIRS = [
  { dir: 'components', kind: 'component' },
  { dir: 'patterns', kind: 'pattern' },
] as const;

const OUTSIDE = 'resolves outside the repo';
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

async function listMarkdown(root: string, dir: string): Promise<{ names: string[]; problem?: SpecProblem }> {
  try {
    const abs = await resolveInside(root, dir);
    const entries = await readdir(abs, { withFileTypes: true });
    // Symlinks stay in the list: reading one is contained (and refused if it leaves the repo) by readTextSafe.
    const names = entries.filter((e) => !e.isDirectory() && e.name.endsWith('.md')).map((e) => e.name);
    return { names: names.sort(compare) };
  } catch (err) {
    if (err instanceof UnsafePathError) return { names: [], problem: { file: dir, field: '(file)', message: OUTSIDE } };
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { names: [] };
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
      let text: string;
      try {
        text = await readTextSafe(root, file);
      } catch (err) {
        if (err instanceof UnsafePathError) {
          problems.push({ file, field: '(file)', message: OUTSIDE });
          continue;
        }
        problems.push({ file, field: '(file)', message: err instanceof Error ? err.message : String(err) });
        continue;
      }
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
  specs.sort((a, b) => compare(a.name, b.name));
  return { specs, problems };
}
