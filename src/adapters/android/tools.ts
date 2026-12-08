// The pinned external tools of the Android adapter (detekt engines and compose-rules packs) and the one command that
// downloads them, `izzy-ds tools fetch android`. Supply-chain rules: https only (also across redirects), the bytes are
// held in memory and checked against the pinned size and SHA-256 before anything touches the disk, the write is atomic
// (writeFileSafe), and every later use re-verifies the cached file.
import { lstat, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { verifiedNativePath } from '../../core/native.js';
import { readBytesSafe, removeFileSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
import { ensureUserFolder, userFolderIfAny } from '../../lifecycle/user-dir.js';
import pinned from '../../../native/android/external-tools.json' with { type: 'json' };
import type { AndroidOptions } from './options.js';

export type Engine = 'v1' | 'v2';
export interface ExternalTool {
  id: 'detekt-cli' | 'compose-rules-detekt' | 'compose-rules-common-detekt';
  engine: Engine;
  version: string;
  url: string;
  sha256: string; // 'sha256:<hex>'
  size: number;
  file: string;
  optional: boolean;
}

export const ANDROID_EXTERNAL_TOOLS: readonly ExternalTool[] = pinned as ExternalTool[];

const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

/** $IZZY_DS_CACHE_DIR/tools, else $XDG_CACHE_HOME/izzy-ds/tools, else ~/.cache/izzy-ds/tools. Always absolute. */
export function toolCacheDir(env: NodeJS.ProcessEnv): string {
  const explicit = env['IZZY_DS_CACHE_DIR'];
  const xdg = env['XDG_CACHE_HOME'];
  const dir = explicit ? join(explicit, 'tools') : xdg ? join(xdg, 'izzy-ds', 'tools') : join(homedir(), '.cache', 'izzy-ds', 'tools');
  if (!isAbsolute(dir)) throw new Error(`the tools cache directory must be an absolute path, got ${JSON.stringify(dir)}`);
  return dir;
}

const CACHE_HINT = 'IZZY_DS_CACHE_DIR or XDG_CACHE_HOME';

/** Test seam: the platform and uid the cache checks judge by (process's own by default). */
export interface CacheIdentity {
  platform?: NodeJS.Platform;
  uid?: number | undefined;
}
const who = (id: CacheIdentity = {}) => ({ platform: id.platform ?? process.platform, uid: 'uid' in id ? id.uid : process.getuid?.() });

// The cache's folder before anything in it is listed, read or written (review codex-1 A03): the per-user folder checks of
// src/lifecycle/user-dir.ts (never a link, this user's own, every folder above it this user's or root's and none open to
// all), and not writable by the group or others.
async function privateCache(dir: string, env: NodeJS.ProcessEnv, id: CacheIdentity, make: boolean): Promise<string | null> {
  const { platform, uid } = who(id);
  const found = make ? await ensureUserFolder(dir, env, platform, uid, CACHE_HINT) : await userFolderIfAny(dir, env, platform, uid, CACHE_HINT);
  if (found === null || platform === 'win32') return found;
  const st = await stat(found);
  if ((st.mode & 0o022) !== 0) {
    throw new Error(`the tools cache ${found} can be written by the group or others (mode ${(st.mode & 0o777).toString(8)}); run chmod 700 on it, or set ${CACHE_HINT} to a folder only you can write`);
  }
  return found;
}

/** Required tools, plus the optional packs the options enable (all: every tool). `list` is for tests. */
export function toolsFor(options: AndroidOptions | null, all: boolean, list: readonly ExternalTool[] = ANDROID_EXTERNAL_TOOLS): ExternalTool[] {
  return list.filter((t) => all || !t.optional || (options?.composeRules ?? false));
}

export type ToolState =
  | { path: string }
  | { problem: 'missing' | 'size-mismatch' | 'digest-mismatch'; path: string; expected: string; actual?: string };

/** Checks the cached file: present and regular, then size, then SHA-256. Never throws for a bad file. */
export async function verifiedToolPath(tool: ExternalTool, env: NodeJS.ProcessEnv, id: CacheIdentity = {}): Promise<ToolState> {
  const cacheDir = toolCacheDir(env);
  const path = join(cacheDir, tool.file);
  const bad = (problem: 'missing' | 'size-mismatch' | 'digest-mismatch', actual?: string): ToolState => ({
    problem,
    path,
    expected: tool.sha256,
    ...(actual === undefined ? {} : { actual }),
  });
  if ((await privateCache(cacheDir, env, id, false)) === null) return bad('missing'); // an unsafe cache throws
  let st;
  try {
    st = await lstat(path);
  } catch {
    return bad('missing');
  }
  if (!st.isFile()) return bad('digest-mismatch', 'not a regular file');
  if (st.size !== tool.size) return bad('size-mismatch', `${st.size} bytes`);
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(cacheDir, tool.file);
  } catch {
    return bad('digest-mismatch', 'unreadable');
  }
  const actual = sha256(bytes);
  return actual === tool.sha256 ? { path } : bad('digest-mismatch', actual);
}

export class ToolDigestError extends Error {
  readonly tool: ExternalTool;
  /** The download's SHA-256, or null when none was computed (a body over the pinned size is never kept whole). */
  readonly actual: string | null;
  constructor(tool: ExternalTool, actual: string | null, detail?: string) {
    super(
      `${tool.id} ${tool.version}: the download from ${tool.url} does not match its pin` +
        ` (expected ${tool.sha256}, ${tool.size} bytes; got ${actual ?? 'no digest'}${detail ? `, ${detail}` : ''}); nothing was written`,
    );
    this.name = 'ToolDigestError';
    this.tool = tool;
    this.actual = actual;
  }
}

/** A download that could not complete (network, HTTP status, redirects, a body that failed): names the pin it wanted. */
export class ToolDownloadError extends Error {
  readonly tool: ExternalTool;
  constructor(tool: ExternalTool, what: string) {
    super(`${tool.id} ${tool.version}: ${what} (expected ${tool.sha256}, ${tool.size} bytes; actual digest unavailable); nothing was written`);
    this.name = 'ToolDownloadError';
    this.tool = tool;
  }
}

function requireHttps(url: string, tool: ExternalTool): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${tool.id} ${tool.version}: ${JSON.stringify(url)} is not a URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${tool.id} ${tool.version}: refusing non-https URL ${url} (tools are downloaded over https only)`);
  }
  return parsed;
}

// An abandoned body (a redirect, a refused status, an oversized one) is cancelled so its connection is released.
const discard = async (res: Response): Promise<void> => {
  await res.body?.cancel().catch(() => undefined);
};

// Redirects are followed by hand so every hop can be checked: a redirect to http:// is refused before it is requested.
async function download(tool: ExternalTool, fetchImpl: typeof fetch): Promise<Uint8Array> {
  let url = requireHttps(tool.url, tool).href;
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch (err) {
      throw new ToolDownloadError(tool, `cannot download ${url}: ${(err as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await discard(res);
      const location = res.headers.get('location');
      if (!location) throw new ToolDownloadError(tool, `${url} redirected without a location`);
      if (hop >= MAX_REDIRECTS) throw new ToolDownloadError(tool, `more than ${MAX_REDIRECTS} redirects, the last from ${url}`);
      url = requireHttps(new URL(location, url).href, tool).href;
      continue;
    }
    if (res.url) {
      try {
        requireHttps(res.url, tool); // the final URL the response claims
      } catch (err) {
        await discard(res);
        throw err;
      }
    }
    if (!res.ok) {
      await discard(res);
      throw new ToolDownloadError(tool, `${url} answered HTTP ${res.status}`);
    }
    return readCapped(res, tool, url);
  }
}

