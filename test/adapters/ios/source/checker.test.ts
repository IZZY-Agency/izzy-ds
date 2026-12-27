import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { checkerRequestSchema, checkerResponseSchema, spawnChecker } from '../../../../src/adapters/ios/source/checker.js';
import { iosTokenUsage } from '../../../../src/adapters/ios/source/token-usage.js';
import { IosToolError } from '../../../../src/adapters/ios/toolchain.js';
import { formsAreOne } from '../../../support/unicode.js';
import { checkerAnswer, ctx, deps, isChecker, repo, tools } from './support.js';

const CONTRACT = 'native/ios/IzzyDSSwiftCheck/Tests/IzzyDSSwiftCheckCoreTests/Fixtures/contract';

describe('the checker contract', () => {
  it('checkerResponseSchema parses the contract response, and checkerRequestSchema the request', () => {
    const response = JSON.parse(readFileSync(`${CONTRACT}/response.json`, 'utf8')) as unknown;
    const parsed = checkerResponseSchema.parse(response);
    expect(parsed.findings.length).toBeGreaterThan(0);
    expect(parsed.findings.some((f) => f.suppression?.reason !== undefined)).toBe(true);
    expect(parsed.gallery.length).toBeGreaterThan(0);
    expect(checkerRequestSchema.parse(JSON.parse(readFileSync(`${CONTRACT}/request.json`, 'utf8')))).toMatchObject({ version: 1 });
  });

  it('both schemas are strict', () => {
    const response = JSON.parse(readFileSync(`${CONTRACT}/response.json`, 'utf8')) as Record<string, unknown>;
    expect(checkerResponseSchema.safeParse({ ...response, extra: 1 }).success).toBe(false);
    const request = JSON.parse(readFileSync(`${CONTRACT}/request.json`, 'utf8')) as Record<string, unknown>;
    expect(checkerRequestSchema.safeParse({ ...request, extra: 1 }).success).toBe(false);
    expect(checkerRequestSchema.safeParse({ ...request, files: ['../x.swift'] }).success).toBe(false);
  });
});

describe('spawnChecker', () => {
  it('sends the input on stdin, with the subcommand first, and parses stdout', async () => {
    const root = await repo({});
    const { exec, calls } = tools({ checker: () => ({ stdout: '{"ok":true}' }) });
    expect(await spawnChecker('scan', ['--root', root], deps(exec), root, 'test input')).toEqual({ ok: true });
    expect(calls[0]!.args).toEqual(['scan', '--root', root]);
    expect(calls[0]!.opts.input).toBe('test input');
  });

  it('cleans the stderr line before it cuts it, so that no part of the home folder is left at the cut (test input)', async () => {
    const root = await repo({});
    const { exec } = tools({ checker: () => ({ code: 2, stderr: `${'x'.repeat(1990)} /Users/test-input/y\n` }) });
    const d = deps(exec);
    const err = await spawnChecker('check', [], { ...d, env: { ...d.env, HOME: '/Users/test-input' } }, root).catch((e: unknown) => e);
    expect((err as IosToolError).message).toContain('~/y');
    expect((err as IosToolError).message).not.toContain('/Users/');
  });

  it('turns exit 2 into IosToolError(checker) with the first stderr line', async () => {
    const root = await repo({});
    const { exec } = tools({ checker: () => ({ code: 2, stderr: '\nizzy-ds-swift-check: usage\nmore\n' }) });
    const err = await spawnChecker('check', [], deps(exec), root).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosToolError);
    expect((err as IosToolError).tool).toBe('checker');
    expect((err as IosToolError).message).toBe('the Swift checker exited 2: izzy-ds-swift-check: usage');
  });
});

describe('iosTokenUsage', () => {
  it("maps 'Color.ds.textDefault' to 'color.text.default' and drops 'Color.ds.typo'", async () => {
    const root = await repo({ 'ios/App/A.swift': '// test input\n', 'ios/App/B.swift': '// test input\n' });
    const { exec, calls } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.map((f) => [f, ['Color.ds.textDefault', 'Color.ds.typo']])) })) });
    const usage = await iosTokenUsage(ctx(root), ['ios/App/A.swift', 'web/x.css'], deps(exec));
    expect(usage).toEqual({ 'ios/App/A.swift': ['color.text.default'] });
    const req = JSON.parse(calls.find(isChecker)!.opts.input!) as { files: string[]; contextFiles: string[] };
    expect(req.files).toEqual(['ios/App/A.swift']);
    expect(req.contextFiles).toEqual(['ios/App/A.swift', 'ios/App/B.swift']);
  });

  // issue #277: a spec names its file in one Unicode form, the disk lists the other
  it.runIf(formsAreOne())('answers under the name it was asked for, and gives the checker the one the disk lists', async () => {
    const [disk, typed] = ['ios/App/E\u0301cran.swift', 'ios/App/\u00c9cran.swift'];
    const root = await repo({ [disk]: '// test input\n' });
    const { exec, calls } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.map((f) => [f, ['Color.ds.textDefault']])) })) });
    expect(await iosTokenUsage(ctx(root), [typed], deps(exec))).toEqual({ [typed]: ['color.text.default'] });
    expect((JSON.parse(calls.find(isChecker)!.opts.input!) as { files: string[] }).files).toEqual([disk]);
  });

  it('looks through the source files once, however many files it is asked for', async () => {
    const files = Array.from({ length: 150 }, (_, i) => `ios/App/F${i}.swift`); // test inputs
    const root = await repo(Object.fromEntries(files.map((f) => [f, ''])));
    const { exec } = tools({ checker: checkerAnswer((req) => ({ usage: Object.fromEntries(req.files.map((f) => [f, ['Color.ds.textDefault']])) })) });
    const has = vi.spyOn(Set.prototype, 'has');
    try {
      const count = async (asked: string[]) => {
        has.mockClear();
        expect(Object.keys(await iosTokenUsage(ctx(root), asked, deps(exec)))).toHaveLength(asked.length);
        return has.mock.calls.length;
      };
      const forOne = await count(files.slice(0, 1));
      expect((await count(files)) - forOne).toBeLessThan(files.length * 10); // not one look at each file for each asked for
    } finally {
      has.mockRestore();
    }
  });

  it('spawns nothing for files outside the source set, and refuses off macOS', async () => {
    const root = await repo({ 'ios/App/A.swift': '// test input\n' });
    const { exec, calls } = tools();
    expect(await iosTokenUsage(ctx(root), ['web/x.css'], deps(exec))).toEqual({});
    await expect(iosTokenUsage(ctx(root), ['ios/App/A.swift'], deps(exec, { os: 'linux' }))).rejects.toBeInstanceOf(IosToolError);
    expect(calls).toEqual([]);
  });
});
