// Plan 6 Task 4: the Android token output's generate, and the readers of its JSON files.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NameCollisionError } from '../../../src/core/names.js';
import { parseConfig, type Config } from '../../../src/core/config.js';
import { loadTokenSource } from '../../../src/tokens/resolve.js';
import type { GeneratedFile } from '../../../src/core/seams.js';
import { M3MappingError } from '../../../src/adapters/android/m3-roles.js';
import { ANDROID_DIST } from '../../../src/adapters/android/options.js';
import { MATERIAL_ROLES_FILE, RENDER_MATRIX_FILE, androidTokenOutput, loadMaterialRoles, loadRenderMatrix } from '../../../src/adapters/android/tokens/output.js';
import { OUTPUT_DIR } from '../../../src/core/layout.js';
import { tempDir } from '../../helpers/temp.js';
import { androidConfig, fixtureRoles, fixtureSet, px, tok, typographyTokens, type FixtureOptions } from './fixtures.js';

const config = (android: unknown = fixtureRoles(), over: Record<string, unknown> = {}) => androidConfig({ outputOptions: { android }, ...over });
const set = (extra: FixtureOptions['extra'] = typographyTokens) => fixtureSet({ extra });
const KT = `${ANDROID_DIST}/kotlin/agency/izzy/ds/tokens`;
const text = (files: GeneratedFile[], p: string) => String(files.find((f) => f.path === p)!.contents);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('androidTokenOutput.generate', () => {
  it('returns exactly the Android files under ANDROID_DIST', async () => {
    const files = await androidTokenOutput.generate(set(), config());
    expect(androidTokenOutput.platform).toBe('android');
    expect(files.map((f) => f.path).sort()).toEqual(
      [
        `${KT}/DsRadius.kt`,
        `${KT}/DsSpace.kt`,
        `${KT}/DsTheme.kt`,
        `${KT}/DsMaterialTheme.kt`,
        `${KT}/DsMatrix.kt`,
        `${ANDROID_DIST}/kotlin/agency/izzy/ds/generated/IzzyDsThemeBridge.kt`,
        `${ANDROID_DIST}/${RENDER_MATRIX_FILE}`,
        `${ANDROID_DIST}/${MATERIAL_ROLES_FILE}`,
      ].sort(),
    );
    expect(JSON.parse(text(files, `${ANDROID_DIST}/${MATERIAL_ROLES_FILE}`))).toEqual(fixtureRoles());
    const matrix = JSON.parse(text(files, `${ANDROID_DIST}/${RENDER_MATRIX_FILE}`));
    expect(matrix.version).toBe(1);
    expect(matrix.configs).toHaveLength(2 * 3 * 7);
    for (const f of files) {
      expect(f.path).not.toBe(`${OUTPUT_DIR}/registry.json`);
      expect(String(f.contents)).not.toMatch(/R\.font\.|import [\w.]+\.R\b/);
      expect(String(f.contents)).not.toContain('\r');
      expect(String(f.contents).endsWith('\n')).toBe(true);
    }
  });

  it('is byte-identical when run twice', async () => {
    const a = await androidTokenOutput.generate(set(), config());
    const b = await androidTokenOutput.generate(set(), config());
    expect(b).toEqual(a);
  });

  it('auto roles with no standard tokens reject with one M3MappingError', async () => {
    const err = await androidTokenOutput.generate(set(), config({})).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(M3MappingError);
    expect((err as M3MappingError).roles).toContain('colorScheme.primary');
  });

  it('never reads platforms.android', async () => {
    const files = await androidTokenOutput.generate(set(), config(fixtureRoles(), { platforms: { android: { level: 'observe', options: { brands: ['izzy'] } } } }));
    expect(JSON.parse(text(files, `${ANDROID_DIST}/${RENDER_MATRIX_FILE}`)).brands).toEqual(['izzy', 'beta']);
  });

  it('a standalone fontFamily token has no Kotlin value', async () => {
    const extra = () => [
      ...typographyTokens(),
      tok('font.family.display', 'fontFamily', 'Space Grotesk'), // test input
      tok('font.family.accent', 'fontFamily', ['Inter', 'sans-serif']), // test input
      tok('font.family.mono', 'fontFamily', ['monospace']), // test input
    ];
    const files = await androidTokenOutput.generate(set(extra), config());
    const material = text(files, `${KT}/DsMaterialTheme.kt`);
    expect(material).toContain('data class DsFonts(val inter: FontFamily, val jetBrainsMono: FontFamily, val spaceGrotesk: FontFamily)');
    expect(material.slice(material.indexOf('object DsFontWeights'))).not.toMatch(/^ {4}val inter\b/m);
    for (const f of files) {
      for (const s of ['familyDisplay', 'familyAccent', 'familyMono', 'object DsFont ', 'object DsFont{']) expect(String(f.contents)).not.toContain(s);
    }
  });

  it('a name collision fails generate', async () => {
    const extra = () => [...typographyTokens(), tok('color.text-default', 'color', { colorSpace: 'srgb', components: [0, 0, 0] })]; // test input
    const err = await androidTokenOutput.generate(set(extra), config()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NameCollisionError);
    expect([...(err as NameCollisionError).names].sort()).toEqual(['color.text-default', 'color.text.default']);
  });
});

