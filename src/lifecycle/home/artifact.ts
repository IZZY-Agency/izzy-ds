// The home artifact (spec §9.4) and the consumer's check of it. `dist/artifact.json` lists, with one sha256 each, every
// data file a consumer mirrors from a home: the platform token outputs, the registry, DESIGN.md and its sidecar, the spec
// index, the token sources, the specs and PRODUCT.md. A consumer pins the artifact's own digest in `config.home.digest`
// (the artifact can't list itself), so a mounted copy that differs from what the home published fails `check`.
//
// Data only: a path must be repo-relative POSIX with a data extension and no dot segment (but the sidecar), so a pull
// request can't make a home whose artifact carries a script, a hook or a hidden file into a consumer.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../../core/config.js';
import { loadCompat } from '../../core/compat.js';
import { HOME_DIR, homeLayout } from '../../core/layout.js';
import { expandRepoGlobs } from '../../core/glob.js';
import { isRepoPath, readBytesSafe, readTextSafe, sha256 } from '../../core/safe-fs.js';
import type { CoreCheck, GeneratedFile, Generator } from '../../core/seams.js';
import type { CheckUnitResult } from '../../core/types.js';
import { headCommit } from '../../check/git.js';
import { mirrorHomes } from '../../tokens/design-md/mirror.js';
import { loadTokenSource } from '../../tokens/resolve.js';
import { findPoisonedKey, prettyJson, readJsonSource } from '../json.js';
import { kitVersion } from '../package.js';

export const ARTIFACT_PATH = 'dist/artifact.json';
export const ALLOWED_EXTENSIONS: readonly string[] = ['.json', '.md', '.css', '.swift', '.kt', '.xml'];
const SIDECAR_PATH = '.impeccable/design.json';
const UNIT = 'core:freshness:home-artifact';
const MAX_NAMED = 20;

export interface HomeArtifact {
  version: 1;
  kit: string; // the izzy-ds version that built it
  tools: Record<string, string>;
  generators: string[]; // names of the generators whose output is included
  sourceCommit: string | null; // HEAD the artifact was last regenerated on
  inputsDigest: string; // sha256 of prettyJson(files)
  files: Record<string, string>; // repo-relative path → 'sha256:<hex>'; never lists dist/artifact.json itself
}

export class ArtifactError extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.name = 'ArtifactError';
    this.path = path;
  }
}

/** A repo path a home artifact may list: `isRepoPath`, no dot segment except `.impeccable/design.json`, a data extension. */
export function isAllowedArtifactPath(p: string): boolean {
  if (!isRepoPath(p)) return false;
  if (p !== SIDECAR_PATH && p.split('/').some((s) => s.startsWith('.'))) return false;
  return ALLOWED_EXTENSIONS.includes(path.posix.extname(p));
}

const DIGEST = z.string().regex(/^sha256:[0-9a-f]{64}$/, 'must be sha256:<64 lowercase hex characters>');
const SCHEMA = z.strictObject({
  version: z.literal(1),
  kit: z.string().min(1),
  tools: z.record(z.string(), z.string()),
  generators: z.array(z.string()),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/, 'must be 40 lowercase hex characters').nullable(),
  inputsDigest: DIGEST,
  files: z.record(z.string(), DIGEST),
});

/** The artifact `json` holds, or an ArtifactError: not JSON, a repeated or poisoned key, a wrong shape, a path no artifact may list. */
export function parseArtifact(json: string): HomeArtifact {
  const read = readJsonSource(json);
  if (!read.ok) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} is not readable JSON (${read.reason})`);
  const value: unknown = JSON.parse(json);
  const poisoned = findPoisonedKey(value);
  if (poisoned !== null) throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH} has a forbidden key at ${poisoned}`);
  const parsed = SCHEMA.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH}: ${issue.path.join('.') || '(top)'} ${issue.message}`);
  }
  const artifact = parsed.data;
  for (const file of Object.keys(artifact.files)) {
    if (file === ARTIFACT_PATH) throw new ArtifactError(file, `${ARTIFACT_PATH} lists itself`);
    if (!isAllowedArtifactPath(file)) throw new ArtifactError(file, `${ARTIFACT_PATH} lists ${JSON.stringify(file)}, which isn't a data file path`);
  }
  if (artifact.inputsDigest !== sha256(prettyJson(artifact.files))) {
    throw new ArtifactError(ARTIFACT_PATH, `${ARTIFACT_PATH}: inputsDigest isn't the digest of its files`);
  }
  return artifact;
}

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';

