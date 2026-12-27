// PR #56 review round 1 (Z05-Z08): the walk that names the files a web graph can't follow. Every source and tsconfig
// below is a test input written for this file.
import { symlinkSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebOptions } from '../../../src/adapters/web/options.js';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { tempDir } from '../../helpers/temp.js';
import { limit } from '../../helpers/limits.js';

// counters on the comparator every closure is sorted with, and on every contained read
const calls = vi.hoisted(() => ({ compare: 0, reads: [] as string[] }));
vi.mock('../../../src/core/order.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/order.js')>();
  return { ...real, byCodePoint: (a: string, b: string) => { calls.compare++; return real.byCodePoint(a, b); } };
});
vi.mock('../../../src/core/safe-fs.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/safe-fs.js')>();
  return { ...real, readTextSafe: (root: string, rel: string, ...rest: unknown[]) => { calls.reads.push(rel); return (real.readTextSafe as (...a: unknown[]) => Promise<string>)(root, rel, ...rest); } };
});
const { webDependencies } = await import('../../../src/adapters/web/graph.js');

let root: string;
const ctxOf = (r: string) => ({ root: r, config: { packageDir: '.' } }) as unknown as AdapterContext<WebOptions>; // test input: the graph reads only root and packageDir
const write = async (r: string, rel: string, text: string) => {
  await mkdir(path.dirname(path.join(r, rel)), { recursive: true });
  await writeFile(path.join(r, rel), text);
};
const report = async (r: string, files: string[]) => {
  const named: string[] = [];
  const deps = await webDependencies(ctxOf(r), files, (file) => named.push(file));
  return { deps, named };
};

beforeAll(() => {
  root = tempDir('izzy-web-walk-');
});
beforeEach(() => {
  calls.compare = 0;
  calls.reads = [];
});

describe('Z05: after the first unresolved file, the walk is linear', () => {
  it('a chain of 400 files after it sorts no closure', async () => {
    const N = 400;
    await write(root, 'src/chain/bad.ts', 'const m = await import(name);\n');
    for (let i = 0; i < N; i++) await write(root, `src/chain/c${i}.ts`, i + 1 < N ? `import n from './c${i + 1}';\n` : 'export default 1;\n');
    const files = ['src/chain/bad.ts', ...Array.from({ length: N }, (_, i) => `src/chain/c${i}.ts`)];
    expect(await report(root, files)).toEqual({ deps: null, named: ['src/chain/bad.ts'] });
    expect(calls.compare).toBeLessThan(10 * N); // the old walk sorted every suffix closure: about N^2/2 * log N comparisons
  }, limit(30_000)); // 400 files written: slow under load, and the bound is a count, not a time
  it('a file whose reader threw is read once, however many files import it, after an unresolved one', async () => {
    await write(root, 'src/thrown/s.svelte', '<script>\nlet a = 1;\n</script>\n'); // this temp project has no svelte
    for (let i = 0; i < 5; i++) await write(root, `src/thrown/u${i}.ts`, "import s from './s.svelte';\n");
    await expect(report(root, ['src/chain/bad.ts', 'src/thrown/u0.ts', 'src/thrown/u1.ts', 'src/thrown/u2.ts', 'src/thrown/u3.ts', 'src/thrown/u4.ts'])).rejects.toThrow(/svelte is not installed/);
    expect(calls.reads.filter((r) => r === 'src/thrown/s.svelte')).toHaveLength(1);
  });
});

describe('Z06: a reader that threw and an unresolved file give the same answer in either order', () => {
  it.each([
    ['the unresolved file first', ['src/order/bad.astro', 'src/order/s.svelte']],
    ['the throwing file first', ['src/order/s.svelte', 'src/order/bad.astro']],
  ])('%s', async (_, files) => {
    await write(root, 'src/order/bad.astro', "---\nconst m = await import(name);\n---\n<p>test input</p>\n");
    await write(root, 'src/order/s.svelte', '<script>\nlet a = 1;\n</script>\n');
    const named: string[] = [];
    const run = webDependencies(ctxOf(root), files, (file) => named.push(file));
    await expect(run).rejects.toThrow(/^src\/order\/s\.svelte: svelte is not installed/);
    expect(named).toEqual(['src/order/bad.astro']);
  });
  it('without a callback, too', async () => {
    for (const files of [['src/order/bad.astro', 'src/order/s.svelte'], ['src/order/s.svelte', 'src/order/bad.astro']]) {
      await expect(webDependencies(ctxOf(root), files)).rejects.toThrow(/^src\/order\/s\.svelte: svelte is not installed/);
    }
  });
});

