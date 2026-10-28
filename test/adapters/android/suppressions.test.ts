import { describe, expect, it } from 'vitest';
import { androidOptionsSchema, type AndroidOptions } from '../../../src/adapters/android/options.js';
import {
  COMPOSE_LINTS_IDS,
  COMPOSE_RULES_IDS,
  findKotlinSuppressions,
  findXmlSuppressions,
  suppressionIds,
} from '../../../src/adapters/android/suppressions.js';

// All sources below are test inputs.
const opts = (over: Partial<AndroidOptions> = {}): AndroidOptions => ({ ...androidOptionsSchema.parse({}), ...over }) as AndroidOptions;
const base = suppressionIds(opts());
const kt = (src: string, ids = base) => findKotlinSuppressions('app/A.kt', src, ids);

describe('pack ids', () => {
  it('has the exact lists', () => {
    expect(COMPOSE_RULES_IDS).toHaveLength(43);
    expect(COMPOSE_LINTS_IDS).toHaveLength(24);
    expect(new Set(COMPOSE_RULES_IDS).size).toBe(43);
    expect(new Set(COMPOSE_LINTS_IDS).size).toBe(24);
    expect(COMPOSE_RULES_IDS[0]).toBe('ComposableAnnotationNaming');
    expect(COMPOSE_RULES_IDS.at(-1)).toBe('ViewModelInjection');
    expect(COMPOSE_LINTS_IDS[0]).toBe('ComposeCompositionLocalGetter');
    expect(COMPOSE_LINTS_IDS.at(-1)).toBe('SlotReused');
  });
});

describe('suppressionIds', () => {
  it('defaults', () => {
    expect(base.kotlin).toEqual(['IzzyDs', 'DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource', 'all']);
    expect(base.lint).toEqual(['HardcodedText', 'AndroidLintHardcodedText', 'all']);
  });
  it('adds the packs', () => {
    const ids = suppressionIds(opts({ composeRules: true, composeLints: true }));
    expect(ids.kotlin).toEqual(expect.arrayContaining(['Compose', ...COMPOSE_RULES_IDS]));
    expect(ids.lint).toEqual(expect.arrayContaining([...COMPOSE_LINTS_IDS]));
  });
});

