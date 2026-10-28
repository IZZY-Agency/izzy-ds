import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NativeIntegrityError } from '../../../src/core/native.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import {
  ANDROID_EXTERNAL_TOOLS,
  fetchAndroidTools,
  rulesJarPath,
  ToolDigestError,
  toolCacheDir,
  toolsFor,
  verifiedToolPath,
  type ExternalTool,
} from '../../../src/adapters/android/tools.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'izzy-tools-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

// Test input (not a real tool): fake JAR bytes, with a copy of the real v1 detekt-cli entry patched to their digest.
const BYTES = new TextEncoder().encode('not a real jar, a test input');
const v1 = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === 'v1')!;
const FAKE: ExternalTool = { ...v1, sha256: sha256(BYTES), size: BYTES.length, url: 'https://repo1.maven.org/fake/detekt-cli-1.23.8-all.jar' };
const env = () => ({ IZZY_DS_CACHE_DIR: tmp });
const okFetch = (bytes: Uint8Array, calls: string[] = []): typeof fetch =>
  (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(bytes as BodyInit);
  }) as typeof fetch;

describe('pinned list', () => {
  it('has six entries and the v2 detekt-cli pin', () => {
    expect(ANDROID_EXTERNAL_TOOLS).toHaveLength(6);
    const v2 = ANDROID_EXTERNAL_TOOLS.find((t) => t.id === 'detekt-cli' && t.engine === 'v2')!;
    expect(v2.sha256).toBe('sha256:d46ca62ea4d62769b5d5c3ba94d49fa9b80ba11c7dba74ddb6df7fcc2c19c5fd');
    expect(v2.size).toBe(84733979);
    for (const t of ANDROID_EXTERNAL_TOOLS) {
      expect(t.url.startsWith('https://repo1.maven.org/maven2/')).toBe(true);
      expect(t.sha256).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(t.url.endsWith(`/${t.file}`)).toBe(true);
    }
    expect(ANDROID_EXTERNAL_TOOLS.filter((t) => t.optional).map((t) => t.id)).toHaveLength(4);
  });

  it('toolsFor: required only, optional packs when enabled, everything with all', () => {
    expect(toolsFor(null, false)).toHaveLength(2);
    expect(toolsFor(androidOptionsSchema.parse({}), false)).toHaveLength(2);
    expect(toolsFor(androidOptionsSchema.parse({ composeRules: true }), false)).toHaveLength(6);
    expect(toolsFor(null, true)).toHaveLength(6);
  });

  it('toolCacheDir order: IZZY_DS_CACHE_DIR, XDG_CACHE_HOME, home', () => {
    expect(toolCacheDir({ IZZY_DS_CACHE_DIR: '/a', XDG_CACHE_HOME: '/b' })).toBe('/a/tools');
    expect(toolCacheDir({ XDG_CACHE_HOME: '/b' })).toBe('/b/izzy-ds/tools');
    expect(toolCacheDir({})).toMatch(/\.cache[\\/]izzy-ds[\\/]tools$/);
    expect(() => toolCacheDir({ IZZY_DS_CACHE_DIR: 'relative' })).toThrow(/absolute/);
  });
});

describe('verifiedToolPath', () => {
  it('walks missing, size-mismatch, digest-mismatch, ok', async () => {
    const dir = toolCacheDir(env());
    expect(await verifiedToolPath(FAKE, env())).toMatchObject({ problem: 'missing' });
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, FAKE.file), 'short');
    expect(await verifiedToolPath(FAKE, env())).toMatchObject({ problem: 'size-mismatch' });
    writeFileSync(join(dir, FAKE.file), new Uint8Array(BYTES.length).fill(1));
    const bad = await verifiedToolPath(FAKE, env());
    expect(bad).toMatchObject({ problem: 'digest-mismatch', expected: FAKE.sha256 });
    writeFileSync(join(dir, FAKE.file), BYTES);
    expect(await verifiedToolPath(FAKE, env())).toEqual({ path: join(dir, FAKE.file) });
  });
});

