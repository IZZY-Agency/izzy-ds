import { describe, expect, it } from 'vitest';
import { androidOptionsSchema, type AndroidOptions } from '../../../src/adapters/android/options.js';
import {
  COMPOSE_LINTS_IDS,
  COMPOSE_RULES_IDS,
  findKotlinSuppressions,
  findXmlSuppressions,
  kitFileSuppressions,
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
    expect(base.kotlin).toEqual(['IzzyDs', 'DsTokenUse', 'DsRawValue', 'DsHardcodedText', 'DsUnparsableSource', 'all', 'ALL', 'All']);
    expect(base.lint).toEqual(['HardcodedText', 'AndroidLintHardcodedText', 'all']);
  });
  // the spellings both detekt engines accept (evidence of PR #123's first review; real runs in detekt.real.test.ts)
  it.each(['ALL', 'All', 'Detekt:DsRawValue', 'DETEKT.IzzyDs.DsRawValue', 'detekt:detekt.DsRawValue', 'IzzyDs.detekt:DsRawValue'])('reports @Suppress("%s")', (sp) => {
    const src = `// test input\n@Suppress("${sp}")\nval gap = 13.dp\n`;
    expect(findKotlinSuppressions('A.kt', src, base)).toHaveLength(1);
  });
  it('G03: a quote inside a raw string is dropped after the detekt prefix, as both engines do (detekt.real.test.ts)', () => {
    expect(kt('// test input\n@Suppress("""Ds"RawValue""")\nval a = 13.dp\n').map((f) => [f.line, f.message])).toEqual([[2, '@Suppress("""Ds"RawValue""") suppresses DsRawValue']]);
    expect(kitFileSuppressions('// test input\n@file:Suppress("""Izzy"Ds""")\npackage p\n')).toEqual(['IzzyDs']);
    // the prefix is stripped before the quotes go, so a quote between `detekt` and `.` keeps it: not honoured
    expect(kt('// test input\n@Suppress("""detekt"."DsRawValue""")\nval a = 13.dp\n')).toEqual([]);
    // an escaped quote leaves its backslash: not honoured
    expect(kt('// test input\n@Suppress("Ds\\"RawValue")\nval a = 13.dp\n')).toEqual([]);
  });

  it('G04: spaces, newlines and comments around a use-site target\'s colon, reported at the original @', () => {
    const cases: [string, boolean][] = [
      ['@file: Suppress("DsRawValue")', true],
      ['@file :Suppress("DsRawValue")', true],
      ['@file:\nSuppress("DsRawValue")', true],
      ['@file: /* why */ Suppress("DsRawValue")', true],
      ['@file /* a */ : // b\n  [Suppress("DsRawValue")]', true],
      ['@property: Suppress("DsRawValue")', false],
      ['@get: [Suppress("DsRawValue")]', false],
      ['@property:/* why */\nSuppress("DsRawValue")', false],
    ];
    for (const [marker, fileLevel] of cases) {
      const src = fileLevel ? `// test input\n${marker}\npackage p\n` : `// test input\npackage p\n\n${marker}\nval a = 13.dp\n`;
      const found = kt(src);
      expect({ marker, found: found.map((f) => [f.line, f.snippet]) }).toEqual({ marker, found: [[fileLevel ? 2 : 4, marker]] });
      expect({ marker, kit: kitFileSuppressions(src) }).toEqual({ marker, kit: fileLevel ? ['DsRawValue'] : [] });
    }
    // a use-site target without an annotation after it is not a marker, and an unrelated annotation stays one
    expect(kt('// test input\n@file: JvmName("X")\npackage p\n')).toEqual([]);
  });

  it('G02: kitFileSuppressions takes the kit\'s own qualifier only; the markers keep the wider match', () => {
    const src = '// test input\n@file:Suppress("Compose.DsRawValue", "compose-rules:IzzyDs")\npackage p\n';
    expect(kitFileSuppressions(src)).toEqual([]);
    expect(kitFileSuppressions('// test input\n@file:Suppress("IzzyDs.DsRawValue", "detekt:IzzyDs:DsTokenUse")\npackage p\n')).toEqual(['DsRawValue', 'DsTokenUse']);
    expect(kt(src, suppressionIds(opts({ composeRules: true }))).map((f) => f.message)).toEqual(['@file:Suppress("Compose.DsRawValue", "compose-rules:IzzyDs") suppresses DsRawValue, IzzyDs']);
  });

  it('kitFileSuppressions names the kit ids of file-level markers only', () => {
    expect(kitFileSuppressions('// test input\n@file:Suppress("ALL")\npackage p\n')).toEqual(['ALL']);
    expect(kitFileSuppressions('// test input\n@file:[Suppress("detekt:IzzyDs") SuppressLint("x")]\npackage p\n')).toEqual(['IzzyDs']);
    expect(kitFileSuppressions('// test input\n@file:Suppress("ModifierMissing", "DsRawValue")\npackage p\n')).toEqual(['DsRawValue']);
    expect(kitFileSuppressions('// test input\npackage p\n@Suppress("all")\nval a = 1\n')).toEqual([]);
    expect(kitFileSuppressions('// test input\n@file:Suppress("ModifierMissing")\npackage p\n')).toEqual([]);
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

  it('reads the reason from the line above', () => {
    const above = kt('// izzy-ds: approved by S. Bozhko: legacy export\n@Suppress("DsRawValue")\nfun f() {}');
    expect(above[0]!.line).toBe(2);
    expect(above[0]!.suppression!.reason).toBe('approved by S. Bozhko: legacy export');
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

describe('A15 Kotlin annotation forms', () => {
  it.each([
    ['@android.annotation.SuppressLint("HardcodedText")', ['HardcodedText']],
    ['@kotlin.Suppress("DsTokenUse")', ['DsTokenUse']],
    ['@java.lang.SuppressWarnings("DsRawValue")', ['DsRawValue']],
    ['@file:[Suppress("DsTokenUse")]', ['DsTokenUse']],
    ['@[Composable Suppress("DsRawValue") android.annotation.SuppressLint("HardcodedText")]', ['DsRawValue', 'HardcodedText']],
    ['@field:[SuppressLint("HardcodedText")]', ['HardcodedText']],
    ['@Suppress(names = ["DsRawValue"])', ['DsRawValue']],
    ['@Suppress("""DsRawValue""")', ['DsRawValue']],
  ])('reports %s', (marker, hits) => {
    const found = kt(`package a\n\n${marker}\nfun f() {}\n`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 3, snippet: marker, suppression: { marker }, message: `${marker} suppresses ${hits.join(', ')}` });
  });

  it('reads the ids from string arguments only, never from comments inside the annotation', () => {
    expect(kt('@Suppress("Unrelated" /* "DsRawValue" */)\nfun f() {}')).toEqual([]);
    expect(kt('@Suppress(\n  "Unrelated", // "DsRawValue"\n)\nfun f() {}')).toEqual([]);
    expect(kt('@[Suppress("Unrelated") /* Suppress("DsRawValue") */]\nfun f() {}')).toEqual([]);
  });

  it('refuses annotations that are not the suppression annotations', () => {
    expect(kt('@com.acme.Suppress("DsRawValue")\nfun f() {}')).toEqual([]);
    expect(kt('@[com.acme.SuppressLint("HardcodedText")]\nfun f() {}')).toEqual([]);
    expect(kt('@MySuppress("DsRawValue")\nfun f() {}')).toEqual([]);
  });
});

describe('A16 a reason is a comment line alone above the marker', () => {
  it('gives no reason from a trailing comment on the marker line', () => {
    const found = kt('@Suppress("DsRawValue") // izzy-ds: trailing\nfun f() {}');
    expect(found[0]!.suppression).toEqual({ marker: '@Suppress("DsRawValue")' });
  });
  it('gives no reason to either of two markers sharing a trailing comment', () => {
    const found = kt('class A(@get:Suppress("DsRawValue") val x: Int, @get:Suppress("DsTokenUse") val y: Int) // izzy-ds: both?\n');
    expect(found).toHaveLength(2);
    expect(found.map((f) => f.suppression!.reason)).toEqual([undefined, undefined]);
  });
  it('anchors a multiline annotation at its opening line: the closing line gives no reason', () => {
    const closing = kt('@Suppress(\n  "DsRawValue",\n) // izzy-ds: closing\nfun f() {}');
    expect(closing[0]!.suppression!.reason).toBeUndefined();
    const above = kt('// izzy-ds: above\n@Suppress(\n  "DsRawValue",\n)\nfun f() {}');
    expect(above[0]).toMatchObject({ line: 2, suppression: { reason: 'above' } });
  });
  it('gives no reason from a trailing comment after //noinspection', () => {
    const found = kt('//noinspection HardcodedText // izzy-ds: trailing\nfun f() {}');
    expect(found[0]!.suppression).toEqual({ marker: '//noinspection HardcodedText' });
  });
  it('gives no reason from a comment on the same line in XML', () => {
    const found = findXmlSuppressions('a.xml', '<TextView tools:ignore="HardcodedText" /> <!-- izzy-ds: same -->', base);
    expect(found[0]!.suppression!.reason).toBeUndefined();
  });
  it('anchors an XML attribute at its element start tag', () => {
    const src = '<root>\n  <!-- izzy-ds: decorative label -->\n  <TextView\n    android:text="x"\n    tools:ignore="HardcodedText" />\n</root>';
    const found = findXmlSuppressions('a.xml', src, base);
    expect(found[0]).toMatchObject({ line: 5, suppression: { reason: 'decorative label' } });
  });
});

describe('A17 XML markers come from real attributes and comment nodes', () => {
  const xml = (src: string, ids = base) => findXmlSuppressions('a.xml', src, ids);
  const TOOLS = 'http://schemas.android.com/tools';
  it('reads any prefix bound to the tools namespace', () => {
    const found = xml(`<root xmlns:t="${TOOLS}">\n  <A t:ignore="HardcodedText" />\n</root>`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ line: 2, suppression: { marker: 't:ignore="HardcodedText"' } });
  });
  it('ignores a tools prefix bound to another namespace', () => {
    expect(xml('<root xmlns:tools="urn:other">\n  <A tools:ignore="HardcodedText" />\n</root>')).toEqual([]);
  });
  it('honours the scope of a namespace declaration', () => {
    const src = `<root>\n  <a xmlns:t="${TOOLS}" t:ignore="HardcodedText" />\n  <b t:ignore="HardcodedText" />\n</root>`;
    expect(xml(src).map((f) => f.line)).toEqual([2]);
  });
  it('ignores CDATA and the text of other attributes', () => {
    expect(xml('<s><![CDATA[<A tools:ignore="HardcodedText"/> <!--suppress HardcodedText -->]]></s>')).toEqual([]);
    expect(xml(`<A xmlns:tools="${TOOLS}" android:text='tools:ignore="HardcodedText"' />`)).toEqual([]);
    expect(xml('<?pi tools:ignore="HardcodedText"?><A/>')).toEqual([]);
  });
  it('takes a reason only from a comment node', () => {
    const src = '<a><![CDATA[x\n<!-- izzy-ds: fake -->\n]]><A tools:ignore="HardcodedText" /></a>';
    const found = xml(src);
    expect(found).toHaveLength(1);
    expect(found[0]!.suppression!.reason).toBeUndefined();
  });
  it('keeps single-quoted and multiline attributes', () => {
    const found = xml(`<root xmlns:tools="${TOOLS}">\n<A tools:ignore='UnusedResources,\n  HardcodedText' />\n</root>`);
    expect(found).toHaveLength(1);
    expect(found[0]!.suppression!.marker).toBe("tools:ignore='UnusedResources,\n  HardcodedText'");
  });
});
