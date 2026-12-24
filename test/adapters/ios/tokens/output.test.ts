import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  IOS_META, iosDistDir, readIosIndex, readIosMeta, resolveIosBrand, tokensPackageDir, type IosIndex,
} from '../../../../src/adapters/ios/tokens/meta.js';
import { iosTokenOutput } from '../../../../src/adapters/ios/tokens/output.js';
import { IosTokenError } from '../../../../src/adapters/ios/tokens/fold.js';
import { ConfigError } from '../../../../src/core/config.js';
import type { GeneratedFile } from '../../../../src/core/seams.js';
import { loadTokenSource } from '../../../../src/tokens/resolve.js';
import { onMac } from '../../../helpers/mac-only.js';
import { tempDir } from '../../../helpers/temp.js';
import { copyFixture } from '../../../helpers/tokens-fixture.js';
import { config, foldSet, foldTokens, makeSet, px, t } from './sets.js';

// The sets are labelled test inputs (./sets.ts); the last block reads the real example's tokens (examples/izzy/tokens).
const PKG = 'tokens-dist/ios/fixture-a/DSTokens';
const text = (files: GeneratedFile[], p: string): string => {
  const f = files.find((x) => x.path === p);
  if (f === undefined) throw new Error(`no ${p} in ${files.map((x) => x.path).join(', ')}`);
  return typeof f.contents === 'string' ? f.contents : new TextDecoder().decode(f.contents);
};
const json = (files: GeneratedFile[], p: string): unknown => JSON.parse(text(files, p));
const swiftOf = (files: GeneratedFile[]) => text(files, `${PKG}/Sources/DSTokens/DSTokens.swift`);
const lines = (s: string) => s.split('\n').map((l) => l.trim());
const COLORSET = `${PKG}/Sources/DSTokens/Tokens.xcassets/color/text/default.colorset/Contents.json`;
const entry = (hex: string, appearances?: { appearance: string; value: string }[]) => ({
  ...(appearances === undefined ? {} : { appearances }),
  color: { 'color-space': 'srgb', components: { alpha: '1.000', blue: hex, green: hex, red: hex } },
  idiom: 'universal',
});
const DARK = { appearance: 'luminosity', value: 'dark' };
const HIGH = { appearance: 'contrast', value: 'high' };

