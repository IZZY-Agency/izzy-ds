import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tempDir } from '../../helpers/temp.js';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadCompat } from '../../../src/core/compat.js';
import { NativeIntegrityError } from '../../../src/core/native.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import {
  ANDROID_EXTERNAL_TOOLS,
  fetchAndroidTools,
  rulesJarPath,
  ToolDigestError,
  ToolDownloadError,
  toolCacheDir,
  toolsFor,
  verifiedToolPath,
  type ExternalTool,
} from '../../../src/adapters/android/tools.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';

let tmp: string;
beforeEach(() => {
  tmp = tempDir('izzy-tools-');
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

  // compose-rules 0.4.25 to 0.4.28 compile their rules with Kotlin 2.2 and crash detekt 1.23.8, whose bundled Kotlin
  // 2.0.21 stdlib lacks kotlin.coroutines.jvm.internal.SpillingKt; 0.4.24 (Kotlin 2.1.20) is the newest that runs.
  // Digests from the downloaded bytes, whose SHA-1 and MD5 equal Maven Central's published .sha1/.md5 (it publishes no
  // .sha256 for these artifacts). Evidence: the Task 8 ledger, evidence/compose-rules.
  it('pins compose-rules 0.4.24 for detekt 1.23.8 and 0.6.8 for 2.0.0-alpha.6, and compat.json says the same', async () => {
    const pack = (id: string, engine: string) => ANDROID_EXTERNAL_TOOLS.find((t) => t.id === id && t.engine === engine)!;
    expect(pack('compose-rules-detekt', 'v1')).toMatchObject({
      version: '0.4.24',
      url: 'https://repo1.maven.org/maven2/io/nlopez/compose/rules/detekt/0.4.24/detekt-0.4.24.jar',
      size: 66381,
      sha256: 'sha256:366ef67f862d411437ddfa624e0e9b86e58357bc6c0185eca786e38023aeb313',
    });
    expect(pack('compose-rules-common-detekt', 'v1')).toMatchObject({
      version: '0.4.24',
      url: 'https://repo1.maven.org/maven2/io/nlopez/compose/rules/common-detekt/0.4.24/common-detekt-0.4.24.jar',
      size: 341184,
      sha256: 'sha256:1212834e9ae6b530a5f4e960b24f27a52f42fcde1d86fe670d8e8b302025c73e',
    });
    const compat = (await loadCompat()).tools;
    expect(compat['compose-rules']).toBe(pack('compose-rules-detekt', 'v1').version);
    expect(compat['compose-rules-2']).toBe(pack('compose-rules-detekt', 'v2').version);
    expect(compat['detekt']).toBe(pack('detekt-cli', 'v1').version);
    expect(compat['detekt-2']).toBe(pack('detekt-cli', 'v2').version);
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
    expect(readdirSync(join(tmp, 'tools'))).toEqual([]); // only the checked, empty cache folder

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
    expect(readdirSync(join(tmp, 'tools'))).toEqual([]);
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
    expect(readdirSync(join(tmp, 'tools'))).toEqual([]);
  });

  it('removes the kit\'s own temp files older than an hour, keeps fresh ones and everything else', async () => {
    const dir = join(tmp, 'tools');
    mkdirSync(dir, { recursive: true });
    const old = join(dir, '.izzy-tmp-0123456789abcdef');
    const fresh = join(dir, '.izzy-tmp-fedcba9876543210');
    const lookalike = join(dir, '.izzy-tmp-aaaa'); // not writeFileSafe's name: someone else's
    const other = join(dir, 'unrelated.jar');
    for (const f of [old, fresh, lookalike, other]) writeFileSync(f, 'x');
    const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000);
    for (const f of [old, lookalike, other]) utimesSync(f, twoHoursAgo, twoHoursAgo);
    await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES) });
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(lookalike)).toBe(true);
    expect(existsSync(other)).toBe(true);
  });
});

// A stream of test-input chunks; `cancelled` counts the cancels the reader sends.
function streamed(chunks: Uint8Array[], failAfter?: number): { body: ReadableStream<Uint8Array>; cancelled: () => number } {
  let n = 0;
  let cancels = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (failAfter !== undefined && n === failAfter) return c.error(new Error('connection reset'));
      const next = chunks[n++];
      if (next === undefined) c.close();
      else c.enqueue(next);
    },
    cancel() {
      cancels++;
    },
  });
  return { body, cancelled: () => cancels };
}

