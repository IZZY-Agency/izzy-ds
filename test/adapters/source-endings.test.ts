// Issue #294: a source walk states the kinds it reads twice, as its filter (`keep`) and as the endings by which the walker rules
// out a folder that only a glob for another kind reaches (`endings`). A filter that takes more than the endings say would leave
// such a folder out in silence, so each platform's own walks are held to it here. The paths are test inputs.
import { describe, expect, it, vi } from 'vitest';
import { androidLinkUnits } from '../../src/adapters/android/source.js';
import { catalogFiles } from '../../src/adapters/ios/catalog/gate.js';
import { iosSourceFiles } from '../../src/adapters/ios/source/files.js';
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

const KINDS = `css scss sass less styl sss pcss postcss html htm xhtml astro vue svelte mdx md js mjs cjs jsx ts mts cts tsx json yaml
  swift m mm h c cpp metal strings stringsdict xcstrings xib storyboard plist kt kts java xml gradle toml properties pro aidl txt svg png`.split(/\s+/);
const NAMES = [...KINDS.flatMap((k) => [`x/a.${k}`, `x/a.${k.toUpperCase()}`, `x/a.b.${k}`, `x/a${k}`, `x/.${k}`, `x/a.${k}x`, `x/a.${k}.bak`, `x/${k}`]), 'x/Makefile', 'x/a.'];

const platform = { level: 'strict', source: ['src/**'], generated: [], translations: ['strings/**'], components: [], options: {} };
const config = parseConfig(JSON.stringify({
  version: 1, role: 'both', prefix: 'izzy', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'observe' },
  platforms: { web: { ...platform, translations: undefined }, ios: platform, android: platform }, outputs: ['web', 'ios', 'android'],
}));
const context = () => ({ root: tempDir('izzy-endings-'), config, registry: { tokens: [] }, scope: { all: true }, run: {}, options: {} }) as never;

describe('each source walk that says which endings it reads', () => {
  it.each<[string, string, () => Promise<unknown>]>([
    ['web', 'src/**', () => wholeSourceFiles(context())],
    ['ios', 'src/**', () => iosSourceFiles(context())],
    ['ios catalogs', 'strings/**', () => catalogFiles(tempDir('izzy-endings-'), ['strings/**'])],
    ['android', 'src/**', () => androidLinkUnits(context())],
  ])('%s: every path its filter takes ends in one of them, and each of them is taken', async (_what, glob, run) => {
    walks.length = 0;
    await run();
    const { keep, endings } = walks.find((w) => w.globs.includes(glob))!.options;
    const taken = NAMES.filter(keep!);
    expect(taken.filter((f) => !endings!.some((e) => f.toLowerCase().endsWith(e)))).toEqual([]);
    expect(endings!.filter((e) => !taken.some((f) => f.endsWith(e)))).toEqual([]);
  });
});