describe('iosTokenOutput', () => {
  it('the generated paths', async () => {
    const files = await iosTokenOutput.generate(foldSet(), config());
    expect(files.map((f) => f.path).sort()).toEqual([
      `${PKG}/Package.swift`,
      `${PKG}/Sources/DSTokens/DSTokens.swift`,
      `${PKG}/Sources/DSTokens/Tokens.xcassets/Contents.json`,
      `${PKG}/Sources/DSTokens/Tokens.xcassets/color/Contents.json`,
      `${PKG}/Sources/DSTokens/Tokens.xcassets/color/text/Contents.json`,
      `${PKG}/Sources/DSTokens/Tokens.xcassets/color/text/default.colorset/Contents.json`,
      `${PKG}/Tests/DSTokensTests/ColorResolutionTests.swift`,
      `${PKG}/izzy-ds-ios.json`,
      'tokens-dist/ios/izzy-ds-ios.json',
    ]);
  });

  it('the color/text/default colorset', async () => {
    const files = await iosTokenOutput.generate(foldSet(), config());
    expect(json(files, COLORSET)).toEqual({
      colors: [entry('0x33'), entry('0xF0', [DARK]), entry('0x00', [HIGH]), entry('0xF0', [DARK, HIGH])],
      info: { author: 'xcode', version: 1 },
    });
  });

  it('namespace folders', async () => {
    const files = await iosTokenOutput.generate(foldSet(), config());
    expect(json(files, `${PKG}/Sources/DSTokens/Tokens.xcassets/color/Contents.json`)).toEqual({
      info: { author: 'xcode', version: 1 }, properties: { 'provides-namespace': true },
    });
    expect(json(files, `${PKG}/Sources/DSTokens/Tokens.xcassets/Contents.json`)).toEqual({ info: { author: 'xcode', version: 1 } });
  });

  it('the Swift', async () => {
    const swift = lines(swiftOf(await iosTokenOutput.generate(foldSet(), config())));
    expect(swift).toContain('public static let textDefault = SwiftUI.Color("color/text/default", bundle: .module)');
    expect(swift).toContain('public static let `default`: CoreFoundation.CGFloat = 12');
    expect(swift).toContain('public static let inlineMd: CoreFoundation.CGFloat = 12');
    expect(swift).toContain('public static let bodyMd: SwiftUI.Font = .custom("Test Sans", size: 15, relativeTo: .subheadline).weight(.semibold)');
    expect(swift).toContain('public static let customFontFamilies: [Swift.String] = ["Test Sans"]');
    expect(swift).toContain('extension Color {');
    expect(swift).toContain('extension Font {');
    expect(swift).toContain('public enum DS {');
    expect(swift).toContain('public enum Space {');
  });

  it('a dark-only set', async () => {
    const files = await iosTokenOutput.generate(makeSet(['fixture-a'], ['dark']), config());
    expect(json(files, COLORSET)).toEqual({ colors: [entry('0xF0')], info: { author: 'xcode', version: 1 } });
  });

  it('dark and high-contrast without dark-high-contrast: dark users with Increase Contrast get dark', async () => {
    const files = await iosTokenOutput.generate(makeSet(['fixture-a'], ['dark', 'high-contrast']), config());
    expect(json(files, COLORSET)).toEqual({
      colors: [entry('0xF0'), entry('0x00', [HIGH]), entry('0xF0', [DARK, HIGH])],
      info: { author: 'xcode', version: 1 },
    });
    const both = await iosTokenOutput.generate(makeSet(['fixture-a'], ['light', 'dark', 'high-contrast', 'dark-high-contrast'], (p) => foldTokens({ ...p, appearance: p.appearance === 'dark-high-contrast' ? 'high-contrast' : p.appearance })), config());
    expect((json(both, COLORSET) as { colors: unknown[] }).colors.at(-1)).toEqual(entry('0x00', [DARK, HIGH]));
  });

  it('a family with quotes goes through swiftString', async () => {
    const quoted = t('typography.quote', 'typography', 'semantic', { fontFamily: ['Test "Quoted" Sans'], fontSize: px(20), fontWeight: 400 });
    const swift = lines(swiftOf(await iosTokenOutput.generate(foldSet([quoted]), config())));
    expect(swift).toContain('public static let quote: SwiftUI.Font = .custom("Test \\"Quoted\\" Sans", size: 20, relativeTo: .title3).weight(.regular)');
    expect(swift).toContain('public static let customFontFamilies: [Swift.String] = ["Test \\"Quoted\\" Sans", "Test Sans"]');
  });

  it('byte-identical across two runs, and every JSON file ends with a newline', async () => {
    const a = await iosTokenOutput.generate(foldSet(), config());
    const b = await iosTokenOutput.generate(foldSet(), config());
    expect(b).toEqual(a);
    for (const f of a.filter((x) => x.path.endsWith('.json'))) expect(text(a, f.path).endsWith('}\n'), f.path).toBe(true);
  });

  it('systemFontRoles renders a role in San Francisco', async () => {
    const files = await iosTokenOutput.generate(foldSet(), config({ outputOptions: { ios: { systemFontRoles: ['typography.body.md'] } } }));
    const swift = lines(swiftOf(files));
    expect(swift).toContain('public static let bodyMd: SwiftUI.Font = .system(.subheadline, weight: .semibold)');
    expect(swift).toContain('public static let customFontFamilies: [Swift.String] = []');
  });

  it('other mappings', async () => {
    const extra = [
      t('motion.duration.fast', 'duration', 'semantic', { value: 200, unit: 'ms' }),
      t('opacity.disabled', 'number', 'semantic', 0.4),
      t('typography.mono', 'typography', 'semantic', { fontFamily: ['ui-monospace', 'monospace'], fontSize: px(13), fontWeight: 400 }),
      t('shadow.raised', 'shadow', 'semantic', { color: { colorSpace: 'srgb', components: [0, 0, 0], alpha: 0.2 }, offsetX: px(0), offsetY: px(2), blur: px(4), spread: px(0) }),
    ];
    const files = await iosTokenOutput.generate(foldSet(extra), config());
    const swift = lines(swiftOf(files));
    expect(swift).toContain('public static let durationFast: Swift.Double = 0.2');
    expect(swift).toContain('public static let disabled: Swift.Double = 0.4');
    expect(swift).toContain('public static let mono: SwiftUI.Font = .system(.footnote, design: .monospaced, weight: .regular)');
    expect(swift.join('\n')).not.toContain('raised');
    expect((json(files, `${PKG}/${IOS_META}`) as { notProjected: unknown[] }).notProjected).toContainEqual({ token: 'shadow.raised', reason: 'no iOS v1 mapping' });
  });

  it('the meta', async () => {
    const meta = json(await iosTokenOutput.generate(foldSet(), config()), `${PKG}/${IOS_META}`) as Record<string, unknown>;
    expect(meta.version).toBe(1);
    expect(meta.brand).toBe('fixture-a');
    expect(meta.appearances).toEqual(['light', 'dark', 'high-contrast']);
    expect(meta.customFontFamilies).toEqual(['Test Sans']);
  });

  it('a two-brand set', async () => {
    const set = makeSet(['fixture-a', 'fixture-b'], ['light', 'dark']);
    const all = await iosTokenOutput.generate(set, config());
    expect(all.some((f) => f.path.startsWith('tokens-dist/ios/fixture-a/DSTokens/'))).toBe(true);
    expect(all.some((f) => f.path.startsWith('tokens-dist/ios/fixture-b/DSTokens/'))).toBe(true);
    expect(json(all, 'tokens-dist/ios/izzy-ds-ios.json')).toEqual({ version: 1, defaultBrand: 'fixture-a', brands: ['fixture-a', 'fixture-b'] });

    const onlyB = await iosTokenOutput.generate(set, config({ outputOptions: { ios: { brands: ['fixture-b'] } } }));
    expect(onlyB.some((f) => f.path.startsWith('tokens-dist/ios/fixture-a/'))).toBe(false);
    expect(json(onlyB, 'tokens-dist/ios/izzy-ds-ios.json')).toEqual({ version: 1, defaultBrand: 'fixture-a', brands: ['fixture-b'] });

    const err = await iosTokenOutput.generate(set, config({ outputOptions: { ios: { brands: ['fixture-c'] } } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as Error).message).toContain('outputOptions.ios.brands');
  });

  // I13, I14: group names are Swift identifiers, and no group can capture a type the generator writes.
  const SHADOWING = [
    t('any.value', 'number', 'semantic', 1),
    t('double.value', 'number', 'semantic', 0.5),
    t('string.value', 'number', 'semantic', 2),
    t('cgfloat.value', 'dimension', 'semantic', px(3)),
    t('font.scale', 'number', 'semantic', 1.25),
    t('bundle.value', 'number', 'semantic', 4),
    t('typography.display', 'typography', 'semantic', { fontFamily: ['Test Display'], fontSize: px(30), fontWeight: 700 }),
  ];

  it('escapes a group that is a Swift keyword and qualifies every generated type', async () => {
    const swift = lines(swiftOf(await iosTokenOutput.generate(foldSet(SHADOWING), config())));
    expect(swift).toContain('public enum `Any` {');
    expect(swift).toContain('public static let value: Swift.Double = 0.5');
    expect(swift).toContain('public static let `default`: CoreFoundation.CGFloat = 12');
    expect(swift).toContain('public static let textDefault = SwiftUI.Color("color/text/default", bundle: .module)');
    expect(swift).toContain('public static let display: SwiftUI.Font = .custom("Test Display", size: 30, relativeTo: .title).weight(.bold)');
    expect(swift).toContain('public static let customFontFamilies: [Swift.String] = ["Test Display", "Test Sans"]');
  });

  // I15: fixed-point from the shortest round-tripping decimal.
  it('writes numbers without an exponent and without -0', async () => {
    const extra = [
      t('opacity.tiny', 'number', 'semantic', 0.0000001),
      t('opacity.huge', 'number', 'semantic', 1e21),
      t('opacity.negzero', 'number', 'semantic', -0),
      t('motion.duration.instant', 'duration', 'semantic', { value: 1e-7, unit: 's' }),
      t('motion.duration.tick', 'duration', 'semantic', { value: 0.0001, unit: 'ms' }), // 1.0000000000000001e-7 s
      t('opacity.small', 'number', 'semantic', -1.5e-7),
    ];
    const swift = lines(swiftOf(await iosTokenOutput.generate(foldSet(extra), config())));
    expect(swift).toContain('public static let tiny: Swift.Double = 0.0000001');
    expect(swift).toContain('public static let huge: Swift.Double = 1000000000000000000000');
    expect(swift).toContain('public static let negzero: Swift.Double = 0');
    expect(swift).toContain('public static let durationInstant: Swift.Double = 0.0000001');
    expect(swift).toContain('public static let small: Swift.Double = -0.00000015');
    expect(swift).toContain('public static let durationTick: Swift.Double = 0.00000010000000000000001');
  });

  // I16: only the generic families themselves are generic.
  it.each(['constructor', 'toString', '__proto__'])('a custom family named %s stays custom', async (family) => {
    const odd = t('typography.odd', 'typography', 'semantic', { fontFamily: [family], fontSize: px(17), fontWeight: 400 });
    const swift = lines(swiftOf(await iosTokenOutput.generate(foldSet([odd]), config())));
    expect(swift).toContain(`public static let odd: SwiftUI.Font = .custom("${family}", size: 17, relativeTo: .body).weight(.regular)`);
    expect(swift.find((l) => l.startsWith('public static let customFontFamilies'))).toContain(`"${family}"`);
  });

  // I17: every systemFontRoles entry names a typography token.
  it.each([['a typo', 'typography.boddy'], ['a dimension token', 'space.default']])('a systemFontRoles entry that is %s is a config error', async (_, role) => {
    const err = await iosTokenOutput.generate(foldSet(), config({ outputOptions: { ios: { systemFontRoles: [role] } } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).field).toBe('outputOptions.ios.systemFontRoles');
    expect((err as Error).message).toContain(role);
  });

  // I28: a non-grey Display P3 colour with a fractional alpha, bytes worked out independently (P3 → XYZ D65 → sRGB:
  // 220.185, 79.555, 34.746; alpha 0.65 × 255 = 165.75 → byte 166, written as 166 / 255 = 0.651: tokens/color.ts toSrgb
  // puts alpha on the 8-bit grid, so the colorset carries the alpha every platform ships).
  it('a wide-gamut colour with a fractional alpha, in the colorset and in the generated colour test', async () => {
    const accent = t('color.brand.accent', 'color', 'semantic', { colorSpace: 'display-p3', components: [0.8, 0.35, 0.2], alpha: 0.65 });
    const files = await iosTokenOutput.generate(foldSet([accent]), config());
    const c = { 'color-space': 'srgb', components: { alpha: '0.651', blue: '0x23', green: '0x50', red: '0xDC' } };
    expect(json(files, `${PKG}/Sources/DSTokens/Tokens.xcassets/color/brand/accent.colorset/Contents.json`)).toEqual({
      colors: [{ color: c, idiom: 'universal' }, { appearances: [DARK], color: c, idiom: 'universal' }, { appearances: [HIGH], color: c, idiom: 'universal' }, { appearances: [DARK, HIGH], color: c, idiom: 'universal' }],
      info: { author: 'xcode', version: 1 },
    });
    const tests = text(files, `${PKG}/Tests/DSTokensTests/ColorResolutionTests.swift`);
    expect(tests).toContain('#expect(rgba8(Color.ds.brandAccent, .light, .normal) == [220, 80, 35, 166]');
    expect(tests).toContain('#expect(rgba8(Color.ds.brandAccent, .light, .high) == [220, 80, 35, 166]');
  });

  // I14: the real compiler takes the generated Swift with the shadowing groups, a custom font and fixed-point numbers.
  it.runIf(onMac())('the generated Swift typechecks for iOS (skipped off macOS: swiftc and the iOS SDK are Mac-only)', async () => {
    const extra = [...SHADOWING, t('opacity.huge', 'number', 'semantic', 1e21), t('opacity.tiny', 'number', 'semantic', 1e-7)];
    const dir = tempDir('izzy-ds-ios-typecheck-');
    writeFileSync(path.join(dir, 'DSTokens.swift'), swiftOf(await iosTokenOutput.generate(foldSet(extra), config())));
    // test input: SwiftPM synthesises Bundle.module for a package with resources; a bare swiftc needs a stand-in
    writeFileSync(path.join(dir, 'Module.swift'), 'import Foundation\nextension Bundle { static let module = Bundle.main }\n');
    const env = { PATH: '/usr/bin:/bin', DEVELOPER_DIR: process.env.DEVELOPER_DIR ?? '/Applications/Xcode.app/Contents/Developer' };
    execFileSync('/usr/bin/xcrun', ['--sdk', 'iphonesimulator', 'swiftc', '-typecheck', '-target', 'arm64-apple-ios17.0-simulator', 'DSTokens.swift', 'Module.swift'], { cwd: dir, env, stdio: 'pipe' });
  }, 120_000);

  it('a non-colour value that differs between appearances fails the output', async () => {
    const set = makeSet(['fixture-a'], ['light', 'dark'], (p) => foldTokens(p, [t('space.stack.lg', 'dimension', 'semantic', px(p.appearance === 'dark' ? 20 : 24))]));
    await expect(iosTokenOutput.generate(set, config())).rejects.toBeInstanceOf(IosTokenError);
  });
});

function writeJson(root: string, rel: string, value: unknown): void {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), `${JSON.stringify(value)}\n`);
}
const INDEX = (defaultBrand: string, brands: string[]): IosIndex => ({ version: 1, defaultBrand, brands });
const CONSUMER_INDEX = '.izzy-ds/home/tokens-dist/ios/izzy-ds-ios.json';
// test input: a planned resolver's brand modifier (the rest of the document is not read)
const resolverText = (def: string) => JSON.stringify({ modifiers: { brand: { contexts: { 'fixture-a': [], 'fixture-b': [] }, default: def } } });

