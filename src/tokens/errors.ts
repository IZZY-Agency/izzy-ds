import type { Permutation } from '../core/seams.js';

/**
 * A token source that can't be used: the resolver document or a token file it names. The message reads
 * `<file>: [<path>: ][<brand>/<appearance>: ]<reason>`.
 */
export class TokenSourceError extends Error {
  readonly file: string; // repo-relative POSIX
  readonly path?: string; // token name or JSON location, e.g. 'modifiers.brand.contexts.fixture-a[0]'
  readonly permutation?: Permutation;
  constructor(file: string, reason: string, at?: { path?: string; permutation?: Permutation }) {
    const where = [
      ...(at?.path !== undefined ? [at.path] : []),
      ...(at?.permutation ? [`${at.permutation.brand}/${at.permutation.appearance}`] : []),
    ];
    super([file, ...where, reason].join(': '));
    this.name = 'TokenSourceError';
    this.file = file;
    if (at?.path !== undefined) this.path = at.path;
    if (at?.permutation) this.permutation = at.permutation;
  }
}

/** An invalid kit-defined token-side file: tokens/tests/*.json, tokens/contrast.json or tokens/aliases.json. */
export class KitFileError extends Error {
  readonly file: string; // repo-relative POSIX
  readonly field: string;
  constructor(file: string, field: string, reason: string) {
    super(`${file}: ${field}: ${reason}`);
    this.name = 'KitFileError';
    this.file = file;
    this.field = field;
  }
}
