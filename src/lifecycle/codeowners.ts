// The kit-managed CODEOWNERS block (spec §7.6). The project lists its design-system owners in OWNERS_PATH; the kit
// keeps one managed block (marker CODEOWNERS_MARKER) in the CODEOWNERS file GitHub reads, giving those owners the
// design-system paths. `build` regenerates it in a home (codeownersGenerator); `sync`, and a consumer's init or
// adopt --home, plan it (codeownersSteps). An existing block is replaced only while it holds nothing but the kit's own
// lines (isKitCodeownersBlock, round 8, R7-3): a team line someone wrapped in the kit's markers is never dropped silently.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { BuildError } from '../build/build-error.js';
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';
import { readTextSafe } from '../core/safe-fs.js';
import type { Generator, Spec } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { compare, loadSpecs } from '../spec/load.js';
import { parseSpec } from '../spec/parse.js';
import { BlockError, findBlock, upsertBlock } from './plan/blocks.js';
import { blockKey } from './plan/manifest.js';
import type { ApplyStep } from './plan/types.js';

/** Project-owned: one owner per line; '#' starts a comment. */
export const OWNERS_PATH = '.izzy-ds/codeowners';
/** = Task 2's PROTECTED_KIT_BLOCKS marker on each of CODEOWNERS_CANDIDATES. */
export const CODEOWNERS_MARKER = 'izzy-ds';
/** GitHub's search order ("About code owners"): it uses the first of these it finds. */
export const CODEOWNERS_CANDIDATES = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export const NO_OWNERS_NOTE = 'set owners in .izzy-ds/codeowners to enable CODEOWNERS';