describe('layout', () => {
  it('tokensPackageDir and iosDistDir follow the home layout', () => {
    expect(iosDistDir({ role: 'home' })).toBe('tokens-dist/ios');
    expect(tokensPackageDir({ role: 'both' }, 'fixture-a')).toBe('tokens-dist/ios/fixture-a/DSTokens');
    expect(tokensPackageDir({ role: 'consumer' }, 'fixture-a')).toBe('.izzy-ds/home/tokens-dist/ios/fixture-a/DSTokens');
    for (const bad of ['../x', 'a/b', '.', '']) expect(() => tokensPackageDir({ role: 'home' }, bad)).toThrow(IosTokenError);
  });

  it('readIosMeta in a consumer reads the synced home', async () => {
    const root = tempDir('izzy-ds-ios-meta-');
    const meta = { version: 1, brand: 'fixture-a', appearances: ['light'], customFontFamilies: [], notProjected: [] };
    writeJson(root, `.izzy-ds/home/tokens-dist/ios/fixture-a/DSTokens/${IOS_META}`, meta);
    expect(await readIosMeta(root, { role: 'consumer' }, 'fixture-a')).toEqual(meta);
  });

  it('readIosIndex is null when absent', async () => {
    expect(await readIosIndex(tempDir('izzy-ds-ios-meta-'), { role: 'consumer' })).toBeNull();
  });

  it('resolveIosBrand reads the index', async () => {
    const root = tempDir('izzy-ds-ios-brand-');
    writeJson(root, CONSUMER_INDEX, INDEX('fixture-a', ['fixture-a']));
    const consumer = config({ role: 'consumer' });
    expect(await resolveIosBrand(root, consumer, undefined)).toBe('fixture-a');
    const err = await resolveIosBrand(root, consumer, { brand: 'fixture-b' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as Error).message).toContain('platforms.ios.options.brand');
  });

  it('a consumer with no index is told to sync', async () => {
    const err = await resolveIosBrand(tempDir('izzy-ds-ios-brand-'), config({ role: 'consumer' }), undefined).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IosTokenError);
    expect((err as Error).message).toMatch(/izzy-ds\S* sync/);
  });

  it('a home without an index takes the resolver default brand', async () => {
    const root = await copyFixture('basic');
    expect(await resolveIosBrand(root, config({ role: 'both' }), undefined)).toBe('fixture-a');
    expect(await resolveIosBrand(root, config({ role: 'both' }), { brand: 'fixture-b' })).toBe('fixture-b');
    await expect(resolveIosBrand(root, config({ role: 'both' }), { brand: 'fixture-c' })).rejects.toBeInstanceOf(IosTokenError);
  });

  describe('with planned files', () => {
    it('a consumer with a planned index', async () => {
      const planned = new Map([[CONSUMER_INDEX, JSON.stringify(INDEX('fixture-b', ['fixture-a', 'fixture-b']))]]);
      const root = tempDir('izzy-ds-ios-brand-');
      expect(await resolveIosBrand(root, config({ role: 'consumer' }), undefined, planned)).toBe('fixture-b');
      expect(await resolveIosBrand(root, config({ role: 'consumer' }), { brand: 'fixture-a' }, planned)).toBe('fixture-a');
    });

    it('a home whose planned resolver beats the disk index', async () => {
      const root = tempDir('izzy-ds-ios-brand-');
      writeJson(root, 'tokens-dist/ios/izzy-ds-ios.json', INDEX('fixture-a', ['fixture-a']));
      const planned = new Map([['tokens/izzy-ds.resolver.json', resolverText('fixture-b')]]);
      expect(await resolveIosBrand(root, config({ role: 'home' }), undefined, planned)).toBe('fixture-b');
      expect(await resolveIosBrand(root, config({ role: 'home' }), { brand: 'fixture-a' }, planned)).toBe('fixture-a');
      const err = await resolveIosBrand(root, config({ role: 'home' }), { brand: 'fixture-c' }, planned).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosTokenError);
      expect((err as Error).message).toContain('platforms.ios.options.brand');
    });

    it('a home with only a disk index', async () => {
      const root = tempDir('izzy-ds-ios-brand-');
      writeJson(root, 'tokens-dist/ios/izzy-ds-ios.json', INDEX('fixture-b', ['fixture-a', 'fixture-b']));
      expect(await resolveIosBrand(root, config({ role: 'home' }), undefined)).toBe('fixture-b');
    });
  });
});

