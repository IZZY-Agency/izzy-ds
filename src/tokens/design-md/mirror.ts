// The DESIGN.md mirror (W1 Next.js run, M3). impeccable looks for a file's DESIGN.md from its folder up to the nearest
// package.json (impeccable-design.ts), so from a web app in a packageDir below the root it never reaches the root
// DESIGN.md, and a hand copy placed there goes stale silently. In a home that checks a web app below its root,
// `izzy-ds build` writes the same bytes to `<packageDir>/DESIGN.md` as a generated file, so freshness covers it, and
// the sidecar beside it: impeccable reads `.impeccable/design.json` next to the DESIGN.md it finds (`impeccable detect
// --help`: --no-design-system "Do not load local DESIGN.md / .impeccable/design.json context").
//
// Ownership (PR #14 Codex, P1, and its re-review). Those paths may hold a team's own files, and anything committed is a
// pull request's to edit, a record of what the build wrote included: a forged one made the build delete an unrelated
// file as an orphan, or overwrite a team file. So ownership comes only from facts a pull request can't forge. A mirror
// is written only at a destination the current config generates, and only over an absent file, the bytes it is about
// to write, the home's file as it is on disk before the build writes it (so two builds in a row work without a commit
// between them), or the home's file as committed at HEAD (`git show`, read-only; outside git, or before the first
// commit, that condition doesn't apply; it covers a home edited by hand but not yet rebuilt). The home on disk carries
// the same trust as HEAD's: a destination that differs from the home is never overwritten. Anything else is a
// BuildError before the first write. The build never deletes a mirror: one no longer generated stays, and
// `izzy-ds check` reports it (web/design-md-copy).
//
// Keys (PR #14 Codex round 3, P1). Equality alone would let a pull request copy a team's own DESIGN.md (frontmatter
// metadata of its own) into the home and have the build overwrite the team file. The kit owns all of a DESIGN.md
// frontmatter (spec §9.3), so a destination whose frontmatter holds any key renderFrontmatter doesn't write, or a sidecar
// with a top-level key the home's sidecar (as the build writes it) doesn't have, is never overwritten, whatever
// equality holds. Beyond that the build trusts the reviewed home and config (design §7): a pull request that rewrites
// the root DESIGN.md or .izzy-ds/config.json changes what the build produces, visibly in review; the kit guarantees
// only that the build never silently overwrites a file that differs from what the reviewed home produces, and never
// deletes one.
import { BuildError } from '../../build/build-error.js';
import { committedBytes } from '../../check/git.js';
import type { Config } from '../../core/config.js';
import { homeLayout } from '../../core/layout.js';
import { readBytesSafe } from '../../core/safe-fs.js';
import type { GeneratedFile } from '../../core/seams.js';
import { FRONTMATTER_KEYS, frontmatterKeys } from './files.js';
import { cliCommand } from '../../lifecycle/package.js';

export interface DesignMdMirror {
  design: string; // <packageDir>/DESIGN.md
  sidecar: string; // <packageDir>/.impeccable/design.json
}

/** The mirror's two paths when the repo is a home with a web app below its root, else null. */
export function designMdMirror(config: Pick<Config, 'role' | 'packageDir' | 'platforms'>): DesignMdMirror | null {
  if (config.role === 'consumer' || config.packageDir === '.' || config.platforms.web === undefined) return null;
  const layout = homeLayout(config);
  return { design: `${config.packageDir}/${layout.design}`, sidecar: `${config.packageDir}/${layout.sidecar}` };
}

/** Each mirror path the current config generates, with the home file it mirrors. */
export function mirrorHomes(config: Pick<Config, 'role' | 'packageDir' | 'platforms'>): Map<string, string> {
  const mirror = designMdMirror(config);
  if (mirror === null) return new Map();
  const layout = homeLayout(config);
  return new Map([
    [mirror.design, layout.design],
    [mirror.sidecar, layout.sidecar],
  ]);
}

const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};
async function bytesOrNull(root: string, rel: string): Promise<Buffer | null> {
  try {
    return Buffer.from(await readBytesSafe(root, rel));
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * Whether the build may write `contents` at the mirror `mirror` (the home file it mirrors: `home`): its destination is
 * absent, already holds `contents`, or holds the home's file as it is on disk now (the build asks before it writes the
 * home) or as committed at HEAD. Otherwise it holds bytes the build didn't write: a team's own file, or a mirror edited
 * by hand.
 */
export async function mirrorWritable(root: string, mirror: string, home: string, contents: string | Uint8Array): Promise<boolean> {
  const current = await bytesOrNull(root, mirror);
  if (current === null) return true;
  if (!onlyKitKeys(mirror, current, contents)) return false;
  if (current.equals(Buffer.from(contents))) return true;
  const onDisk = await bytesOrNull(root, home);
  if (onDisk !== null && current.equals(onDisk)) return true;
  const committed = await committedBytes(root, home);
  return committed !== null && current.equals(committed);
}

// Whether the bytes at a mirror destination hold only keys the kit writes there: a DESIGN.md frontmatter with nothing
// but renderFrontmatter's keys, or a sidecar whose top-level keys are all the home sidecar's (`contents`, the bytes the
// build writes for both). One izzy-ds can't read counts as holding others.
function onlyKitKeys(mirror: string, current: Buffer, contents: string | Uint8Array): boolean {
  const text = current.toString('utf8');
  if (!mirror.endsWith('.json')) {
    const keys = frontmatterKeys(text);
    return keys !== null && keys.every((k) => FRONTMATTER_KEYS.includes(k));
  }
  const own = objectKeys(text);
  const home = objectKeys(typeof contents === 'string' ? contents : Buffer.from(contents).toString('utf8'));
  return own !== null && home !== null && own.every((k) => home.includes(k));
}
function objectKeys(json: string): string[] | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.keys(value) : null;
}

/** Throws BuildError, before anything is written (so the home is read as it was), for the first mirror in `files` the build may not write. */
export async function assertMirrorsWritable(root: string, config: Config, files: readonly GeneratedFile[]): Promise<void> {
  const homes = mirrorHomes(config);
  for (const f of files) {
    const home = homes.get(f.path);
    if (home === undefined || (await mirrorWritable(root, f.path, home, f.contents))) continue;
    // cliCommand's form: build's error line rewrites it for the reader's folder (printedTexts)
    const cli = await cliCommand(root, config.packageDir);
    throw new BuildError(`${f.path} exists and isn't izzy-ds's mirror; move what you need into ${home}, delete ${f.path}, then run ${cli} build`, { path: f.path });
  }
}

/**
 * Freshness's message for a stale mirror the build won't overwrite (mirrorWritable is false): edited by hand. `cli` is
 * the izzy-ds it names, in cliCommand's form (the stored one).
 */
export function handEditedMirror(mirror: string, home: string, cli: string): string {
  return `${mirror} was edited by hand, so izzy-ds build won't overwrite it: move your changes into ${home}, delete ${mirror}, then run ${cli} build`;
}
