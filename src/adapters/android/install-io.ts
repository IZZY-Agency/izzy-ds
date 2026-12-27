// What the Android install reads from the repository (Plan 6 Task 11): files through the plan's own files first, then the
// disk, and a refusal for every path that is, or is reached through, a link. Never writes.
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { gapRemedy } from '../../check/gaps.js';
import { withHint } from '../../check/hints.js';
import { gapProblem, listingGap, type RepoGap } from '../../core/glob.js';
import { readTextCapped } from '../../core/safe-fs.js';
import { worded, yours, type OptionRefusal, type RefusedOption, type Wording } from '../../core/option-refusal.js';

/**
 * Every refusal of the install: the file it is about, and a message that says what to change. One that an option of
 * platforms.android.options settles names it (`option`) and is worded for a first setup too (issue #143).
 */
export class AndroidInstallError extends Error implements OptionRefusal {
  readonly file: string;
  readonly firstSetup: string;
  readonly option?: RefusedOption;
  constructor(file: string, message: string | Wording, option?: RefusedOption) {
    const text = worded(message);
    super(text.onDisk);
    this.name = 'AndroidInstallError';
    this.file = file;
    this.firstSetup = text.firstSetup;
    if (option !== undefined) this.option = option;
  }
}

/** The refusal of an install that needs what a folder holds and can't look in it (issue #253). */
export const unlisted = (gap: RepoGap, so: string): AndroidInstallError =>
  new AndroidInstallError(gap.path, withHint(`${gapProblem(gap)}, so ${so}`, `${gapRemedy(gap)}, then plan again`));

const MAX_BYTES = 4 * 1024 * 1024;

/**
 * Refuses `rel` when it, or any folder on its way from the repository root, is a link: the install edits and creates
 * files only inside the repository, and a link can lead out of it (or to another project). A part that doesn't exist
 * yet ends the walk: nothing there is a link. `gradleRoot` is true where `rel` is the gradleRoot option's own folder: only
 * there does another value of that option settle the refusal (review codex-1 #8); a link anywhere else is to be replaced.
 */
export async function refuseLinks(root: string, rel: string, gradleRoot = false): Promise<void> {
  let at = '';
  for (const part of rel.split('/')) {
    at = at === '' ? part : `${at}/${part}`;
    let isLink: boolean;
    try {
      isLink = (await lstat(path.join(root, at))).isSymbolicLink();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT' || (err as NodeJS.ErrnoException).code === 'ENOTDIR') return;
      throw err;
    }
    if (isLink) {
      throw new AndroidInstallError(
        at,
        `${at} is a link${at === rel ? '' : `, and ${rel} is reached through it`}: izzy-ds installs into files and folders of the repository itself, never through a link. ` +
          `Replace ${at} by the real file or folder${gradleRoot ? ' (or point the install at the real Gradle root with platforms.android.options.gradleRoot)' : ''} and run it again.`,
        gradleRoot ? yours('gradleRoot', 'folder', 'the real folder of the Gradle build, inside the repository and not reached through a link') : undefined,
      );
    }
  }
}

export class ProjectFiles {
  readonly root: string;
  private readonly planned: ReadonlyMap<string, string>;
  constructor(root: string, planned: ReadonlyMap<string, string>) {
    this.root = root;
    this.planned = planned;
  }

  /** The text of a file: a planned one first, then the disk; null when there is none. A link is refused. */
  async text(rel: string): Promise<string | null> {
    const planned = this.planned.get(rel);
    if (planned !== undefined) return planned;
    await refuseLinks(this.root, rel);
    try {
      const { text, tooLarge } = await readTextCapped(this.root, rel, MAX_BYTES);
      if (tooLarge) throw new AndroidInstallError(rel, `${rel} is larger than ${MAX_BYTES} bytes: izzy-ds will not edit or read it. Apply the install's change by hand.`);
      return text;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return null;
      throw err;
    }
  }

  /** The files, real folders and links of a folder, sorted, no link followed; [] when it doesn't exist, and any other error is thrown. */
  async entries(rel: string): Promise<{ name: string; kind: 'file' | 'dir' | 'link' }[]> {
    let entries;
    try {
      entries = await readdir(path.join(this.root, rel === '.' ? '' : rel), { withFileTypes: true });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw err;
    }
    return entries
      .flatMap((e) => {
        const kind = e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : null;
        return kind === null ? [] : [{ name: e.name, kind } as const];
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /**
   * The files and real folders of a folder, sorted: links are left out. A folder that can't be listed answers none and is
   * put in `gaps`: the caller says it, or refuses where it found nothing (issue #253). Any other error is thrown.
   */
  async list(rel: string, gaps: RepoGap[]): Promise<{ name: string; dir: boolean }[]> {
    try {
      return (await this.entries(rel)).filter((e) => e.kind !== 'link').map((e) => ({ name: e.name, dir: e.kind === 'dir' }));
    } catch (err) {
      const gap = await listingGap(this.root, rel, err);
      if (gap === null) throw err;
      gaps.push(gap);
      return [];
    }
  }

  /** Files that earlier steps of the plan write, under `rel`, as repo-relative paths. */
  plannedUnder(rel: string): string[] {
    const prefix = rel === '.' ? '' : `${rel}/`;
    return [...this.planned.keys()].filter((p) => p.startsWith(prefix));
  }
}

/** Why a file could not be read, with no path of this machine in it. */
export function whyUnread(files: ProjectFiles, err: unknown): string {
  if (err instanceof AndroidInstallError) return err.message.split(': ')[0]!;
  const { code } = err as NodeJS.ErrnoException;
  return typeof code === 'string' ? code : (err instanceof Error ? err.message : String(err)).replaceAll(`${files.root}/`, '');
}