describe('fetchAndroidTools', () => {
  it('downloads, then reports cached without fetching', async () => {
    const calls: string[] = [];
    const first = await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES, calls) });
    expect(first).toEqual([{ tool: FAKE, path: join(tmp, 'tools', 'detekt-cli-1.23.8-all.jar'), status: 'downloaded' }]);
    expect(readFileSync(first[0]!.path)).toEqual(Buffer.from(BYTES));
    const second = await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES, calls) });
    expect(second[0]!.status).toBe('cached');
    expect(calls).toEqual([FAKE.url]);
    expect(readdirSync(join(tmp, 'tools'))).toEqual([FAKE.file]); // no temp files left
  });

  it('wrong bytes: ToolDigestError, nothing new written, an existing file untouched', async () => {
    await expect(
      fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(new Uint8Array(BYTES.length).fill(7)) }),
    ).rejects.toSatisfy((e) => e instanceof ToolDigestError && e.message.includes(FAKE.url) && e.message.includes(FAKE.sha256));
    expect(() => readdirSync(join(tmp, 'tools'))).toThrow(); // not even the directory

    const dir = join(tmp, 'tools');
    mkdirSync(dir, { recursive: true });
    const old = new Uint8Array(BYTES.length).fill(9);
    writeFileSync(join(dir, FAKE.file), old);
    await expect(
      fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(new Uint8Array(BYTES.length).fill(7)) }),
    ).rejects.toBeInstanceOf(ToolDigestError);
    expect(readFileSync(join(dir, FAKE.file))).toEqual(Buffer.from(old));
    expect(readdirSync(dir)).toEqual([FAKE.file]);
  });

  it('wrong length: rejects before writing', async () => {
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(new Uint8Array(BYTES.length + 5)) })).rejects.toBeInstanceOf(
      ToolDigestError,
    );
  });

  it('refuses an http:// pin, and an http:// redirect target', async () => {
    await expect(
      fetchAndroidTools({ env: env(), tools: [{ ...FAKE, url: 'http://repo1.maven.org/x.jar' }], fetchImpl: okFetch(BYTES) }),
    ).rejects.toThrow(/https/);
    const redirect = (async () => new Response(null, { status: 302, headers: { location: 'http://evil.example/x.jar' } })) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: redirect })).rejects.toThrow(/https/);
    expect(() => readdirSync(join(tmp, 'tools'))).toThrow();
  });

  it('follows an https redirect, and refuses a final response URL that is not https', async () => {
    const seen: string[] = [];
    const hop = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push(String(input));
      expect(init?.redirect).toBe('manual');
      return String(input) === FAKE.url
        ? new Response(null, { status: 301, headers: { location: 'https://cdn.example/jar' } })
        : new Response(BYTES);
    }) as typeof fetch;
    const r = await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: hop });
    expect(r[0]!.status).toBe('downloaded');
    expect(seen).toEqual([FAKE.url, 'https://cdn.example/jar']);

    const plain = new Response(BYTES);
    Object.defineProperty(plain, 'url', { value: 'http://cdn.example/jar' });
    await expect(
      fetchAndroidTools({ env: { IZZY_DS_CACHE_DIR: join(tmp, 'other') }, tools: [FAKE], fetchImpl: (async () => plain) as typeof fetch }),
    ).rejects.toThrow(/https/);
  });

  it('a network error and an HTTP error name the URL', async () => {
    const boom = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: boom })).rejects.toThrow(FAKE.url);
    const nf = (async () => new Response('no', { status: 404 })) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: nf })).rejects.toThrow(/404.*detekt-cli|detekt-cli.*404/s);
  });
});

describe('fetch hardening', () => {
  it('a response without a body reader is refused, naming the URL', async () => {
    const noBody = (async () => new Response(null, { status: 200 })) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: noBody })).rejects.toThrow(new RegExp(`${FAKE.url}.*no readable body`));
    expect(() => readdirSync(join(tmp, 'tools'))).toThrow();
  });

  it('removes .izzy-tmp-* files older than an hour, keeps fresh ones and everything else', async () => {
    const dir = join(tmp, 'tools');
    mkdirSync(dir, { recursive: true });
    const old = join(dir, '.izzy-tmp-aaaa');
    const fresh = join(dir, '.izzy-tmp-bbbb');
    const other = join(dir, 'unrelated.jar');
    for (const f of [old, fresh, other]) writeFileSync(f, 'x');
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
    utimesSync(old, twoHoursAgo, twoHoursAgo);
    utimesSync(other, twoHoursAgo, twoHoursAgo);
    await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES) });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });
});

describe('rulesJarPath', () => {
  const make = (bytes: Uint8Array) => {
    const pkg = join(tmp, 'pkg');
    mkdirSync(join(pkg, 'native-dist', 'android'), { recursive: true });
    const rel = 'native-dist/android/izzy-ds-detekt-rules-v1.jar';
    writeFileSync(join(pkg, rel), bytes);
    writeFileSync(join(pkg, 'native-dist', 'manifest.json'), JSON.stringify({ version: 1, files: { [rel]: sha256(BYTES) } }));
    return { pkg, rel };
  };
  it('returns the absolute path when the digest matches', async () => {
    const { pkg, rel } = make(BYTES);
    expect(await rulesJarPath('v1', pkg)).toBe(join(readlinkReal(pkg), rel));
  });
  it('rejects with NativeIntegrityError naming the JAR after a flipped byte', async () => {
    const flipped = Uint8Array.from(BYTES);
    flipped[0] = flipped[0]! ^ 1;
    const { pkg } = make(flipped);
    await expect(rulesJarPath('v1', pkg)).rejects.toSatisfy(
      (e) => e instanceof NativeIntegrityError && e.message.includes('izzy-ds-detekt-rules-v1.jar'),
    );
  });
});

import { realpathSync } from 'node:fs';
function readlinkReal(p: string): string {
  return realpathSync.native(p);
}