describe('Z07: a baseUrl outside the repository is never listed', () => {
  it('a sibling folder: the bare import is unresolved', async () => {
    const parent = tempDir('izzy-web-baseurl-');
    const repo = path.join(parent, 'repo');
    await write(parent, 'outside/other/x.ts', 'export default 1;\n');
    await write(repo, 'tsconfig.json', '{ "compilerOptions": { "baseUrl": "../outside" } }\n');
    await write(repo, 'src/a.ts', "import x from 'missing-pkg';\n");
    expect(await report(repo, ['src/a.ts'])).toEqual({ deps: null, named: ['src/a.ts'] });
  });
  it('a symlink to outside: unresolved', async () => {
    const parent = tempDir('izzy-web-baseurl-link-');
    const repo = path.join(parent, 'repo');
    await write(parent, 'outside/other/x.ts', 'export default 1;\n');
    await write(repo, 'tsconfig.json', '{ "compilerOptions": { "baseUrl": "lib" } }\n');
    symlinkSync(path.join(parent, 'outside'), path.join(repo, 'lib'), 'dir');
    await write(repo, 'src/a.ts', "import x from 'missing-pkg';\n");
    expect(await report(repo, ['src/a.ts'])).toEqual({ deps: null, named: ['src/a.ts'] });
  });
  it('a baseUrl inside the repository that holds no such name: a missing package, resolved', async () => {
    const repo = tempDir('izzy-web-baseurl-in-');
    await write(repo, 'tsconfig.json', '{ "compilerOptions": { "baseUrl": "." } }\n');
    await write(repo, 'src/a.ts', "import x from 'missing-pkg';\n");
    expect(await report(repo, ['src/a.ts'])).toEqual({ deps: { 'src/a.ts': [] }, named: [] });
  });
});

describe('Z08: an unresolved file still leads the naming walk to what it imports statically', () => {
  it('a computed import beside a static import of a malformed helper: both are named', async () => {
    await write(root, 'lib/helper.ts', 'const = ;\n'); // outside the files the call is given
    await write(root, 'src/z08/page.ts', "import h from '../../lib/helper';\nconst m = await import(name);\n");
    expect(await report(root, ['src/z08/page.ts'])).toEqual({ deps: null, named: ['lib/helper.ts', 'src/z08/page.ts'] });
  });
});

describe('Y10: what a reader threw reaches the caller as it was', () => {
  it('one parser failure: the original error object, its class kept, its message led by the file', async () => {
    await write(root, 'src/y10/s.svelte', '<script>\nlet a = 1;\n</script>\n'); // this temp project has no svelte
    const err = await webDependencies(ctxOf(root), ['src/y10/s.svelte']).catch((e: unknown) => e);
    const { ToolMissingError } = await import('../../../src/adapters/web/tools.js');
    expect(err).toBeInstanceOf(ToolMissingError);
    expect((err as Error).message).toMatch(/^src\/y10\/s\.svelte: svelte is not installed/);
    expect((err as Error & { cause?: unknown }).cause).toBeUndefined();
  });
  it('one read failure: the original UnsafePathError, message unchanged', async () => {
    const parent = tempDir('izzy-web-y10-');
    const repo = path.join(parent, 'repo');
    await write(parent, 'outside/x.ts', 'export default 1;\n');
    await write(repo, 'src/a.ts', "import x from './link';\n");
    symlinkSync(path.join(parent, 'outside', 'x.ts'), path.join(repo, 'src', 'link.ts'));
    const { UnsafePathError } = await import('../../../src/core/safe-fs.js');
    const err = await webDependencies(ctxOf(repo), ['src/link.ts']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnsafePathError);
    expect((err as Error).message).not.toMatch(/^src\/link\.ts: /);
  });
  it('several failures: an AggregateError holding each original, named by file in its message', async () => {
    await write(root, 'src/y10/t.svelte', '<script>\nlet b = 1;\n</script>\n');
    const err = await webDependencies(ctxOf(root), ['src/y10/t.svelte', 'src/y10/s.svelte']).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AggregateError);
    expect((err as AggregateError).message).toMatch(/^2 files could not be read: src\/y10\/s\.svelte: svelte is not installed.*; src\/y10\/t\.svelte: svelte is not installed/);
    const { ToolMissingError } = await import('../../../src/adapters/web/tools.js');
    expect((err as AggregateError).errors).toHaveLength(2);
    for (const e of (err as AggregateError).errors) expect(e).toBeInstanceOf(ToolMissingError);
  });
});