// Keeps at most the pinned size: the first byte past it stops the read, cancels the body and fails as oversized, with no
// digest (a digest of a prefix would name no artifact).
async function readCapped(res: Response, tool: ExternalTool, url: string): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) throw new ToolDownloadError(tool, `cannot read ${url}: the response has no readable body`);
  const out = new Uint8Array(tool.size);
  let at = 0;
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (err) {
      throw new ToolDownloadError(tool, `cannot read ${url}: ${(err as Error).message}`);
    }
    if (chunk.done) break;
    const value = chunk.value;
    if (value.length > tool.size - at) {
      await reader.cancel().catch(() => undefined);
      throw new ToolDigestError(tool, null, `more than ${tool.size} bytes`);
    }
    out.set(value, at);
    at += value.length;
  }
  return at === tool.size ? out : out.subarray(0, at);
}

const STALE_TMP_MS = 60 * 60 * 1000;

// A killed process leaves its `.izzy-tmp-*` file (writeFileSafe's temp name) behind. Ones older than an hour are
// removed; younger ones may belong to a concurrent fetch and stay.
const KIT_TEMP = /^\.izzy-tmp-[0-9a-f]{16}$/; // writeFileSafe's own temp name, nothing else

async function removeStaleTemps(cacheDir: string, uid: number | undefined): Promise<void> {
  let names: string[];
  try {
    names = await readdir(cacheDir);
  } catch {
    return; // no cache yet
  }
  for (const name of names) {
    if (!KIT_TEMP.test(name)) continue;
    try {
      const st = await lstat(join(cacheDir, name));
      const mine = uid === undefined || st.uid === uid; // a file another uid made is never this run's to remove
      if (st.isFile() && mine && Date.now() - st.mtimeMs > STALE_TMP_MS) await removeFileSafe(cacheDir, name);
    } catch {
      // best effort: a file that vanished or cannot be removed is left alone
    }
  }
}