describe('the IZZY example tokens', () => {
  it('standalone letter spacing is a TextUnit in sp, by the default spGroups', async () => {
    const root = path.join(import.meta.dirname, '../../../examples/izzy');
    const set = (await loadTokenSource(root)).set;
    const files = await androidTokenOutput.generate(set, parseConfig(readFileSync(path.join(root, '.izzy-ds/config.json'), 'utf8')));
    const kt = text(files, `${KT}/DsLetterSpacing.kt`);
    // izzy.agency em values converted to px at 13px text: .06em → 0.78px, .1em → 1.3px, .15em → 1.95px
    expect(kt).toContain('val label = 0.78.sp');
    expect(kt).toContain('val nav = 1.3.sp');
    expect(kt).toContain('val eyebrow = 1.95.sp');
    expect(kt).not.toContain('.dp');
  });
});

describe('loadMaterialRoles and loadRenderMatrix', () => {
  async function home(role: 'both' | 'consumer') {
    const root = tempDir('izzy-ds-android-out-');
    dirs.push(root);
    const files = await androidTokenOutput.generate(set(), config());
    const base = role === 'consumer' ? path.join(root, '.izzy-ds', 'home') : root;
    for (const f of files.filter((x) => x.path.endsWith('.json'))) {
      mkdirSync(path.dirname(path.join(base, f.path)), { recursive: true });
      writeFileSync(path.join(base, f.path), f.contents);
    }
    return { root, files };
  }

  it('reads from tokens-dist/android in a home', async () => {
    const { root, files } = await home('both');
    const cfg = config(fixtureRoles(), { role: 'both' });
    expect(await loadMaterialRoles(root, cfg)).toEqual(fixtureRoles());
    expect(await loadRenderMatrix(root, cfg)).toEqual(JSON.parse(text(files, `${ANDROID_DIST}/${RENDER_MATRIX_FILE}`)));
  });

  it('reads from .izzy-ds/home/tokens-dist/android in a consumer', async () => {
    const { root } = await home('consumer');
    const cfg: Config = { ...androidConfig(), role: 'consumer' }; // the readers use only the role
    expect(await loadMaterialRoles(root, cfg)).toEqual(fixtureRoles());
    expect((await loadRenderMatrix(root, cfg))!.version).toBe(1);
  });

  it('returns null when the file is absent', async () => {
    const root = tempDir('izzy-ds-android-out-');
    dirs.push(root);
    expect(await loadMaterialRoles(root, config())).toBeNull();
    expect(await loadRenderMatrix(root, config())).toBeNull();
  });

  it('a file that is not the expected JSON throws naming it', async () => {
    const root = tempDir('izzy-ds-android-out-');
    dirs.push(root);
    mkdirSync(path.join(root, ANDROID_DIST), { recursive: true });
    writeFileSync(path.join(root, ANDROID_DIST, RENDER_MATRIX_FILE), '{"version": 2}');
    writeFileSync(path.join(root, ANDROID_DIST, MATERIAL_ROLES_FILE), 'not json');
    await expect(loadRenderMatrix(root, config())).rejects.toThrow(RENDER_MATRIX_FILE);
    await expect(loadMaterialRoles(root, config())).rejects.toThrow(MATERIAL_ROLES_FILE);
  });

  describe('a render matrix that cannot establish the units it asks for throws naming the file and the reason', () => {
    // test inputs: the generated matrix, broken one way each
    const cases: [string, (m: Record<string, unknown> & { configs: Record<string, unknown>[] }) => void, RegExp][] = [
      ['a null row', (m) => { m.configs = [null as never]; }, /configs\.0/],
      ['no configuration', (m) => { m.configs = []; }, /at least one configuration/],
      ['an unknown tier', (m) => { m.configs[0]!.tiers = ['weekly']; }, /tiers/],
      ['no tier', (m) => { m.configs[0]!.tiers = []; }, /tiers/],
      ['an unknown engine', (m) => { m.configs[0]!.screenshotEngine = 'device'; }, /screenshotEngine/],
      ['two rows with one key', (m) => { m.configs[1]!.key = m.configs[0]!.key; }, /twice/],
      ['a key that does not name its configuration', (m) => { m.configs[0]!.key = 'izzy.light.ltr.default.fr'; }, /does not name/],
      ['a brand the matrix does not list', (m) => { (m.configs[0]!.config as Record<string, unknown>).brand = 'gamma'; }, /gamma/],
    ];
    for (const [name, breakIt, why] of cases) {
      it(name, async () => {
        const { root, files } = await home('both');
        const m = JSON.parse(text(files, `${ANDROID_DIST}/${RENDER_MATRIX_FILE}`)) as Record<string, unknown> & { configs: Record<string, unknown>[] };
        breakIt(m);
        writeFileSync(path.join(root, ANDROID_DIST, RENDER_MATRIX_FILE), JSON.stringify(m));
        const load = loadRenderMatrix(root, config(fixtureRoles(), { role: 'both' }));
        await expect(load).rejects.toThrow(RENDER_MATRIX_FILE);
        await expect(load).rejects.toThrow(why);
      });
    }
  });
});

