// The files a search for a project reads to know one (issue #307), and what a refused read of one of them means: one rule
// for the three platforms' detection.
import path from 'node:path';
import { readingGap, type RepoGap } from './glob.js';

// By name alone: a file of any other name (a Swift source, a Gradle script with a name of its own) is evidence when it can
// be read and no gap when it can't, so one locked file among thousands never keeps a search from its answer.
const PROJECT_FILES = new Set([
  'package.json',
  'settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts', 'libs.versions.toml',
  'Package.swift', 'project.pbxproj',
]);

/**
 * What a failed read of `file` keeps a search from knowing: the folder on its way that can't be entered (readingGap), else
 * the file itself where its name makes it a project file. Null for any other file, and where no permission refused it
 * (EACCES, EPERM): the file is not there (ENOENT, ENOTDIR), or what has its name is no readable file of the repository (a
 * folder, a link that leads outside it or to nothing), or its text is not valid.
 */
export async function projectFileGap(root: string, file: string, err: unknown): Promise<RepoGap | null> {
  const folder = await readingGap(root, file, err);
  if (folder !== null) return folder;
  const { code } = err as NodeJS.ErrnoException;
  if ((code !== 'EACCES' && code !== 'EPERM') || !PROJECT_FILES.has(path.posix.basename(file))) return null;
  return { path: file, kind: 'file', why: 'unreadable', code };
}
