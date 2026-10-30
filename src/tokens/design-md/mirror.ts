// The DESIGN.md mirror (W1 Next.js run, M3). impeccable looks for a file's DESIGN.md from its folder up to the nearest
// package.json (impeccable-design.ts), so from a web app in a packageDir below the root it never reaches the root
// DESIGN.md, and a hand copy placed there goes stale silently. In a home that checks a web app below its root,
// `izzy-ds build` writes the same bytes to `<packageDir>/DESIGN.md` as a generated file, so freshness covers it, and
// the sidecar beside it: impeccable reads `.impeccable/design.json` next to the DESIGN.md it finds (`impeccable detect
// --help`: --no-design-system "Do not load local DESIGN.md / .impeccable/design.json context").
//
// Ownership (PR #14 Codex, P1). Those paths may already hold a team's own files, so the build never writes over a file
// it didn't write. The committed `.izzy-ds/mirrors.json` records each mirror path with the sha256 of the bytes the
// build last wrote there (a generated output, so freshness covers it). A mirror is written only over an absent file,
// the recorded bytes, or the very bytes it is about to write (nothing changes, and a build interrupted between its
// writes can finish). Anything else is a BuildError before the first write. A recorded mirror that is no longer
// generated (packageDir moved) is removed only while it still holds the recorded bytes; otherwise it is kept and
// reported. The record can only name mirror-shaped paths, so a planted record can't make the build delete other files.
import { BuildError } from '../../build/build-error.js';
import type { Config } from '../../core/config.js';
import { homeLayout } from '../../core/layout.js';
import { isRepoPath, readBytesSafe, sha256 } from '../../core/safe-fs.js';
import type { GeneratedFile } from '../../core/seams.js';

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

export const MIRRORS_PATH = '.izzy-ds/mirrors.json';
/** Mirror path → `sha256:<hex>` of the bytes the build last wrote there. */
export type MirrorRecord = Record<string, string>;

const SHA = /^sha256:[0-9a-f]{64}$/;
// A mirror path: a DESIGN.md or a sidecar in a folder below the root (never the home's own files).
const isMirrorPath = (p: string) => isRepoPath(p) && /^.+\/(DESIGN\.md|\.impeccable\/design\.json)$/.test(p);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';
const invalid = (why: string): BuildError =>
  new BuildError(`${MIRRORS_PATH} is not a mirror record: ${why}; fix it or delete it`, { path: MIRRORS_PATH });

function parseRecord(text: string): MirrorRecord {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw invalid(`not valid JSON (${(err as Error).message})`);
  }
  const mirrors = (json as { version?: unknown; mirrors?: unknown } | null)?.mirrors;
  if ((json as { version?: unknown } | null)?.version !== 1 || mirrors === null || typeof mirrors !== 'object' || Array.isArray(mirrors)) {
    throw invalid('expected { "version": 1, "mirrors": { "<path>": "sha256:<hex>" } }');
  }
  const out: MirrorRecord = {};
  for (const [p, sha] of Object.entries(mirrors)) {
    if (!isMirrorPath(p)) throw invalid(`${JSON.stringify(p)} is not a <folder>/DESIGN.md or <folder>/.impeccable/design.json path`);
    if (typeof sha !== 'string' || !SHA.test(sha)) throw invalid(`the sha of ${JSON.stringify(p)} is not sha256:<64 lowercase hex characters>`);
    out[p] = sha;
  }
  return out;
}

/** The committed record, or null when there is none. An unreadable or invalid one is a BuildError. */
export async function readMirrorRecord(root: string): Promise<MirrorRecord | null> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(root, MIRRORS_PATH);
  } catch (err) {
    if (isMissing(err)) return null;
    throw invalid(`it can't be read (${err instanceof Error ? err.message : String(err)})`);
  }
  return parseRecord(Buffer.from(bytes).toString('utf8'));
}

const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/** The record's bytes: paths in code-point order, `JSON.stringify(x, null, 2) + '\n'`. */
export function renderMirrorRecord(mirrors: MirrorRecord): string {
  const sorted: MirrorRecord = {};
  for (const p of Object.keys(mirrors).sort(byCodePoint)) sorted[p] = mirrors[p]!;
  return `${JSON.stringify({ version: 1, mirrors: sorted }, null, 2)}\n`;
}

/** The record the build writes for `config`: each mirror with the sha256 of its contents. */
export function mirrorRecordFor(config: Pick<Config, 'role' | 'packageDir' | 'platforms'>, designMd: string, sidecar: string): MirrorRecord {
  const mirror = designMdMirror(config);
  return mirror === null ? {} : { [mirror.design]: sha256(designMd), [mirror.sidecar]: sha256(sidecar) };
}

async function bytesOrNull(root: string, rel: string): Promise<Uint8Array | null> {
  try {
    return await readBytesSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return null;
    throw err;
  }
}

/**
 * What runBuild may do with the mirrors, decided before anything is written: throws BuildError for a mirror whose
 * destination holds bytes the build didn't write; returns the recorded mirrors no longer generated that it removes
 * (`orphans`, still the recorded bytes) and keeps (`kept`, changed since).
 */
export async function mirrorPlan(root: string, config: Config, files: readonly GeneratedFile[]): Promise<{ orphans: string[]; kept: string[] }> {
  const previous = (await readMirrorRecord(root)) ?? {};
  const recordFile = files.find((f) => f.path === MIRRORS_PATH);
  const next = recordFile === undefined ? {} : parseRecord(typeof recordFile.contents === 'string' ? recordFile.contents : Buffer.from(recordFile.contents).toString('utf8'));
  const layout = homeLayout(config);
  const mirror = designMdMirror(config);
  for (const p of Object.keys(next).sort(byCodePoint)) {
    const current = await bytesOrNull(root, p);
    if (current === null || sha256(current) === previous[p]) continue;
    const contents = files.find((f) => f.path === p)?.contents;
    if (contents !== undefined && Buffer.from(current).equals(Buffer.from(contents))) continue;
    const home = p === mirror?.sidecar ? layout.sidecar : layout.design;
    throw new BuildError(`${p} exists and isn't izzy-ds's mirror; move what you need into ${home}, delete ${p}, then run izzy-ds build`, { path: p });
  }
  const orphans: string[] = [];
  const kept: string[] = [];
  for (const p of Object.keys(previous).sort(byCodePoint)) {
    if (Object.hasOwn(next, p)) continue;
    const current = await bytesOrNull(root, p);
    if (current === null) continue;
    (sha256(current) === previous[p] ? orphans : kept).push(p);
  }
  return { orphans, kept };
}
