// The pinned external tools of the Android adapter (detekt engines and compose-rules packs) and the one command that
// downloads them, `izzy-ds tools fetch android`. Supply-chain rules: https only (also across redirects), the bytes are
// held in memory and checked against the pinned size and SHA-256 before anything touches the disk, the write is atomic
// (writeFileSafe), and every later use re-verifies the cached file.
import { lstat, mkdir, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { verifiedNativePath } from '../../core/native.js';
import { readBytesSafe, removeFileSafe, sha256, writeFileSafe } from '../../core/safe-fs.js';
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

/** Required tools, plus the optional packs the options enable (all: every tool). `list` is for tests. */
export function toolsFor(options: AndroidOptions | null, all: boolean, list: readonly ExternalTool[] = ANDROID_EXTERNAL_TOOLS): ExternalTool[] {
  return list.filter((t) => all || !t.optional || (options?.composeRules ?? false));
}

export type ToolState =
  | { path: string }
  | { problem: 'missing' | 'size-mismatch' | 'digest-mismatch'; path: string; expected: string; actual?: string };

/** Checks the cached file: present and regular, then size, then SHA-256. Never throws for a bad file. */
export async function verifiedToolPath(tool: ExternalTool, env: NodeJS.ProcessEnv): Promise<ToolState> {
  const cacheDir = toolCacheDir(env);
  const path = join(cacheDir, tool.file);
  const bad = (problem: 'missing' | 'size-mismatch' | 'digest-mismatch', actual?: string): ToolState => ({
    problem,
    path,
    expected: tool.sha256,
    ...(actual === undefined ? {} : { actual }),
  });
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
  readonly actual: string;
  constructor(tool: ExternalTool, actual: string, detail?: string) {
    super(
      `${tool.id} ${tool.version}: the download from ${tool.url} does not match its pin` +
        ` (expected ${tool.sha256}, ${tool.size} bytes; got ${actual}${detail ? `, ${detail}` : ''}); nothing was written`,
    );
    this.name = 'ToolDigestError';
    this.tool = tool;
    this.actual = actual;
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

// Redirects are followed by hand so every hop can be checked: a redirect to http:// is refused before it is requested.
async function download(tool: ExternalTool, fetchImpl: typeof fetch): Promise<Uint8Array> {
  let url = requireHttps(tool.url, tool).href;
  for (let hop = 0; ; hop++) {
    let res: Response;
    try {
      res = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    } catch (err) {
      throw new Error(`${tool.id} ${tool.version}: cannot download ${url}: ${(err as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop >= MAX_REDIRECTS) throw new Error(`${tool.id} ${tool.version}: bad or too many redirects from ${url}`);
      url = requireHttps(new URL(location, url).href, tool).href;
      continue;
    }
    if (res.url) requireHttps(res.url, tool); // the final URL the response claims
    if (!res.ok) throw new Error(`${tool.id} ${tool.version}: ${url} answered HTTP ${res.status}`);
    return readCapped(res, tool, url);
  }
}

// Reads at most size+1 bytes: a body longer than the pin is cut short and fails the size check without filling memory.
async function readCapped(res: Response, tool: ExternalTool, url: string): Promise<Uint8Array> {
  const limit = tool.size + 1;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    const reader = res.body?.getReader();
    if (!reader) throw new Error('the response has no readable body');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.length;
      if (total >= limit) {
        await reader.cancel();
        break;
      }
    }
  } catch (err) {
    throw new Error(`${tool.id} ${tool.version}: cannot read ${url}: ${(err as Error).message}`);
  }
  const out = new Uint8Array(Math.min(total, limit));
  let at = 0;
  for (const c of chunks) {
    const take = c.subarray(0, out.length - at);
    out.set(take, at);
    at += take.length;
    if (at >= out.length) break;
  }
  return out;
}

const STALE_TMP_MS = 60 * 60 * 1000;

// A killed process leaves its `.izzy-tmp-*` file (writeFileSafe's temp name) behind. Ones older than an hour are
// removed; younger ones may belong to a concurrent fetch and stay.
async function removeStaleTemps(cacheDir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(cacheDir);
  } catch {
    return; // no cache yet
  }
  for (const name of names) {
    if (!name.startsWith('.izzy-tmp-')) continue;
    try {
      const st = await lstat(join(cacheDir, name));
      if (st.isFile() && Date.now() - st.mtimeMs > STALE_TMP_MS) await removeFileSafe(cacheDir, name);
    } catch {
      // best effort: a file that vanished or cannot be removed is left alone
    }
  }
}

export async function fetchAndroidTools(opts: {
  env: NodeJS.ProcessEnv;
  tools: ExternalTool[];
  fetchImpl?: typeof fetch;
}): Promise<{ tool: ExternalTool; path: string; status: 'cached' | 'downloaded' }[]> {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const cacheDir = toolCacheDir(opts.env);
  const results: { tool: ExternalTool; path: string; status: 'cached' | 'downloaded' }[] = [];
  await removeStaleTemps(cacheDir);
  for (const tool of opts.tools) {
    const state = await verifiedToolPath(tool, opts.env);
    if (!('problem' in state)) {
      results.push({ tool, path: state.path, status: 'cached' });
      continue;
    }
    const bytes = await download(tool, fetchImpl);
    const actual = sha256(bytes);
    if (bytes.length !== tool.size || actual !== tool.sha256) {
      throw new ToolDigestError(tool, actual, bytes.length !== tool.size ? `${bytes.length >= tool.size + 1 ? 'more than ' + tool.size : bytes.length} bytes` : undefined);
    }
    // Only now does anything touch the disk. The per-user cache lives outside the repo: its directory is created here
    // (the WRITE_ALLOWLIST entry for this file), the JAR goes in with the atomic, contained writer.
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    await writeFileSafe(cacheDir, tool.file, bytes);
    results.push({ tool, path: join(cacheDir, tool.file), status: 'downloaded' });
  }
  return results;
}

/** The bundled rules JAR for an engine, verified against `native-dist/manifest.json` (NativeIntegrityError on a mismatch). */
export function rulesJarPath(engine: Engine, pkgRoot?: string): Promise<string> {
  return verifiedNativePath(`native-dist/android/izzy-ds-detekt-rules-${engine}.jar`, pkgRoot);
}