async function readIfPresent(root: string, rel: string): Promise<Uint8Array | null> {
  try {
    return await readBytesSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

// The `files` of a committed `dist/artifact.json`, or null when there is none to read.
async function committedArtifact(root: string): Promise<HomeArtifact | null> {
  try {
    return parseArtifact(await readTextSafe(root, ARTIFACT_PATH));
  } catch {
    return null;
  }
}

export const homeArtifactGenerator: Generator = {
  name: 'home-artifact',
  async generate(root: string, config: Config): Promise<GeneratedFile[]> {
    // `build` never reaches a consumer (roles defaults to ['home']); a defensive guard.
    if (config.role === 'consumer') return [];
    // Loaded here, not at the top: build/run-build.ts imports the generator registry, which imports this module.
    const [{ generateAll }, { generators }] = await Promise.all([import('../../build/run-build.js'), import('../../build/generators.js')]);

    // Every other generator's output, in memory (Plan 1: never read another generator's file from disk).
    const madeBy = new Map<string, string>();
    const others = generators
      .filter((g) => g.name !== 'home-artifact' && g.name !== 'codeowners')
      .map((g): Generator => ({
        ...g,
        async generate(r, c) {
          const out = await g.generate(r, c);
          for (const f of out) madeBy.set(f.path, g.name);
          return out;
        },
      }));
    const generated = await generateAll(root, config, others);

    const hashes = new Map<string, string>();
    const take = (rel: string, bytes: string | Uint8Array, who: string) => {
      if (!isAllowedArtifactPath(rel)) {
        throw new ArtifactError(rel, `${who} produced ${JSON.stringify(rel)}, which a home artifact can't hold: only data files (${ALLOWED_EXTENSIONS.join(' ')}) at plain paths`);
      }
      hashes.set(rel, sha256(bytes));
    };
    // The DESIGN.md copies below a packageDir (design-md/mirror.ts) repeat the root files for impeccable's lookup in the
    // home's own web app; a consumer never reads them, so they stay out.
    const mirrors = mirrorHomes(config);
    for (const f of generated.filter((g) => !mirrors.has(g.path))) take(f.path, f.contents, `generator ${JSON.stringify(madeBy.get(f.path) ?? '?')}`);

    // The inputs only disk holds: the canonical token sources, every spec and PRODUCT.md. A generated file wins.
    const specs = await expandRepoGlobs(root, ['specs/**/*.md']);
    const product = homeLayout({ role: 'home' }).product;
    for (const rel of [...(await loadTokenSource(root)).files, ...specs]) {
      if (!hashes.has(rel)) take(rel, await readBytesSafe(root, rel), 'generator "home-artifact" (a source file)');
    }
    if (!hashes.has(product)) {
      const bytes = await readIfPresent(root, product);
      if (bytes !== null) take(product, bytes, 'generator "home-artifact" (a source file)');
    }

    const files: Record<string, string> = {};
    for (const rel of [...hashes.keys()].sort(byCodePoint)) files[rel] = hashes.get(rel)!;

    const compat = await loadCompat();
    const styleDictionary = compat.tools['style-dictionary'];
    if (styleDictionary === undefined) throw new Error('compat.json has no style-dictionary version');

    // A commit can't hold its own hash: keep the committed value while the files are the same, else name HEAD.
    const committed = await committedArtifact(root);
    const sourceCommit = committed !== null && prettyJson(committed.files) === prettyJson(files) ? committed.sourceCommit : await headCommit(root);

    const artifact: HomeArtifact = {
      version: 1,
      kit: kitVersion(),
      tools: { 'style-dictionary': styleDictionary },
      generators: [...new Set(madeBy.values())].sort(byCodePoint),
      sourceCommit,
      inputsDigest: sha256(prettyJson(files)),
      files,
    };
    return [{ path: ARTIFACT_PATH, contents: prettyJson(artifact) }];
  },
};

// Every entry under `rel`, as repo-relative paths: files and anything that isn't a plain folder (a symlink, a FIFO) alike,
// none followed.
async function entriesUnder(root: string, rel: string): Promise<string[]> {
  let dirents;
  try {
    dirents = await readdir(path.join(root, rel), { withFileTypes: true });
  } catch (err) {
    if (isMissing(err)) return [];
    throw err;
  }
  const out: string[] = [];
  for (const d of dirents) {
    const child = `${rel}/${d.name}`;
    if (d.isDirectory()) out.push(...(await entriesUnder(root, child)));
    else out.push(child);
  }
  return out;
}

const verdict = (outcome: CheckUnitResult['outcome'], detail?: string): CheckUnitResult => ({
  unit: UNIT,
  scope: 'core',
  stage: 'freshness',
  outcome,
  findings: [],
  ...(detail === undefined ? {} : { detail }),
});
const refuse = (detail: string): CheckUnitResult[] => [verdict('error', detail)];

async function matches(root: string, rel: string, want: string): Promise<boolean> {
  try {
    return sha256(await readBytesSafe(root, rel)) === want;
  } catch {
    return false; // missing, a link, not a regular file or unreadable: it isn't the published file
  }
}

export const homeArtifactCheck: CoreCheck = {
  name: 'home-artifact',
  stage: 'freshness',
  async run({ root, config }) {
    if (config.role !== 'consumer') return [];
    const mounted = `${HOME_DIR}/${ARTIFACT_PATH}`;
    const pinned = config.home?.digest;
    if (pinned === undefined) return refuse(`config.home is missing, so ${mounted} can't be verified`);

    // The artifact's own digest is checked here and nowhere else: it can't list itself.
    let text: string;
    try {
      const bytes = await readBytesSafe(root, mounted);
      if (sha256(bytes) !== pinned) return refuse(`${mounted} differs from the digest pinned in config.home.digest; run sync again`);
      text = Buffer.from(bytes).toString('utf8');
    } catch (err) {
      if (isMissing(err)) return refuse(`${mounted} is missing; run sync`);
      return refuse(`${mounted} can't be read as a plain file`);
    }
    let artifact: HomeArtifact;
    try {
      artifact = parseArtifact(text);
    } catch (err) {
      return refuse(`${mounted}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const problems = new Set<string>();
    const mirrored = new Set<string>([mounted]);
    for (const [rel, want] of Object.entries(artifact.files)) {
      const at = `${HOME_DIR}/${rel}`;
      mirrored.add(at);
      if (!(await matches(root, at, want))) problems.add(at);
    }
    for (const rel of await entriesUnder(root, HOME_DIR)) if (!mirrored.has(rel)) problems.add(rel);
    // PRODUCT.md, DESIGN.md and the sidecar are copied to the repo root too, where impeccable looks for them.
    const rootLayout = homeLayout({ role: 'both' });
    for (const rel of [rootLayout.product, rootLayout.design, rootLayout.sidecar]) {
      const want = artifact.files[rel];
      if (want !== undefined && !(await matches(root, rel, want))) problems.add(rel);
    }

    if (problems.size === 0) return [verdict('pass')];
    const sorted = [...problems].sort(byCodePoint);
    const named = sorted.slice(0, MAX_NAMED).join(', ');
    const more = sorted.length > MAX_NAMED ? `, and ${sorted.length - MAX_NAMED} more` : '';
    return refuse(`${sorted.length} file(s) of the mounted home don't match its artifact: ${named}${more}; run sync to restore them (never edit them by hand)`);
  },
};
