import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANDROID_EXTERNAL_TOOLS, toolsFor, type ExternalTool } from '../../src/adapters/android/tools.js';
import { sha256 } from '../../src/core/safe-fs.js';
import { registerToolsCommand } from '../../src/cli/commands/tools.js';
import { buildProgram } from '../../src/cli/program.js';

let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'izzy-cli-tools-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function harness(fetchImpl: typeof fetch, pins?: readonly ExternalTool[]) {
  const out: string[] = [];
  const program = new Command('izzy-ds').exitOverride();
  registerToolsCommand(program, { fetchImpl, env: { IZZY_DS_CACHE_DIR: join(tmp, 'cache') }, write: (s) => out.push(s), pins });
  return { program, out };
}

describe('izzy-ds tools fetch', () => {
  it('is registered on the real program', () => {
    expect(buildProgram().commands.map((c) => c.name())).toContain('tools');
  });

  it('refuses ios, naming the supported platforms', async () => {
    const { program } = harness((async () => new Response('x')) as typeof fetch);
    await expect(program.parseAsync(['tools', 'fetch', 'ios'], { from: 'user' })).rejects.toThrow(/android/);
  });

  it('android without a config: two lines (no optional packs), with the fake fetch', async () => {
    // Test input: copies of the pins patched to the digest and size of fake bytes.
    const BYTES = new TextEncoder().encode('test input bytes');
    const pins = ANDROID_EXTERNAL_TOOLS.map((t) => ({ ...t, sha256: sha256(BYTES), size: BYTES.length }));
    const { program, out } = harness((async () => new Response(BYTES)) as typeof fetch, pins);
    await program.parseAsync(['tools', 'fetch', 'android', '--root', tmp], { from: 'user' });
    const lines = out.join('').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(new RegExp(`^detekt-cli v1 1\\.23\\.8 downloaded \\S+detekt-cli-1\\.23\\.8-all\\.jar ${sha256(BYTES)}$`));
    expect(lines[1]).toContain('detekt-cli v2 2.0.0-alpha.6 downloaded');
    expect(process.exitCode ?? 0).toBe(0);
  });

  it('a digest mismatch fails naming the URL and both digests, and prints nothing', async () => {
    const urls: string[] = [];
    const { program, out } = harness((async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response(new Uint8Array(3));
    }) as typeof fetch);
    await expect(program.parseAsync(['tools', 'fetch', 'android', '--root', tmp], { from: 'user' })).rejects.toThrow(
      new RegExp(`${ANDROID_EXTERNAL_TOOLS[0]!.url}.*${ANDROID_EXTERNAL_TOOLS[0]!.sha256}`, 's'),
    );
    expect(out).toEqual([]);
    expect(urls).toEqual([toolsFor(null, false)[0]!.url]); // stops at the first failure
  });
});
