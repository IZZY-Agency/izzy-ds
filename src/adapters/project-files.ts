// The files a search for a project reads to know one (issue #307), and what a failed read means for it: one rule for the
// three platforms' detection.
import path from 'node:path';
import { withHint } from '../check/hints.js';
import { entryFacts, readingGap, type RepoGap } from '../core/glob.js';

// By name: a file of any other name (a Swift source, a Gradle script that nothing names) is evidence when it can be read and
// no gap when it can't, so one locked file among thousands never keeps a search from its answer.
const PROJECT_FILES = new Set([
  'package.json',
  'settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts', 'libs.versions.toml',
  'Package.swift', 'project.pbxproj',
]);

/** No file handle was left to read a file with: nothing is known of it, for a moment. Its message names the file and the way on. */
export class FileShortageError extends Error {}

/**
 * What a failed read of any file means for a search: the folder on its way that can't be entered (readingGap), or null.
 * Where the machine has no file handle left (EMFILE, ENFILE) nothing is known of the file, for a moment: that is thrown, or
 * the search would answer that no project is there.
 */
export async function detectionReadGap(root: string, file: string, err: unknown): Promise<RepoGap | null> {
  const { code } = err as NodeJS.ErrnoException;
  if (code === 'EMFILE' || code === 'ENFILE') {
    throw new FileShortageError(withHint(`${file} can't be read (${code}): too many files are open on this machine`, 'try again'), { cause: err });
  }
  return readingGap(root, file, err);
}

export interface ProjectFileRule {
  generated?: Iterable<string>; // names of folders that hold what a tool made or a dependency brought: nobody needs a file in one
  named?: boolean | undefined; // the project itself names this file (a Gradle `buildFileName`), so it is a project file whatever its name
}

/**
 * detectionReadGap, and where every folder can be entered the file itself, when it is a project file outside the `generated`
 * folders. Null for any other file, and where no permission refused it (EACCES, EPERM): the file is not there (ENOENT,
 * ENOTDIR), or what has its name is no readable file of the repository (a folder, a link that leads outside it or to
 * nothing), or its text is not valid.
 */
export async function projectFileGap(root: string, file: string, err: unknown, { generated = [], named = false }: ProjectFileRule = {}): Promise<RepoGap | null> {
  const folder = await detectionReadGap(root, file, err);
  if (folder !== null) return folder;
  const { code } = err as NodeJS.ErrnoException;
  if ((code !== 'EACCES' && code !== 'EPERM') || !(named || PROJECT_FILES.has(path.posix.basename(file)))) return null;
  const folders = file.split('/').slice(0, -1);
  if ([...generated].some((name) => folders.includes(name))) return null;
  return { path: file, kind: 'file', why: 'unreadable', code, ...(await entryFacts(path.join(root, ...file.split('/')), 'file')) };
}
