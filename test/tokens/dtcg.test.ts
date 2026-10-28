// Token documents, names and values in this suite are test inputs written for these tests. None of them is a real
// brand's token; the font families are CSS generic family names. DTCG facts are from the Format Module 2025.10
// (designtokens.org/TR/2025.10/format) and the Color Module 2025.10 (designtokens.org/TR/2025.10/color).
import { describe, expect, it } from 'vitest';
import type { DtcgType } from '../../src/core/names.js';
import {
  FONT_WEIGHT_ALIASES,
  RESERVED_SEGMENTS,
  SUB_TYPES,
  TOKEN_EXTENSION,
  parseAlias,
  parseTokenDocument,
  validateValue,
} from '../../src/tokens/dtcg.js';
import { TokenSourceError } from '../../src/tokens/errors.js';

const FILE = 'tokens/x.tokens.json';
const tier = (t: string) => ({ [TOKEN_EXTENSION]: { tier: t } });

function rejection(json: unknown): TokenSourceError {
  let err: unknown;
  try {
    parseTokenDocument(json, FILE);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(TokenSourceError);
  const e = err as TokenSourceError;
  expect(e.file).toBe(FILE);
  return e;
}

function expectRejectedAt(json: unknown, at: string, ...words: string[]): void {
  const e = rejection(json);
  expect(e.path).toBe(at);
  expect(e.message.startsWith(`${FILE}: ${at}: `), e.message).toBe(true);
  for (const w of words) expect(e.message).toContain(w);
}

describe('parseTokenDocument', () => {
  it('flattens groups into dotted names', () => {
    const doc = {
      color: {
        $type: 'color',
        $extensions: { 'agency.izzy.ds': { tier: 'semantic' } },
        text: { default: { $value: '{palette.neutral.950}' } },
      },
    };
    expect(parseTokenDocument(doc, FILE)).toEqual([
      { name: 'color.text.default', file: 'tokens/x.tokens.json', groupType: 'color', tier: 'semantic', value: '{palette.neutral.950}' },
    ]);
  });

  it('reports the own $type and the nearest group $type, in document order', () => {
    const doc = {
      size: {
        $type: 'dimension',
        $extensions: tier('primitive'),
        icon: {
          $type: 'number',
          sm: { $value: 1 },
          md: { $type: 'dimension', $value: { value: 2, unit: 'px' } },
        },
        gap: { $value: { value: 4, unit: 'px' } },
      },
    };
    expect(parseTokenDocument(doc, FILE)).toEqual([
      { name: 'size.icon.sm', file: FILE, groupType: 'number', tier: 'primitive', value: 1 },
      { name: 'size.icon.md', file: FILE, type: 'dimension', groupType: 'number', tier: 'primitive', value: { value: 2, unit: 'px' } },
      { name: 'size.gap', file: FILE, groupType: 'dimension', tier: 'primitive', value: { value: 4, unit: 'px' } },
    ]);
  });

  it("a token's own tier overrides its group's", () => {
    const doc = {
      radius: {
        $type: 'dimension',
        $extensions: tier('primitive'),
        '1': { $value: { value: 4, unit: 'px' } },
        control: { $value: '{radius.1}', $extensions: tier('semantic') },
        card: { $extensions: tier('component'), edge: { $value: '{radius.1}' } },
      },
    };
    const tiers = Object.fromEntries(parseTokenDocument(doc, FILE).map((t) => [t.name, t.tier]));
    expect(tiers).toEqual({ 'radius.1': 'primitive', 'radius.control': 'semantic', 'radius.card.edge': 'component' });
  });

  it("reads a group's $type and tier even when they come after its children", () => {
    const doc = {
      color: {
        text: { default: { $value: '{palette.neutral.950}' } },
        $type: 'color',
        $extensions: tier('semantic'),
      },
    };
    expect(parseTokenDocument(doc, FILE)).toEqual([
      { name: 'color.text.default', file: FILE, groupType: 'color', tier: 'semantic', value: '{palette.neutral.950}' },
    ]);
  });

  it('leaves type, groupType and tier out when the document gives none', () => {
    const [token] = parseTokenDocument({ a: { b: { $value: 1 } } }, FILE);
    expect(Object.keys(token!)).toEqual(['name', 'file', 'value']);
    expect(token).toEqual({ name: 'a.b', file: FILE, value: 1 });
  });

  it('accepts root $description and $schema, and token $description, $deprecated, $extensions', () => {
    const doc = {
      $schema: './test-input.schema.json',
      $description: 'Test input for izzy-ds tests. Not a real brand.',
      motion: {
        $type: 'duration',
        $description: 'A group description',
        $deprecated: false,
        $extensions: { ...tier('semantic'), 'org.example.tool': { note: 'kept, not read' } },
        fast: {
          $value: { value: 150, unit: 'ms' },
          $description: 'A token description',
          $deprecated: true,
          $extensions: { 'org.example.tool': 42 },
        },
        slow: { $value: { value: 300, unit: 'ms' }, $deprecated: 'use motion.fast' },
      },
    };
    expect(parseTokenDocument(doc, FILE)).toEqual([
      { name: 'motion.fast', file: FILE, groupType: 'duration', tier: 'semantic', value: { value: 150, unit: 'ms' } },
      { name: 'motion.slow', file: FILE, groupType: 'duration', tier: 'semantic', value: { value: 300, unit: 'ms' } },
    ]);
  });

  it('returns null-prototype copies, never the input objects', () => {
    const value = { color: { colorSpace: 'srgb', components: [0, 0, 0] }, position: 0 };
    const doc = { fill: { $type: 'gradient', $extensions: tier('semantic'), edge: { $value: [value] } } };
    const [token] = parseTokenDocument(doc, FILE);
    expect(Object.getPrototypeOf(token)).toBeNull();
    const stops = token!.value as Record<string, any>[];
    expect(Array.isArray(stops)).toBe(true);
    expect(stops[0]).not.toBe(value);
    expect(Object.getPrototypeOf(stops[0])).toBeNull();
    expect(Object.getPrototypeOf(stops[0]!.color)).toBeNull();
    expect(Array.isArray(stops[0]!.color.components)).toBe(true);
    value.color.components[0] = 1;
    expect(stops[0]!.color.components).toEqual([0, 0, 0]);
  });

  it('rejects a name outside the grammar, naming file and path', () => {
    const leaf = { $type: 'number', $value: 1 };
    expectRejectedAt({ Color: { text: leaf } }, 'Color', '"Color"', '^[a-z][a-z0-9-]*(\\.[a-z0-9-]+)*$');
    expectRejectedAt({ color: { text_default: leaf } }, 'color.text_default', '"text_default"');
    expectRejectedAt({ '1x': leaf }, '1x', '"1x"');
    expectRejectedAt({ color: { 'text.default': leaf } }, 'color["text.default"]', '"."');
  });

  it('rejects the reserved segments constructor and prototype', () => {
    expect(RESERVED_SEGMENTS).toEqual(['constructor', 'prototype']);
    const leaf = { $type: 'number', $value: 1 };
    expectRejectedAt({ color: { constructor: leaf } }, 'color.constructor', '"constructor"', 'reserved');
    expectRejectedAt({ prototype: { a: leaf } }, 'prototype', '"prototype"', 'reserved');
  });

  it('rejects __proto__, constructor and prototype keys anywhere, including inside $value and $extensions', () => {
    // JSON.parse makes "__proto__" an own key, as reading a token file does.
    expectRejectedAt(JSON.parse('{"color":{"__proto__":{"a":{"$type":"number","$value":1}}}}'), 'color.__proto__', '"__proto__"');
    expectRejectedAt(
      JSON.parse('{"a":{"b":{"$type":"dimension","$value":{"value":1,"unit":"px","__proto__":{"polluted":true}}}}}'),
      'a.b.$value.__proto__',
      '"__proto__"',
    );
    expectRejectedAt(
      JSON.parse('{"a":{"b":{"$type":"shadow","$value":[{"constructor":{"prototype":{"polluted":true}}}]}}}'),
      'a.b.$value[0].constructor',
      '"constructor"',
    );
    expectRejectedAt(
      JSON.parse('{"a":{"$extensions":{"org.example.tool":{"prototype":1}},"b":{"$type":"number","$value":1}}}'),
      'a.$extensions["org.example.tool"].prototype',
      '"prototype"',
    );
    expectRejectedAt(JSON.parse('{"__proto__":{"$type":"number","$value":1}}'), '__proto__', '"__proto__"');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('rejects unknown $-keys', () => {
    expectRejectedAt({ a: { b: { $type: 'number', $value: 1, $unit: 'px' } } }, 'a.b.$unit', 'unknown', '"$unit"');
    expectRejectedAt({ a: { $types: 'number', b: { $value: 1 } } }, 'a.$types', 'unknown', '"$types"');
    expectRejectedAt({ a: { $schema: './x.json', b: { $type: 'number', $value: 1 } } }, 'a.$schema', 'unknown', '"$schema"');
  });

  it('rejects $extends, $root and $ref objects', () => {
    const leaf = { $type: 'number', $value: 1 };
    expectRejectedAt({ base: { b: leaf }, a: { $extends: '{base}', c: leaf } }, 'a.$extends', 'not supported by izzy-ds');
    expectRejectedAt({ a: { $type: 'number', $root: { $value: 1 } } }, 'a.$root', 'not supported by izzy-ds');
    expectRejectedAt({ a: { b: { $ref: '#/c' } }, c: leaf }, 'a.b.$ref', 'not supported by izzy-ds');
    expectRejectedAt({ a: { b: { $type: 'number', $value: { $ref: '#/c/$value' } } }, c: leaf }, 'a.b.$value.$ref', 'not supported by izzy-ds');
    expectRejectedAt(
      {
        type: {
          $type: 'typography',
          body: {
            $value: {
              fontFamily: { $ref: '#/font/$value' },
              fontSize: { value: 16, unit: 'px' },
              fontWeight: 400,
              letterSpacing: { value: 0, unit: 'px' },
              lineHeight: 1.5,
            },
          },
        },
      },
      'type.body.$value.fontFamily.$ref',
      'not supported by izzy-ds',
    );
  });

  it('rejects a reference as a whole composite element (a shadow layer or gradient stop)', () => {
    const notSupported = 'a reference as a whole composite element (a shadow layer or gradient stop) is not supported by izzy-ds';
    expectRejectedAt({ shadow: { $type: 'shadow', layered: { $value: ['{shadow.base}', shadow] } } }, 'shadow.layered.$value[0]', notSupported, '"{shadow.base}"');
    expectRejectedAt({ fill: { edge: { $type: 'gradient', $value: [{ color: black, position: 0 }, '{fill.stop}'] } } }, 'fill.edge.$value[1]', notSupported);
  });

  it('keeps references as primitive items (dashArray), whole values and composite properties', () => {
    // Format §9.3 allows dimension references in dashArray. "2px" is not a 2025.10 dimension; parsing leaves values to
    // validateValue after resolution.
    const ok = {
      line: { $type: 'strokeStyle', dash: { $value: { dashArray: ['{size.dash}', '2px'] } } },
      shadow: { $type: 'shadow', raised: { $value: '{shadow.base}' } },
      type: { $type: 'typography', body: { $value: { ...typography, fontFamily: '{font.body}', fontSize: '{font.size.3}' } } },
    };
    const tokens = parseTokenDocument(ok, FILE);
    expect(tokens.map((t) => t.name)).toEqual(['line.dash', 'shadow.raised', 'type.body']);
    expect(tokens[0]!.value).toEqual({ dashArray: ['{size.dash}', '2px'] });
  });

  it('rejects a reference inside a fontFamily list, and keeps a whole-value fontFamily reference', () => {
    const notSupported = 'a reference inside a fontFamily list is not supported by izzy-ds; reference the whole value';
    expectRejectedAt({ font: { $type: 'fontFamily', body: { $value: ['{font.brand}', 'sans-serif'] } } }, 'font.body.$value[0]', notSupported, '"{font.brand}"');
    expectRejectedAt(
      { type: { $type: 'typography', body: { $value: { ...typography, fontFamily: ['serif', '{font.brand}'] } } } },
      'type.body.$value.fontFamily[1]',
      notSupported,
    );
    const [token] = parseTokenDocument({ font: { $type: 'fontFamily', body: { $value: '{font.brand}' } } }, FILE);
    expect(token!.value).toBe('{font.brand}');
    expect(parseAlias(token!.value as string)).toBe('font.brand');
  });

  it('rejects nesting deeper than 64 levels with a TokenSourceError, not a stack overflow', () => {
    const deepGroups = JSON.parse(`${'{"a":'.repeat(10_000)}{"$type":"number","$value":1}${'}'.repeat(10_000)}`);
    expectRejectedAt(deepGroups, Array.from({ length: 65 }, () => 'a').join('.'), 'nests deeper than 64 levels');
    const deepValue = JSON.parse(`{"a":{"b":{"$type":"number","$value":${'['.repeat(10_000)}1${']'.repeat(10_000)}}}}`);
    expectRejectedAt(deepValue, `a.b.$value${'[0]'.repeat(62)}`, 'nests deeper than 64 levels');
  });

  it('rejects a token that also has child keys', () => {
    expectRejectedAt({ a: { b: { $type: 'number', $value: 1, c: { $value: 2 } } } }, 'a.b', '"c"', 'both a token and a group');
  });

  it('rejects a tier outside primitive|semantic|component', () => {
    const leaf = { $type: 'number', $value: 1 };
    expectRejectedAt({ a: { $extensions: tier('base'), b: leaf } }, 'a.$extensions["agency.izzy.ds"].tier', '"base"', 'primitive, semantic, component');
    expectRejectedAt({ a: { b: { ...leaf, $extensions: tier('Semantic') } } }, 'a.b.$extensions["agency.izzy.ds"].tier', '"Semantic"');
    expectRejectedAt({ a: { $extensions: { [TOKEN_EXTENSION]: { tier: 'semantic', level: 2 } }, b: leaf } }, 'a.$extensions["agency.izzy.ds"].level', 'unknown');
    expectRejectedAt({ a: { $extensions: { [TOKEN_EXTENSION]: 'semantic' }, b: leaf } }, 'a.$extensions["agency.izzy.ds"]', 'object');
  });

  it('rejects a $type outside the 13 DTCG types', () => {
    expectRejectedAt({ a: { $type: 'colour', b: { $value: 1 } } }, 'a.$type', '"colour"', 'typography');
    expectRejectedAt({ a: { b: { $type: 'string', $value: 'x' } } }, 'a.b.$type', '"string"');
  });

  it('rejects malformed documents and properties', () => {
    for (const doc of [null, [], 'tokens', 3]) {
      const e = rejection(doc);
      expect(e.path).toBeUndefined();
      expect(e.message).toContain('JSON object');
    }
    expectRejectedAt({ a: { b: 5 } }, 'a.b', 'token', 'group');
    expectRejectedAt({ a: { b: [1] } }, 'a.b', 'token', 'group');
    expectRejectedAt({ a: { $description: 5, b: { $type: 'number', $value: 1 } } }, 'a.$description', 'string');
    expectRejectedAt({ a: { b: { $type: 'number', $value: 1, $deprecated: 1 } } }, 'a.b.$deprecated', 'boolean or a string');
    expectRejectedAt({ a: { $extensions: [], b: { $type: 'number', $value: 1 } } }, 'a.$extensions', 'object');
  });
});

describe('parseAlias', () => {
  it('reads a whole-string reference', () => {
    expect(parseAlias('{a.b}')).toBe('a.b');
    expect(parseAlias('{palette.neutral.950}')).toBe('palette.neutral.950');
  });

  it('returns null for a string with no braces', () => {
    expect(parseAlias('plain')).toBeNull();
    expect(parseAlias('')).toBeNull();
  });

  it('throws a plain Error on any other use of braces', () => {
    for (const s of ['a {b}', '{a}{b}', '{a', 'b}', '{}', '{A.b}', '{a..b}', ' {a.b}']) {
      let err: unknown;
      try {
        parseAlias(s);
      } catch (e) {
        err = e;
      }
      expect(err, s).toBeInstanceOf(Error);
      expect(err, s).not.toBeInstanceOf(TokenSourceError);
      expect((err as Error).message, s).toContain(JSON.stringify(s));
    }
  });
});

const px = (value: number) => ({ value, unit: 'px' });
const ms = (value: number) => ({ value, unit: 'ms' });
const black = { colorSpace: 'srgb', components: [0, 0, 0] };
const typography = { fontFamily: ['system-ui', 'sans-serif'], fontSize: px(16), fontWeight: 400, letterSpacing: px(0), lineHeight: 1.5 };
const shadow = { color: { ...black, alpha: 0.5 }, offsetX: px(0), offsetY: px(2), blur: px(4), spread: px(0) };
const border = { color: black, width: px(1), style: 'solid' };
const transition = { duration: ms(150), delay: ms(0), timingFunction: [0.4, 0, 0.2, 1] };
function without<T extends object>(o: T, key: keyof T): Partial<T> {
  const copy = { ...o };
  delete copy[key];
  return copy;
}
const eachMissing = <T extends object>(o: T): [unknown, string][] => (Object.keys(o) as (keyof T & string)[]).map((k) => [without(o, k), k]);

// valid: validateValue returns null. invalid: [value, a word the message must contain].
const CASES: Record<DtcgType, { valid: unknown[]; invalid: [unknown, string][] }> = {
  color: {
    valid: [
      { colorSpace: 'srgb', components: [1, 0, 'none'] },
      { colorSpace: 'oklch', components: [0.7, 0.1, 50], alpha: 0.5, hex: '#aabbcc' },
      { colorSpace: 'hsl', components: ['none', 0, 100] },
      { colorSpace: 'lab', components: [50, -160, 160] },
      { colorSpace: 'xyz-d50', components: [0, 1, 0.5], alpha: 0 },
    ],
    invalid: [
      [{ colorSpace: 'cmyk', components: [0, 0, 0] }, 'colorSpace'],
      [{ colorSpace: 'srgb', components: [1.2, 0, 0] }, 'components[0]'],
      [{ colorSpace: 'hsl', components: [0, 101, 50] }, 'saturation'],
      [{ colorSpace: 'srgb', components: [0, 0, 0], alpha: 1.5 }, 'alpha'],
      [{ colorSpace: 'srgb', components: [1, 1, 1], hex: '#fff' }, 'hex'],
      [{ colorSpace: 'oklch', components: [0.5, 0.1, 360] }, 'components[2]'],
      [{ colorSpace: 'lch', components: [50, -1, 0] }, 'chroma'],
      [{ colorSpace: 'oklab', components: [1.1, 0, 0] }, 'lightness'],
      [{ colorSpace: 'srgb', components: [0, 0] }, 'components'],
      [{ colorSpace: 'srgb', components: [0, 0, 'None'] }, 'components[2]'],
      [{ colorSpace: 'srgb', components: [0, 0, 0], space: 'srgb' }, '"space"'],
      [{ colorSpace: 'srgb' }, 'components'],
      ['#000000', 'object'],
    ],
  },
  dimension: {
    valid: [{ value: -2, unit: 'px' }, { value: 0.5, unit: 'rem' }],
    invalid: [
      [{ value: 2, unit: 'em' }, 'unit'],
      [{ value: 2 }, 'unit'],
      [{ value: '2', unit: 'px' }, 'value'],
    ],
  },
  fontFamily: {
    valid: ['serif', ['system-ui', 'sans-serif']],
    invalid: [
      [[], 'at least 1'],
      ['', 'empty'],
      [[400], '[0]'],
      [['{font.brand}', 'sans-serif'], 'a reference inside a fontFamily list is not supported by izzy-ds'],
    ],
  },
  fontWeight: {
    valid: [1, 1000, 'semi-bold', 350.5],
    invalid: [
      [0, '1000'],
      [1001, '1000'],
      ['Bold', '"Bold"'],
      ['toString', '"toString"'],
      ['constructor', '"constructor"'],
    ],
  },
  duration: {
    valid: [{ value: 150, unit: 'ms' }, { value: 1.5, unit: 's' }],
    invalid: [
      [{ value: 1, unit: 'min' }, 'unit'],
      [{ unit: 'ms' }, 'value'],
    ],
  },
  cubicBezier: {
    valid: [[0.4, -0.5, 0.2, 1.5], [0, 0, 1, 1]],
    invalid: [
      [[1.2, 0, 0.2, 1], '[0]'],
      [[0.4, 0, -0.1, 1], '[2]'],
      [[0.4, 0, 0.2], '4'],
      [[0.4, 0, 0.2, 1, 0], '4'],
    ],
  },
  number: {
    valid: [1.5, 0, -3],
    invalid: [
      [Number.NaN, 'number'],
      [Number.POSITIVE_INFINITY, 'number'],
      ['1', 'number'],
    ],
  },
  strokeStyle: {
    valid: ['dashed', 'solid', { dashArray: [px(4), px(2)], lineCap: 'round' }],
    invalid: [
      ['wavy', '"wavy"'],
      [{ dashArray: [px(4)], lineCap: 'flat' }, 'lineCap'],
      [{ dashArray: [{ value: 4, unit: 'pt' }], lineCap: 'butt' }, 'dashArray[0].unit'],
      [{ dashArray: [px(4)] }, 'lineCap'],
    ],
  },
  border: {
    valid: [border, { ...border, style: { dashArray: [px(2)], lineCap: 'square' } }],
    invalid: [...eachMissing(border), [{ ...border, style: 'wavy' }, 'style']],
  },
  transition: {
    valid: [transition],
    invalid: [...eachMissing(transition), [{ ...transition, timingFunction: [1.2, 0, 0, 1] }, 'timingFunction[0]']],
  },
  shadow: {
    valid: [shadow, [shadow, { ...shadow, inset: true }], { ...shadow, inset: false }],
    invalid: [
      [without(shadow, 'spread'), 'spread'],
      [[shadow, without(shadow, 'blur')], '[1].blur'],
      [{ ...shadow, inset: 'yes' }, 'inset'],
      [[], 'at least 1'],
    ],
  },
  gradient: {
    valid: [[{ color: black, position: 0 }, { color: black, position: 1.5 }]],
    invalid: [
      [[], 'at least 1'],
      [[{ color: black }], '[0].position'],
      [{ color: black, position: 0 }, 'list'],
    ],
  },
  typography: {
    valid: [typography, { ...typography, fontFamily: 'serif', fontWeight: 'bold' }],
    invalid: [...eachMissing(typography), [{ ...typography, fontWeight: 'Bold' }, 'fontWeight']],
  },
};

describe('validateValue', () => {
  for (const [type, { valid, invalid }] of Object.entries(CASES) as [DtcgType, (typeof CASES)[DtcgType]][]) {
    it(type, () => {
      for (const v of valid) expect(validateValue(type, v), JSON.stringify(v)).toBeNull();
      for (const [v, word] of invalid) {
        const message = validateValue(type, v);
        expect(message, JSON.stringify(v)).toEqual(expect.any(String));
        expect(message, JSON.stringify(v)).toContain(word);
      }
    });
  }

  it('checks every one of the 14 colour spaces', () => {
    const spaces = ['srgb', 'srgb-linear', 'hsl', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d65', 'xyz-d50'];
    for (const colorSpace of spaces) expect(validateValue('color', { colorSpace, components: [0, 0, 0] }), colorSpace).toBeNull();
    for (const colorSpace of ['srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz-d65', 'xyz-d50'])
      expect(validateValue('color', { colorSpace, components: [0, 1.01, 0] }), colorSpace).toContain('components[1]');
    for (const colorSpace of ['hsl', 'hwb'])
      expect(validateValue('color', { colorSpace, components: [0, 0, 100.5] }), colorSpace).toContain('components[2]');
    for (const colorSpace of ['lab', 'lch'])
      expect(validateValue('color', { colorSpace, components: [100.5, 0, 0] }), colorSpace).toContain('components[0]');
  });

  it('accepts the values parseTokenDocument returns', () => {
    const doc = { shadow: { $type: 'shadow', raised: { $value: [shadow] } } };
    const [token] = parseTokenDocument(doc, FILE);
    expect(validateValue('shadow', token!.value)).toBeNull();
  });
});

describe('FONT_WEIGHT_ALIASES', () => {
  it('is the Format §8.4 table', () => {
    expect(FONT_WEIGHT_ALIASES).toEqual({
      thin: 100,
      hairline: 100,
      'extra-light': 200,
      'ultra-light': 200,
      light: 300,
      normal: 400,
      regular: 400,
      book: 400,
      medium: 500,
      'semi-bold': 600,
      'demi-bold': 600,
      bold: 700,
      'extra-bold': 800,
      'ultra-bold': 800,
      black: 900,
      heavy: 900,
      'extra-black': 950,
      'ultra-black': 950,
    });
    expect(Object.isFrozen(FONT_WEIGHT_ALIASES)).toBe(true);
    expect(Object.getPrototypeOf(FONT_WEIGHT_ALIASES)).toBeNull();
    for (const name of Object.keys(FONT_WEIGHT_ALIASES)) expect(validateValue('fontWeight', name), name).toBeNull();
  });
});

describe('SUB_TYPES', () => {
  it('types the properties of each composite', () => {
    expect(SUB_TYPES).toEqual({
      typography: { fontFamily: 'fontFamily', fontSize: 'dimension', fontWeight: 'fontWeight', letterSpacing: 'dimension', lineHeight: 'number' },
      shadow: { color: 'color', offsetX: 'dimension', offsetY: 'dimension', blur: 'dimension', spread: 'dimension' },
      border: { color: 'color', width: 'dimension', style: 'strokeStyle' },
      transition: { duration: 'duration', delay: 'duration', timingFunction: 'cubicBezier' },
      gradient: { color: 'color', position: 'number' },
      strokeStyle: { dashArray: 'dimension' },
    });
    expect(SUB_TYPES.typography!.constructor).toBeUndefined();
  });
});
