// Issue #294: the walker rules out a folder that only a glob for a kind the caller does not read reaches. Which kinds a source walk
// reads is said once, by its filter (keepEndings): the filter takes nothing else, and a plain function in its place has no
// endings, so each folder would count again. Held here: each platform's walk has such a filter. The paths are test inputs.
import { describe, expect, it, vi } from 'vitest';
import { androidLinkUnits } from '../../src/adapters/android/source.js';
import { catalogFiles } from '../../src/adapters/ios/catalog/gate.js';
import { iosSourceFiles } from '../../src/adapters/ios/source/files.js';
import { kindsOf, SOURCE_ENDINGS } from '../../src/adapters/web/project.js';
import { wholeSourceFiles } from '../../src/adapters/web/source/files.js';
import { parseConfig } from '../../src/core/config.js';
import type { WalkOptions } from '../../src/core/glob.js';
import { tempDir } from '../helpers/temp.js';

const walks = vi.hoisted(() => [] as { globs: readonly string[]; options: WalkOptions }[]);
vi.mock('../../src/core/glob.js', async (original) => {
  const real = await original<typeof import('../../src/core/glob.js')>();
  const walkRepo = (root: string, globs: readonly string[], exclude: readonly string[], options: WalkOptions) => {
    walks.push({ globs, options });
    return real.walkRepo(root, globs, exclude, options);
  };
  return { ...real, walkRepo };
});

const platform = { level: 'strict', source: ['src/**'], generated: [], translations: ['strings/**'], components: [], options: {} };
const config = parseConfig(JSON.stringify({
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' },
  platforms: { web: { ...platform, translations: undefined }, ios: platform, android: platform }, outputs: ['web', 'ios', 'android'],
}));
const context = () => ({ root: tempDir('izzy-endings-'), config, registry: { tokens: [] }, scope: { all: true }, run: {}, options: {} }) as never;

describe('each source walk that reads files by their ending', () => {
  it.each<[string, string, string, () => Promise<unknown>]>([
    ['web', 'src/**', '.css', () => wholeSourceFiles(context())],
    ['ios', 'src/**', '.swift', () => iosSourceFiles(context())],
    ['ios catalogs', 'strings/**', '.xcstrings', () => catalogFiles(tempDir('izzy-endings-'), ['strings/**'])],
    ['android', 'src/**', '.kt', () => androidLinkUnits(context())],
  ])('%s: its filter says which, and takes a file of each', async (what, glob, one, run) => {
    walks.length = 0;
    await run();
    const { keep } = walks.find((w) => w.globs.includes(glob))!.options;
    expect(keep?.endings).toContain(one);
    expect(keep!.endings!.filter((e) => !keep!(`x/a${e}`))).toEqual([]);
    expect(keep!(`x/A${one.toUpperCase()}`)).toBe(what === 'web'); // the other tools read an ending as it is written
  });

  it("web: every kind kindsOf knows is among them, as both read one table", () => {
    const { css, markup, scripts, unsupported } = kindsOf(SOURCE_ENDINGS.map((e) => `a${e}`));
    expect([...css, ...markup, ...scripts, ...unsupported].sort()).toEqual(SOURCE_ENDINGS.map((e) => `a${e}`).sort());
  });
});