export type FetchedTool = { tool: ExternalTool; path: string; status: 'cached' | 'downloaded' };

/** `onTool` is called as each tool is ready, so what succeeded is reported even when a later one fails. */
export async function fetchAndroidTools(opts: {
  env: NodeJS.ProcessEnv;
  tools: ExternalTool[];
  fetchImpl?: typeof fetch;
  onTool?: (r: FetchedTool) => void;
  identity?: CacheIdentity;
}): Promise<FetchedTool[]> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const identity = opts.identity ?? {};
  // Checked (and made, 0700) before anything in it is listed, read or written.
  const cacheDir = await privateCache(toolCacheDir(opts.env), opts.env, identity, true);
  if (cacheDir === null) throw new Error('the tools cache could not be made'); // ensureUserFolder never returns null
  const results: FetchedTool[] = [];
  const done = (r: FetchedTool) => {
    results.push(r);
    opts.onTool?.(r);
  };
  await removeStaleTemps(cacheDir, who(identity).uid);
  for (const tool of opts.tools) {
    const state = await verifiedToolPath(tool, opts.env, identity);
    if (!('problem' in state)) {
      done({ tool, path: state.path, status: 'cached' });
      continue;
    }
    const bytes = await download(tool, fetchImpl);
    const actual = sha256(bytes);
    if (bytes.length !== tool.size || actual !== tool.sha256) {
      throw new ToolDigestError(tool, actual, bytes.length !== tool.size ? `${bytes.length} bytes` : undefined);
    }
    // Only now does anything touch the disk: the JAR goes into the checked cache with the atomic, contained writer.
    await writeFileSafe(cacheDir, tool.file, bytes);
    done({ tool, path: join(cacheDir, tool.file), status: 'downloaded' });
  }
  return results;
}

/** The bundled rules JAR for an engine, verified against `native-dist/manifest.json` (NativeIntegrityError on a mismatch). */
export function rulesJarPath(engine: Engine, pkgRoot?: string): Promise<string> {
  return verifiedNativePath(`native-dist/android/izzy-ds-detekt-rules-${engine}.jar`, pkgRoot);
}