const GENERATOR = 'codeowners';
const HOME_PATTERNS = ['/tokens/', '/specs/', '/.izzy-ds/reviews/', '/.izzy-ds/baseline.json', '/.izzy-ds/config.json'];
// in a consumer, the synced home and the root copies of its files
const CONSUMER_PATTERNS = ['/.izzy-ds/home/', '/PRODUCT.md', '/DESIGN.md', '/.impeccable/design.json'];
const TEAM = /^@[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?$/;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const isOwner = (s: string) => TEAM.test(s) || EMAIL.test(s);

/** OWNERS_PATH holds something that isn't one owner per line. `line` is 1-based. */
export class OwnersError extends Error {
  readonly line: number;
  constructor(line: number, message: string) {
    super(message);
    this.name = 'OwnersError';
    this.line = line;
  }
}

/** The owners OWNERS_PATH lists, in order, once each: a GitHub `@user` or `@org/team`, or an email address. */
export function parseOwners(text: string): string[] {
  const out: string[] = [];
  text.split('\n').forEach((raw, i) => {
    const hash = raw.indexOf('#');
    const owner = (hash === -1 ? raw : raw.slice(0, hash)).trim();
    if (owner === '') return;
    if (!isOwner(owner))
      throw new OwnersError(i + 1, `${JSON.stringify(owner)} is not one owner (a GitHub @user or @org/team, or an email address; one per line)`);
    if (!out.includes(owner)) out.push(owner);
  });
  return out;
}

// A CODEOWNERS pattern for a repo path: anchored at the root, a space escaped as '\ ' and a leading '#' as '\#'.
function pattern(p: string): string {
  if (/[\n\r]/.test(p)) throw new Error(`${JSON.stringify(p)}: a CODEOWNERS path can't hold a line break`);
  return `/${p.replace(/^#/, '\\#').replace(/ /g, '\\ ')}`;
}

function patterns(implementations: readonly string[], consumer: boolean): string[] {
  const impl = [...new Set(implementations.map(pattern))].sort(compare);
  return [...HOME_PATTERNS, ...(consumer ? CONSUMER_PATTERNS : []), ...impl];
}

function ownersPart(owners: readonly string[]): string {
  // an ownerless line would clear ownership for its path, so nothing ever renders one
  if (owners.length === 0) throw new Error('a CODEOWNERS block needs at least one owner');
  for (const o of owners) if (!isOwner(o)) throw new Error(`${JSON.stringify(o)} is not a CODEOWNERS owner`);
  return owners.join(' ');
}

/** The block text: `<pattern> <owners>` per line, the fixed patterns then the sorted implementations. Throws on owners []. */
export function renderCodeownersBlock(input: { owners: string[]; implementations: string[]; consumer: boolean }): string {
  const who = ownersPart(input.owners);
  return patterns(input.implementations, input.consumer).map((p) => `${p} ${who}\n`).join('');
}

const isMissing = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** The first CODEOWNERS_CANDIDATES entry that exists under `root`, else '.github/CODEOWNERS'. */
export async function codeownersPath(root: string): Promise<string> {
  for (const c of CODEOWNERS_CANDIDATES) {
    try {
      await lstat(path.join(root, c));
      return c;
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
  }
  return CODEOWNERS_CANDIDATES[0];
}

// The text at `rel`, or null when there is none.
async function readOptional(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

// The implementation paths of the platforms the config lists.
function implementationsOf(config: Config, specs: readonly Spec[]): string[] {
  const platforms = Object.keys(config.platforms) as Platform[];
  return specs.flatMap((s) => platforms.flatMap((p) => (s.implementations[p] === undefined ? [] : [s.implementations[p]!])));
}

function parsed(specFiles: readonly { path: string; text: string }[]): Spec[] {
  // a spec parseSpec rejects is skipped: Plan 2's spec stage reports it
  return specFiles.flatMap((f) => {
    try {
      return [parseSpec(f.text, f.path)];
    } catch {
      return [];
    }
  });
}

// isKitCodeownersBlock over specs already parsed. A blank line holds no ownership; every other line must be one the kit
// writes for this role, implementations and owners.
function isKitBlock(content: string, config: Config, specs: readonly Spec[], owners: readonly string[]): boolean {
  if (owners.length === 0) return content.split('\n').every((l) => l.trim() === '');
  let allowed: Set<string>;
  try {
    const who = ownersPart(owners);
    allowed = new Set(patterns(implementationsOf(config, specs), config.role === 'consumer').map((p) => `${p} ${who}`));
  } catch {
    return false; // a path or owner the kit can't render: no line of it is the kit's
  }
  return content.split('\n').every((l) => l.trim() === '' || allowed.has(l));
}

/**
 * True when every line of `content` (a found block's text) is `<pattern> <owners>`, with <pattern> one of the kit's
 * patterns for the config's role or a spec implementation path (escaped as renderCodeownersBlock escapes it), and
 * <owners> exactly `owners` joined by ' '. The rule codeownersSteps and the build generator use (round 8, R7-3).
 */
export function isKitCodeownersBlock(content: string, config: Config, specFiles: { path: string; text: string }[], owners: string[]): boolean {
  return isKitBlock(content, config, parsed(specFiles), owners);
}

/**
 * The managed-block step that writes the kit's CODEOWNERS block on codeownersPath(root), for sync (Task 9) and a
 * consumer's init / adopt --home (Task 12). The caller passes the owners (parseOwners of OWNERS_PATH, or of the planned
 * --owners); with none it plans no block and notes NO_OWNERS_NOTE. kitBlocks, for the caller to merge into the draft's:
 * the existing block's text when it is the kit's, otherwise the regenerated block, so finalizePlan marks a block that
 * holds anything else needs-confirmation.
 */
export async function codeownersSteps(
  root: string,
  config: Config,
  specFiles: { path: string; text: string }[],
  owners: string[],
): Promise<{ steps: ApplyStep[]; notes: string[]; kitBlocks: Record<string, string> }> {
  if (owners.length === 0) return { steps: [], notes: [NO_OWNERS_NOTE], kitBlocks: {} };
  const specs = parsed(specFiles);
  const block = renderCodeownersBlock({ owners, implementations: implementationsOf(config, specs), consumer: config.role === 'consumer' });
  const at = await codeownersPath(root);
  const text = await readOptional(root, at);
  let expected = block;
  if (text !== null) {
    try {
      const found = findBlock(text, at, CODEOWNERS_MARKER);
      if (found && isKitBlock(found.content, config, specs, owners)) expected = found.content;
    } catch (err) {
      if (!(err instanceof BlockError)) throw err; // broken markers: finalizePlan reports the conflict
    }
  }
  return {
    steps: [{ kind: 'managed-block', path: at, marker: CODEOWNERS_MARKER, block }],
    notes: [],
    kitBlocks: { [blockKey(at, CODEOWNERS_MARKER)]: expected },
  };
}

/**
 * `build` regenerates the block in a home (spec §7.6): the whole CODEOWNERS file, with only the block replaced, or
 * nothing when OWNERS_PATH is absent or lists no owner. A block holding anything the kit didn't write is a BuildError,
 * so runBuild writes nothing. roles stays the default ['home']: a consumer's block comes from `sync`.
 */
export const codeownersGenerator: Generator = {
  name: GENERATOR,
  async generate(root, config) {
    if (config.role === 'consumer') return []; // defensive: build never runs this generator for a consumer
    const ownersText = await readOptional(root, OWNERS_PATH);
    if (ownersText === null) return [];
    let owners: string[];
    try {
      owners = parseOwners(ownersText);
    } catch (err) {
      if (!(err instanceof OwnersError)) throw err;
      throw new BuildError(`${OWNERS_PATH}:${err.line}: ${err.message}`, { generator: GENERATOR, path: OWNERS_PATH, cause: err });
    }
    if (owners.length === 0) return [];
    const { specs } = await loadSpecs(root, homeLayout(config).specs);
    const at = await codeownersPath(root);
    const text = (await readOptional(root, at)) ?? '';
    try {
      const block = renderCodeownersBlock({ owners, implementations: implementationsOf(config, specs), consumer: false });
      const found = findBlock(text, at, CODEOWNERS_MARKER);
      if (found && !isKitBlock(found.content, config, specs, owners))
        throw new BuildError(`${at}: the izzy-ds CODEOWNERS block holds lines izzy-ds didn't write; move them out of the block, then build again`, {
          generator: GENERATOR,
          path: at,
        });
      return [{ path: at, contents: upsertBlock(text, at, CODEOWNERS_MARKER, block) }];
    } catch (err) {
      if (err instanceof BuildError) throw err;
      throw new BuildError(err instanceof BlockError ? err.message : `${at}: ${err instanceof Error ? err.message : String(err)}`, {
        generator: GENERATOR,
        path: at,
        cause: err,
      });
    }
  },
};