describe('A12 the capped reader', () => {
  it('an oversized chunk is refused as oversized with no digest, and the body is cancelled', async () => {
    const s = streamed([new Uint8Array(BYTES.length + 100), new Uint8Array(10), new Uint8Array(10)]); // more to come: still open
    const err = await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: (async () => new Response(s.body)) as typeof fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolDigestError);
    expect((err as ToolDigestError).actual).toBeNull();
    expect((err as Error).message).toMatch(new RegExp(`got no digest, more than ${BYTES.length} bytes`));
    expect(s.cancelled()).toBe(1);
    expect(readdirSync(join(tmp, 'tools'))).toEqual([]);
  });

  it('an exact body split over chunks passes; one byte more in a later chunk is oversized', async () => {
    const half = BYTES.length >> 1;
    const ok = streamed([BYTES.slice(0, half), BYTES.slice(half)]);
    expect((await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: (async () => new Response(ok.body)) as typeof fetch }))[0]?.status).toBe('downloaded');
    rmSync(join(tmp, 'tools', FAKE.file));
    const over = streamed([BYTES, new Uint8Array(1)]);
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: (async () => new Response(over.body)) as typeof fetch })).rejects.toBeInstanceOf(ToolDigestError);
  });

  it('a stream that fails partway names the URL and the expected digest, and writes nothing', async () => {
    const s = streamed([BYTES.slice(0, 4), BYTES.slice(4)], 1);
    const err = await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: (async () => new Response(s.body)) as typeof fetch }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ToolDownloadError);
    expect((err as Error).message).toContain(FAKE.url);
    expect((err as Error).message).toContain(FAKE.sha256);
    expect((err as Error).message).toContain('connection reset');
    expect(readdirSync(join(tmp, 'tools'))).toEqual([]);
  });

  it('the redirect limit: six requests, then an error; every abandoned body is cancelled', async () => {
    const bodies: ReturnType<typeof streamed>[] = [];
    const loop = (async () => {
      const s = streamed([new Uint8Array(3)]);
      bodies.push(s);
      return new Response(s.body, { status: 302, headers: { location: 'https://cdn.example/again' } });
    }) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: loop })).rejects.toThrow(/more than 5 redirects/);
    expect(bodies).toHaveLength(6);
    expect(bodies.map((b) => b.cancelled())).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('a refused status cancels its body', async () => {
    const s = streamed([new Uint8Array(3)]);
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: (async () => new Response(s.body, { status: 503 })) as typeof fetch })).rejects.toThrow(/HTTP 503/);
    expect(s.cancelled()).toBe(1);
  });
});

describe('A13 diagnostics and progress', () => {
  it('a network error names the expected sha256 and says the actual one is unavailable', async () => {
    const boom = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: boom })).rejects.toThrow(
      new RegExp(`${FAKE.url}.*expected ${FAKE.sha256}.*actual digest unavailable`),
    );
  });

  it('reports each tool as it is ready, before a later one fails', async () => {
    const seen: string[] = [];
    const second = { ...FAKE, file: 'second.jar', url: 'https://repo1.maven.org/fake/second.jar' };
    const fetchImpl = (async (u: string | URL | Request) => (String(u) === FAKE.url ? new Response(BYTES) : new Response('no', { status: 404 }))) as typeof fetch;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE, second], fetchImpl, onTool: (r) => seen.push(`${r.tool.file} ${r.status}`) })).rejects.toThrow(/404/);
    expect(seen).toEqual([`${FAKE.file} downloaded`]);
  });
});

describe('A03 the cache folder is checked before use', () => {
  const posixOnly = process.platform === 'win32' ? it.skip : it;

  posixOnly('a cache folder that is a link is refused before anything is read or written through it', async () => {
    const elsewhere = join(tmp, 'elsewhere');
    mkdirSync(elsewhere);
    writeFileSync(join(elsewhere, '.izzy-tmp-0123456789abcdef'), 'x');
    symlinkSync(elsewhere, join(tmp, 'tools'));
    const calls: string[] = [];
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES, calls) })).rejects.toThrow(/symbolic link/);
    await expect(verifiedToolPath(FAKE, env())).rejects.toThrow(/symbolic link/);
    expect(calls).toEqual([]);
    expect(readdirSync(elsewhere)).toEqual(['.izzy-tmp-0123456789abcdef']);
  });

  posixOnly('a cache another uid owns is refused', async () => {
    mkdirSync(join(tmp, 'tools'));
    const uid = process.getuid!() + 1;
    await expect(fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES), identity: { uid } })).rejects.toThrow(/belongs to uid|owned by another user/);
    await expect(verifiedToolPath(FAKE, env(), { uid })).rejects.toThrow(/belongs to uid|owned by another user/);
  });

  posixOnly('a cache the group can write is refused when read, and made private by fetch', async () => {
    const dir = join(tmp, 'tools');
    mkdirSync(dir);
    chmodSync(dir, 0o775);
    await expect(verifiedToolPath(FAKE, env())).rejects.toThrow(/can be written by the group or others/);
    await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES) });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  posixOnly('a new cache is made 0700', async () => {
    await fetchAndroidTools({ env: env(), tools: [FAKE], fetchImpl: okFetch(BYTES) });
    expect(statSync(join(tmp, 'tools')).mode & 0o777).toBe(0o700);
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
