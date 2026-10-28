// BuildError lives apart from run-build.ts so the tokens generator can throw it without importing run-build.ts, which
// imports the generators registry that lists the tokens generator (an import cycle). run-build.ts re-exports it.

/** `izzy-ds build` refused: a generator's output can't be built or written. Thrown before anything is written. */
export class BuildError extends Error {
  readonly generator?: string;
  readonly path?: string; // repo-relative POSIX, as the generator returned it
  constructor(message: string, at?: { generator?: string; path?: string; cause?: unknown }) {
    super(message, at?.cause === undefined ? undefined : { cause: at.cause });
    this.name = 'BuildError';
    if (at?.generator !== undefined) this.generator = at.generator;
    if (at?.path !== undefined) this.path = at.path;
  }
}