describe('the example tokens (examples/izzy)', () => {
  it('generate one package for brand izzy, with a colorset per colour', async () => {
    const set = (await loadTokenSource(path.resolve('examples/izzy'))).set;
    const files = await iosTokenOutput.generate(set, config({ role: 'both', prefix: 'izzy' }));
    const pkg = 'tokens-dist/ios/izzy/DSTokens';
    expect(json(files, 'tokens-dist/ios/izzy-ds-ios.json')).toEqual({ version: 1, defaultBrand: 'izzy', brands: ['izzy'] });
    const swift = swiftOf(files.map((f) => ({ ...f, path: f.path.replace(pkg, PKG) })));
    const colorsets = files.filter((f) => f.path.endsWith('.colorset/Contents.json'));
    expect(colorsets.length).toBeGreaterThan(0);
    for (const c of colorsets) {
      const asset = c.path.slice(`${pkg}/Sources/DSTokens/Tokens.xcassets/`.length, -'.colorset/Contents.json'.length);
      expect(swift).toContain(`Color("${asset}", bundle: .module)`);
      const colors = (JSON.parse(text(files, c.path)) as { colors: { appearances?: unknown[] }[] }).colors;
      expect(colors.length, c.path).toBe(2); // the example has light and dark
    }
    const meta = json(files, `${pkg}/${IOS_META}`) as { appearances: string[] };
    expect([...meta.appearances].sort()).toEqual(['dark', 'light']);
  });
});