describe('findKotlinSuppressions', () => {
  it.each([
    ['@Suppress("DsTokenUse")'],
    ['@Suppress("IzzyDs:DsTokenUse")'],
    ['@Suppress("detekt:IzzyDs:DsTokenUse")'],
    ['@Suppress("IzzyDs")'],
    ['@SuppressWarnings("DsRawValue")'],
    ['@file:Suppress("all")'],
    ['@SuppressLint("HardcodedText")'],
    ['//noinspection HardcodedText'],
  ])('reports %s', (marker) => {
    const found = kt(`package a\n\n${marker}\nfun f() {}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: 'android/inline-suppression',
      scope: 'android',
      stage: 'source',
      file: 'app/A.kt',
      line: 3,
      snippet: marker,
      suppression: { marker },
    });
    expect(found[0]!.message).toContain(marker);
    expect(found[0]!.suppression!.reason).toBeUndefined();
  });

  it('ignores ids that are not ours', () => {
    expect(kt('@Suppress("MagicNumber")\nfun f() {}')).toEqual([]);
    expect(kt('@Suppress("MagicNumber", "UNUSED_PARAMETER")\nfun f() {}')).toEqual([]);
  });

  it('finds one of several ids', () => {
    const found = kt('@Suppress("MagicNumber", "DsRawValue")\nfun f() {}');
    expect(found).toHaveLength(1);
    expect(found[0]!.message).toBe('@Suppress("MagicNumber", "DsRawValue") suppresses DsRawValue');
  });

  it('gates the compose-rules pack', () => {
    const src = ['@Suppress("ModifierMissing")', '@Suppress("Compose:ModifierMissing")', '@Suppress("compose-rules:ModifierMissing")', '@Suppress("Compose")'];
    for (const line of src) {
      expect(kt(`${line}\nfun f() {}`)).toHaveLength(0);
      expect(kt(`${line}\nfun f() {}`, suppressionIds(opts({ composeRules: true })))).toHaveLength(1);
    }
  });

  it('gates the compose-lints pack', () => {
    const line = '@SuppressLint("ComposeM2Api")';
    expect(kt(line)).toHaveLength(0);
    expect(kt(line, suppressionIds(opts({ composeLints: true })))).toHaveLength(1);
  });

  it('ignores a marker inside a string literal or a block comment', () => {
    expect(kt('val s = "@Suppress(\\"DsTokenUse\\")"\n')).toEqual([]);
    expect(kt('val s = """\n@Suppress("DsTokenUse")\n"""\n')).toEqual([]);
    expect(kt('/* @Suppress("DsTokenUse") */\nfun f() {}')).toEqual([]);
  });

  it('reads the reason from the line above or the same line', () => {
    const above = kt('// izzy-ds: approved by S. Bozhko: legacy export\n@Suppress("DsRawValue")\nfun f() {}');
    expect(above[0]!.line).toBe(2);
    expect(above[0]!.suppression!.reason).toBe('approved by S. Bozhko: legacy export');
    const same = kt('val x = 1 // izzy-ds: same line\n@Suppress("DsRawValue") // izzy-ds: trailing\nfun f() {}');
    expect(same[0]!.suppression!.reason).toBe('trailing');
    const far = kt('// izzy-ds: too far\n\n@Suppress("DsRawValue")\nfun f() {}');
    expect(far[0]!.suppression!.reason).toBeUndefined();
  });

  it.each([['get'], ['property'], ['field'], ['param'], ['set'], ['setparam'], ['delegate']])('reports the @%s: use-site target', (target) => {
    const marker = `@${target}:Suppress("DsRawValue")`;
    const found = kt(`class A(\n  ${marker}\n  val x: Int)\n`);
    expect(found).toHaveLength(1);
    expect(found[0]!.line).toBe(2);
    expect(found[0]!.suppression!.marker).toBe(marker);
  });

  it.each([
    ['ktlint:standard:all'],
    ['com.acme.DsRawValue'],
    ['sonar:Material2'],
    ['lint:HardcodedText'],
    ['Other:DsRawValue'],
    ['detekt:Other:DsRawValue'],
    ['IzzyDs:Other:DsRawValue'],
  ])('refuses the foreign qualifier %s', (id) => {
    const on = suppressionIds(opts({ composeRules: true, composeLints: true }));
    expect(kt(`@Suppress("${id}")\nfun f() {}`, on)).toEqual([]);
    expect(kt(`@SuppressLint("${id}")\nfun f() {}`, on)).toEqual([]);
    expect(kt(`//noinspection ${id}\nfun f() {}`, on)).toEqual([]);
  });

  it('accepts the allowed qualifiers with . and :', () => {
    const on = suppressionIds(opts({ composeRules: true }));
    for (const id of ['detekt.IzzyDs.DsRawValue', 'detekt:DsRawValue', 'IzzyDs.DsRawValue', 'compose-rules.ModifierMissing', 'detekt:Compose:ModifierMissing']) {
      expect(kt(`@Suppress("${id}")\nfun f() {}`, on)).toHaveLength(1);
    }
  });

  it('does not take a reason from a trailing comment on a code line above', () => {
    const found = kt('val x = 1 // izzy-ds: other\n@Suppress("DsRawValue")\nfun f() {}');
    expect(found[0]!.suppression!.reason).toBeUndefined();
  });

  it('handles several annotations and lines in one file', () => {
    const found = kt('@file:Suppress("all")\npackage a\n@Suppress("DsTokenUse")\nfun f() {}\n//noinspection HardcodedText\n');
    expect(found.map((f) => f.line)).toEqual([1, 3, 5]);
  });
});

describe('findXmlSuppressions', () => {
  const xml = (src: string, ids = base) => findXmlSuppressions('app/res/layout/a.xml', src, ids);
  it('reads a tools:ignore value split over lines', () => {
    const found = xml('<TextView tools:ignore="UnusedResources,\n    HardcodedText" />');
    expect(found.map((f) => f.line)).toEqual([1]);
  });
  it('takes a reason from the line above only when that comment stands alone', () => {
    const found = xml('<View /> <!-- izzy-ds: not mine -->\n<TextView tools:ignore="HardcodedText" />');
    expect(found[0]!.suppression).toEqual({ marker: 'tools:ignore="HardcodedText"' });
  });
  it('reports tools:ignore with a reason on the line above', () => {
    const found = xml('<LinearLayout>\n  <!-- izzy-ds: decorative label -->\n  <TextView tools:ignore="HardcodedText" />\n</LinearLayout>');
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      rule: 'android/inline-suppression',
      scope: 'android',
      stage: 'source',
      file: 'app/res/layout/a.xml',
      line: 3,
      snippet: 'tools:ignore="HardcodedText"',
      suppression: { marker: 'tools:ignore="HardcodedText"', reason: 'decorative label' },
    });
  });
  it('reports <!--suppress -->', () => {
    const found = xml('<root>\n<!--suppress HardcodedText -->\n<TextView/>\n</root>');
    expect(found).toHaveLength(1);
    expect(found[0]!.line).toBe(2);
    expect(found[0]!.suppression!.reason).toBeUndefined();
  });
  it('ignores other ids', () => {
    expect(xml('<TextView tools:ignore="MissingTranslation" />')).toEqual([]);
  });
  it('finds one of several ids and honours the lint pack', () => {
    expect(xml('<A tools:ignore="MissingTranslation,HardcodedText" />')).toHaveLength(1);
    expect(xml('<A tools:ignore="ComposeM2Api" />')).toHaveLength(0);
    expect(xml('<A tools:ignore="ComposeM2Api" />', suppressionIds(opts({ composeLints: true })))).toHaveLength(1);
  });
  it('reads single-quoted tools:ignore', () => {
    const found = xml("<A tools:ignore='HardcodedText' />");
    expect(found).toHaveLength(1);
    expect(found[0]!.suppression!.marker).toBe("tools:ignore='HardcodedText'");
  });
  it('refuses foreign qualifiers in XML', () => {
    expect(xml('<A tools:ignore="lint:HardcodedText" />')).toEqual([]);
    expect(xml('<!--suppress com.acme.HardcodedText -->')).toEqual([]);
  });
  it('does not read tools:ignore inside a comment', () => {
    expect(xml('<!-- tools:ignore="HardcodedText" -->\n<A/>')).toEqual([]);
  });
});
