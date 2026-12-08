import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANDROID_EXTERNAL_TOOLS, type ExternalTool } from '../../src/adapters/android/tools.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { buildProgram } from '../../src/cli/program.js';
import { runCli } from '../../src/cli/run.js';
import { tempDir } from '../helpers/temp.js';

let tmp: string;
let savedExitCode: typeof process.exitCode;
beforeEach(() => {
  tmp = tempDir('izzy-cli-tools-');
  savedExitCode = process.exitCode;
  process.exitCode = undefined;
});
afterEach(() => {
  process.exitCode = savedExitCode;
});

// Test input: copies of the pins patched to the digest and size of fake bytes.
const BYTES = new TextEncoder().encode('test input bytes');
const PINS: ExternalTool[] = ANDROID_EXTERNAL_TOOLS.map((t) => ({ ...t, sha256: sha256(BYTES), size: BYTES.length }));
const ok = (async () => new Response(BYTES)) as typeof fetch;

// The real command tree (buildProgram) with an injected transport, run the way index.ts runs it, from `cwd`.
async function cli(args: string[], opts: { cwd: string; fetchImpl?: typeof fetch; pins?: readonly ExternalTool[] }) {
  const out: string[] = [];
  const err: string[] = [];
  const program = buildProgram({
    tools: { fetchImpl: opts.fetchImpl ?? ok, env: { IZZY_DS_CACHE_DIR: join(tmp, 'cache') }, write: (s) => out.push(s), pins: opts.pins ?? PINS, cwd: opts.cwd },
  });
  const code = await runCli(program, ['node', 'izzy-ds', ...args], (s) => err.push(s));
  return { code, lines: out.join('').trimEnd().split('\n').filter((l) => l !== ''), err: err.join('') };
}

// A project whose config passes loadConfig, with or without the android platform.
function project(android: { composeRules: boolean } | null): string {
  const root = join(tmp, 'project');
  mkdirSync(join(root, '.izzy-ds'), { recursive: true });
  const config = {
    version: 1,
    role: 'home',
    prefix: 'izzy',
    sourceLocale: 'en',
    locales: ['en'],
    a11yLevel: 'AA',
    core: { level: 'strict' },
    ...(android ? { platforms: { android: { level: 'strict', options: android } }, outputs: ['android'] } : {}),
  };
  writeFileSync(join(root, '.izzy-ds', 'config.json'), JSON.stringify(config));
  return root;
}
const elsewhere = (): string => {
  const dir = join(tmp, 'elsewhere');
  mkdirSync(dir, { recursive: true });
  return dir;
};

describe('izzy-ds tools fetch (real program tree)', () => {
  it('is registered on the real program', () => {
    expect(buildProgram().commands.map((c) => c.name())).toContain('tools');
  });

  it('refuses ios with exit code 2, naming the supported platforms', async () => {
    const r = await cli(['tools', 'fetch', 'ios'], { cwd: elsewhere() });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/supported platforms: android/);
  });

  it('the global --root is read in either position, from another folder (A01)', async () => {
    const root = project({ composeRules: true });
    for (const args of [
      ['--root', root, 'tools', 'fetch', 'android'],
      ['tools', 'fetch', 'android', '--root', root],
    ]) {
      const r = await cli(args, { cwd: elsewhere() });
      expect(r.code, args.join(' ')).toBe(0);
      expect(r.lines[0]).toBe(`config: ${join(root, '.izzy-ds', 'config.json')} (android; optional packs on)`);
      expect(r.lines.slice(1)).toHaveLength(6);
    }
  });

  it('with no config: the required tools, and the output says so', async () => {
    const r = await cli(['tools', 'fetch', 'android'], { cwd: elsewhere() });
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe('config: none found; required tools only');
    expect(r.lines.slice(1)).toHaveLength(2);
    expect(r.lines[1]).toMatch(new RegExp(`^detekt-cli v1 1\\.23\\.8 downloaded \\S+detekt-cli-1\\.23\\.8-all\\.jar ${sha256(BYTES)}$`));
    expect(r.lines[2]).toContain('detekt-cli v2 2.0.0-alpha.6 downloaded');
  });

  it('a config with no android platform: the required tools, and the output says so; --all fetches every tool', async () => {
    const root = project(null);
    const r = await cli(['--root', root, 'tools', 'fetch', 'android'], { cwd: elsewhere() });
    expect(r.code).toBe(0);
    expect(r.lines[0]).toBe(`config: ${join(root, '.izzy-ds', 'config.json')} has no android platform; required tools only`);
    expect(r.lines.slice(1)).toHaveLength(2);
    const all = await cli(['--root', root, 'tools', 'fetch', 'android', '--all'], { cwd: elsewhere() });
    expect(all.lines[0]).toMatch(/\(--all: every tool\)$/);
    expect(all.lines.slice(1)).toHaveLength(6);
  });

  it('the project is found from a folder inside it when no --root is given', async () => {
    const root = project({ composeRules: false });
    const inside = join(root, 'app', 'src');
    mkdirSync(inside, { recursive: true });
    const r = await cli(['tools', 'fetch', 'android'], { cwd: inside });
    expect(r.lines[0]).toBe(`config: ${join(realpathSync.native(root), '.izzy-ds', 'config.json')} (android; optional packs off)`); // found by its real path
  });

  it('a later failure exits 2 after the earlier tool was reported (A13)', async () => {
    const urls: string[] = [];
    const second = PINS[1]!;
    const fetchImpl = (async (u: string | URL | Request) => {
      urls.push(String(u));
      if (String(u) === second.url) throw new TypeError('fetch failed');
      return new Response(BYTES);
    }) as typeof fetch;
    const r = await cli(['tools', 'fetch', 'android'], { cwd: elsewhere(), fetchImpl });
    expect(r.code).toBe(2);
    expect(r.lines).toHaveLength(2); // the config line, then the first tool as it succeeded
    expect(r.lines[1]).toContain('detekt-cli v1 1.23.8 downloaded');
    expect(r.err).toContain(second.url);
    expect(r.err).toContain(`expected ${second.sha256}`);
    expect(r.err).toContain('actual digest unavailable');
  });

  it('a digest mismatch exits 2, naming the URL and both digests, and reports no tool', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response(new Uint8Array(BYTES.length));
    }) as typeof fetch;
    const r = await cli(['tools', 'fetch', 'android'], { cwd: elsewhere(), fetchImpl, pins: ANDROID_EXTERNAL_TOOLS });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(new RegExp(`${ANDROID_EXTERNAL_TOOLS[0]!.url}.*${ANDROID_EXTERNAL_TOOLS[0]!.sha256}`, 's'));
    expect(r.lines).toHaveLength(1); // the config line only
    expect(urls).toEqual([ANDROID_EXTERNAL_TOOLS[0]!.url]); // stops at the first failure
  });
});