// Issue #164: a team's own Lint run with compose-lint-checks reports on the generated Kotlin, which the plugin adds to
// the app's sources. Each declaration that knowingly trips one of its checks carries the suppression, with the reason
// on the line above; nothing else is suppressed. The kit's Gradle test IzzyDsGeneratedLintTest runs Lint over this output.
describe('the generated Kotlin carries the suppressions it needs, each with its reason', () => {
  const LOCAL_REASON =
    '// izzy-ds: a Compose theme provides its values through CompositionLocals, as MaterialTheme does; this one is part of the generated DsTheme';
  const MATRIX_REASON =
    "// izzy-ds: DsMatrix is izzy-ds's public annotation name, which apps use; a lint's Previews-suffix naming convention is no reason to rename it";
  const generic = () => [tok('typography.body.md', 'typography', { fontFamily: 'sans-serif', fontSize: px(16), fontWeight: 400, lineHeight: 1.5, letterSpacing: px(0) })]; // test input
  const shapes: [string, () => Promise<GeneratedFile[]>][] = [
    ['two brands, high contrast, custom fonts', () => androidTokenOutput.generate(set(), config())],
    ['one brand and appearance, generic fonts', () => androidTokenOutput.generate(fixtureSet({ brands: ['izzy'], appearances: ['light'], extra: generic }), config())],
  ];
  for (const [shape, generate] of shapes) {
    it(shape, async () => {
      const suppressed: string[] = [];
      for (const f of (await generate()).filter((g) => g.path.endsWith('.kt'))) {
        const lines = String(f.contents).split('\n');
        lines.forEach((line, i) => {
          const expected = /^(internal )?val Local\w+ = staticCompositionLocalOf\b/.test(line)
            ? ['ComposeCompositionLocalUsage', LOCAL_REASON]
            : line === 'annotation class DsMatrix' ? ['ComposePreviewNaming', MATRIX_REASON] : undefined;
          if (expected === undefined) return;
          expect([lines[i - 2], lines[i - 1]], `${f.path}: ${line}`).toEqual([expected[1], `@Suppress("${expected[0]}")`]);
          suppressed.push(`${f.path.split('/').pop()}: ${expected[0]} ${line.replace(/ =.*/, '')}`);
        });
        // no other suppression, and none for a whole file
        expect(lines.filter((l) => l.includes('Suppress')).length, f.path).toBe(suppressed.filter((s) => s.startsWith(`${f.path.split('/').pop()}:`)).length);
      }
      expect(suppressed.sort()).toEqual([
        'DsMaterialTheme.kt: ComposeCompositionLocalUsage internal val LocalDsTypography',
        'DsMaterialTheme.kt: ComposeCompositionLocalUsage val LocalDsFonts',
        'DsMatrix.kt: ComposePreviewNaming annotation class DsMatrix',
        'DsTheme.kt: ComposeCompositionLocalUsage internal val LocalDsValues',
        'DsTheme.kt: ComposeCompositionLocalUsage val LocalDsRenderOverride',
      ]);
    });
  }
});
