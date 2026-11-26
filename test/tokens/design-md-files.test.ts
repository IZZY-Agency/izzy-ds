// Token names, values and project names in this suite are test inputs, not a real brand: the fixture under
// test/fixtures/tokens/basic and the hand-written DESIGN.md and sidecar texts below.
import fs from 'node:fs';
import { DtcgEmitterHandler, lint } from '@google/design.md/linter';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  DesignMdError,
  isDesignMdDocument,
  isSidecarObject,
  locateFrontmatter,
  renderFrontmatter,
  renderSidecar,
  sidecarGeneratedPart,
  spliceFrontmatter,
} from '../../src/tokens/design-md/files.js';
import { projectDesignMd, type Projection } from '../../src/tokens/design-md/projection.js';
import { loadTokenSource } from '../../src/tokens/resolve.js';
import { copyFixture } from '../helpers/tokens-fixture.js';

let root: string;
let projection: Projection;
const meta = { name: 'Fixture System', description: 'Test input for izzy-ds tests. Not a real brand.' };

beforeAll(async () => {
  root = await copyFixture('basic');
  projection = projectDesignMd((await loadTokenSource(root, 'tokens')).set, meta);
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const between = (text: string): unknown => {
  const m = /^---\n([\s\S]*?)\n---\n$/.exec(text);
  if (m === null) throw new Error(`not a frontmatter block: ${text}`);
  return parse(m[1]!);
};

describe('renderFrontmatter', () => {
  it('renders the fixture projection', () => {
    expect(between(renderFrontmatter(projection.frontmatter))).toEqual({
      version: 'alpha',
      name: 'Fixture System',
      description: 'Test input for izzy-ds tests. Not a real brand.',
      colors: { 'action-primary': '#0066cc', 'surface-default': '#ffffff', 'text-default': '#333333', 'text-on-action': '#ffffff' },
      typography: { body: { fontFamily: 'system-ui, sans-serif', fontSize: '16px', fontWeight: '400', lineHeight: '1.5', letterSpacing: '0px' } },
      rounded: { control: '4px' },
      spacing: { 'inline-md': '12px' },
      components: { 'button-primary': { backgroundColor: '{colors.action-primary}', rounded: '{rounded.control}' } },
    });
  });

  it('omits empty sections', () => {
    const text = renderFrontmatter({ name: 'X', colors: { a: '#000000' }, typography: {}, rounded: {}, spacing: {}, components: {} });
    expect(between(text)).toEqual({ version: 'alpha', name: 'X', colors: { a: '#000000' } });
  });

  it('passes @google/design.md lint', () => {
    const report = lint(renderFrontmatter(projection.frontmatter));
    expect(report.summary.errors).toBe(0);
    const out = new DtcgEmitterHandler().execute(report.designSystem);
    expect(out.success).toBe(true);
    const data = (out as unknown as { data: { typography: { body: { $value: { lineHeight: number } } } } }).data;
    expect(data.typography.body.$value.lineHeight).toBe(1.5);
  });
});

describe('spliceFrontmatter', () => {
  const fm = '---\nversion: "alpha"\nname: "Y"\n---\n';
  const small = '---\nversion: "alpha"\nname: "X"\n---\n';

  it('returns the frontmatter alone for a missing file', () => {
    expect(spliceFrontmatter(null, small)).toBe(small);
  });

  it('puts the frontmatter before prose that has none', () => {
    expect(spliceFrontmatter('## Overview\n\nProse.\n', small)).toBe(`${small}## Overview\n\nProse.\n`);
  });

  it('keeps the prose byte-for-byte', () => {
    const body = '## Overview\r\n\r\n---\r\n\r\nNo trailing newline';
    const out = spliceFrontmatter(`﻿---\r\nname: x\r\n---\r\n${body}`, small);
    expect(out.startsWith('﻿---\n')).toBe(true);
    expect(Buffer.compare(Buffer.from(out.slice(out.length - body.length)), Buffer.from(body))).toBe(0);
    expect(out).toBe(`﻿${small}${body}`);
  });

  it('refuses an unterminated frontmatter', () => {
    expect(() => spliceFrontmatter('---\nname: x\n## Overview\n', small)).toThrow(DesignMdError);
  });

  it('is idempotent', () => {
    for (const x of [null, '## Overview\n\nProse.\n', '---\nname: x\n---\nBody\n']) {
      const once = spliceFrontmatter(x, fm);
      expect(spliceFrontmatter(once, fm)).toBe(once);
    }
  });
});

describe('spliceFrontmatter: never deletes prose', () => {
  const small = '---\nversion: "alpha"\nname: "X"\n---\n';
  const refuses = (x: string) => expect(() => spliceFrontmatter(x, small)).toThrow(DesignMdError);

  it('refuses a leading block that is prose (probe 1)', () => refuses('---\n\n# T\n\n---\nmore'));
  it('refuses a near-delimiter line inside the block (probe 2)', () => refuses('---\na\n--- \nprose\n---\nhr\n'));
  it('refuses `...` as a closing candidate', () => refuses('---\nname: x\n...\nprose\n'));
  it('refuses a block that is YAML but has no DESIGN.md key', () => refuses('---\nfoo: 1\n---\nbody\n'));
  it('refuses a block that is not a mapping', () => refuses('---\n- a\n- b\n---\nbody\n'));
  it('refuses a block with YAML errors', () => refuses('---\nname: [x\n---\nbody\n'));

  it('replaces an empty block', () => expect(spliceFrontmatter('---\n---\nBody\n', small)).toBe(`${small}Body\n`));
  it('replaces a valid block byte-exact', () =>
    expect(spliceFrontmatter('---\ncolors:\n  a: "#000000"\n---\nBody\n', small)).toBe(`${small}Body\n`));

  it('treats `---` at EOF as prose', () => expect(spliceFrontmatter('---', small)).toBe(`${small}---`));
  it('treats `--- ` as the first line as prose', () => expect(spliceFrontmatter('--- \nname: x\n---\nB', small)).toBe(`${small}--- \nname: x\n---\nB`));
  it('handles an LF open with a CRLF close', () => expect(spliceFrontmatter('---\nname: x\n---\r\nB\r\n', small)).toBe(`${small}B\r\n`));
  it('handles a CRLF open with an LF close', () => expect(spliceFrontmatter('---\r\nname: x\r\n---\nB\n', small)).toBe(`${small}B\n`));
  it('handles an empty file', () => expect(spliceFrontmatter('', small)).toBe(small));
  it('handles a close at EOF with no terminator', () => expect(spliceFrontmatter('---\nname: x\n---', small)).toBe(small));
});

describe('renderFrontmatter: YAML-hostile values', () => {
  const hostile = ['a: b', '#c', 'say "hi"', "it's", 'a\nb', '-a', '{z}', 'yes', 'null', '~', '', ' lead', '1e3', 'x y', '[a]', '*a', '&a', '!t', '%x', '@y', '`z', '|', '>', '? q', 'a #b', 'a:b', '0x1F', '1_000'];
  it('round-trips through yaml.parse', () => {
    const colors: Record<string, string> = {};
    const rounded: Record<string, string> = {};
    for (const [i, v] of hostile.entries()) {
      colors[v === '' ? `k${i}` : v] = v;
      rounded[`r${i}`] = v;
    }
    const text = renderFrontmatter({
      name: 'a: b',
      description: '#c\n"q"',
      colors,
      typography: {},
      rounded,
      spacing: {},
      components: { '-a': { backgroundColor: 'yes', 'x: y': '{z}' } },
    });
    const parsed = between(text) as Record<string, Record<string, unknown>>;
    expect(parsed.colors).toEqual(colors);
    expect(parsed.rounded).toEqual(rounded);
    expect((parsed as unknown as { name: string }).name).toBe('a: b');
    expect((parsed as unknown as { description: string }).description).toBe('#c\n"q"');
    expect(parsed.components).toEqual({ '-a': { backgroundColor: 'yes', 'x: y': '{z}' } });
  });
});

describe('renderSidecar', () => {
  const parseSidecar = (s: string) => JSON.parse(s) as Record<string, unknown>;
  const title = 'Design System: Fixture System';

  it("writes impeccable's schemaVersion 2 shape", () => {
    const text = renderSidecar(projection, title, null);
    const json = parseSidecar(text);
    expect(json.schemaVersion).toBe(2);
    expect(json.title).toBe(title);
    expect(Object.keys(json.extensions as object)).toEqual(['colorMeta', 'shadows', 'motion', 'breakpoints', 'nameMap', 'notProjected', 'permutations']);
    expect(json.components).toEqual([]);
    expect('generatedAt' in json).toBe(false);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('preserves impeccable-authored components and narrative', () => {
    const components = [{ name: 'X', kind: 'button', refersTo: 'button-primary', description: 'd', html: '<button></button>', css: '' }];
    const narrative = { northStar: 'Test input', rules: [] };
    const out = parseSidecar(renderSidecar(projection, title, JSON.stringify({ schemaVersion: 1, title: 'old', components, narrative })));
    expect(out.components).toEqual(components);
    expect(out.narrative).toEqual(narrative);
    expect(out.title).toBe(title);
    expect(out.schemaVersion).toBe(2);
  });

  it('preserves unknown top-level keys', () => {
    const existing = JSON.stringify({ zz: 1, generatedAt: '2026-10-01T00:00:00Z', narrative: { a: 1 } });
    const out = parseSidecar(renderSidecar(projection, title, existing));
    expect(Object.keys(out)).toEqual(['schemaVersion', 'title', 'extensions', 'components', 'narrative', 'generatedAt', 'zz']);
    expect(out.generatedAt).toBe('2026-10-01T00:00:00Z');
    expect(out.zz).toBe(1);
  });

  it('keeps a __proto__ key of an existing sidecar verbatim', () => {
    const existing = '{"__proto__": {"a": 1}, "zz": 2}';
    const text = renderSidecar(projection, title, existing);
    const out = JSON.parse(text) as Record<string, unknown>;
    expect(Object.hasOwn(out, '__proto__')).toBe(true);
    expect(JSON.stringify(Object.getOwnPropertyDescriptor(out, '__proto__')!.value)).toBe('{"a":1}');
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
  });

  it('treats unparseable existing JSON as absent', () => {
    expect(renderSidecar(projection, title, 'not json')).toBe(renderSidecar(projection, title, null));
    expect(renderSidecar(projection, title, '[]')).toBe(renderSidecar(projection, title, null));
  });

  // test inputs: member texts that a parse and re-serialise would change. An integer past 2^53, an exponent out of
  // double range, trailing-zero decimals, a duplicate key inside components, strings holding brackets, quotes and escapes.
  const components = '[\n    { "assetId": 9007199254740993, "a": 1, "a": 2, "s": "}\\"]{\\\\", "u": "\\u00e9" }\n  ]';
  const narrative = '{"scale": 1e400, "ratio": 1.0}';
  const extra = '[1.0, -0.0, 12345678901234567890123]';
  const odd = `{\n  "zz": ${extra},\n  "components": ${components},\n  "narrative":${narrative}, "schemaVersion": 1 }\n`;

  it('keeps each project-owned member as its source text, byte for byte', () => {
    const text = renderSidecar(projection, title, odd);
    expect(text).toContain(`\n  "components": ${components},\n`);
    expect(text).toContain(`\n  "narrative": ${narrative},\n`);
    expect(text.endsWith(`\n  "zz": ${extra}\n}\n`)).toBe(true);
    const out = parseSidecar(text);
    expect(Object.keys(out)).toEqual(['schemaVersion', 'title', 'extensions', 'components', 'narrative', 'zz']);
    expect(out.schemaVersion).toBe(2);
    expect(out.title).toBe(title);
    expect(out.extensions).toEqual(JSON.parse(JSON.stringify(projection.extensions)));
  });

  it('keeps the last of duplicate top-level members, as JSON.parse does, and a key as written', () => {
    const text = renderSidecar(projection, title, '{ "zz": 1.0, "components": [1.50], "n\\u0061rrative": "x", "zz": 2.0 }');
    expect(text).toContain('\n  "components": [1.50],\n');
    expect(text).toContain('\n  "n\\u0061rrative": "x",\n');
    expect(text).toContain('\n  "zz": 2.0\n');
    expect(text.match(/"zz"/g)).toHaveLength(1);
    expect(parseSidecar(text).narrative).toBe('x');
  });

  it('is unchanged when rendered over its own output', () => {
    const once = renderSidecar(projection, title, odd);
    expect(renderSidecar(projection, title, once)).toBe(once);
  });
});

describe('isSidecarObject', () => {
  // test inputs: sidecar texts that do and don't parse as a JSON object, each carrying a project-owned components list
  const cases: [string, boolean][] = [
    ['{ "components": [1] }', true],
    ['\n{ "components": [1] }\n', true],
    ['\uFEFF{ "components": [1] }', false],
    ['[{ "components": [1] }]', false],
    ['{ "components": [1] ', false],
    ['"{ \\"components\\": [1] }"', false],
    ['null', false],
    ['', false],
  ];

  it('accepts exactly the texts renderSidecar keeps the project part of', () => {
    for (const [text, isObject] of cases) {
      expect(isSidecarObject(text), JSON.stringify(text)).toBe(isObject);
      const components = JSON.parse(renderSidecar(projection, 'Design System: Fixture System', text)).components;
      expect(components, JSON.stringify(text)).toEqual(isObject ? [1] : []);
    }
  });
});

describe('sidecarGeneratedPart', () => {
  const title = 'Design System: Fixture System';
  const rendered = () => renderSidecar(projection, title, null);

  it('returns the header and extensions', () => {
    expect(sidecarGeneratedPart(rendered())).toEqual({
      schemaVersion: 2,
      title,
      extensions: JSON.parse(JSON.stringify(projection.extensions)),
    });
  });

  it('ignores formatting, components, narrative and generatedAt', () => {
    const base = sidecarGeneratedPart(rendered());
    const json = JSON.parse(rendered()) as Record<string, unknown>;
    expect(sidecarGeneratedPart(JSON.stringify(json))).toEqual(base);
    expect(sidecarGeneratedPart(JSON.stringify({ ...json, components: [{ name: 'X' }], narrative: { a: 1 }, generatedAt: 'now' }))).toEqual(base);
  });

  it('returns null when the text is not a JSON object', () => {
    expect(sidecarGeneratedPart('not json')).toBeNull();
    expect(sidecarGeneratedPart('[]')).toBeNull();
  });
});

// The stale-copy check judges a DESIGN.md off impeccable's lookup path only when it is a design-system document (W1
// Next.js run, M3 follow-up). The texts are test inputs.
describe('isDesignMdDocument', () => {
  it('recognises the kit-format frontmatter: a leading --- block with the generated version and name', () => {
    expect(isDesignMdDocument('---\nversion: "alpha"\nname: "Fixture"\n---\n\n# Prose\n')).toBe(true);
    expect(isDesignMdDocument('﻿---\r\nversion: "alpha"\r\nname: "Fixture"\r\ncolors:\r\n  "text": "#333333"\r\n---\r\n')).toBe(true);
  });

  it('refuses an ordinary markdown document, or a frontmatter block that is not the kit\'s', () => {
    expect(isDesignMdDocument('# Architecture\n\nHow the services talk to each other.\n')).toBe(false);
    expect(isDesignMdDocument('---\ntitle: "Architecture"\n---\n# Architecture\n')).toBe(false); // a docs site's frontmatter
    expect(isDesignMdDocument('---\nname: "Fixture"\n---\n')).toBe(false); // no version
    expect(isDesignMdDocument('---\nversion: "alpha"\nname: "Fixture"\n')).toBe(false); // never closed
    expect(isDesignMdDocument('---\n: [\n---\n')).toBe(false); // not YAML
    expect(isDesignMdDocument('text\n---\nversion: "alpha"\nname: "x"\n---\n')).toBe(false); // not leading
  });
});

// The one locator of the leading `---` block, shared by the reader, the splice and the adopt scan.
describe('locateFrontmatter', () => {
  it('finds no block when the text does not open with a `---` line', () => {
    expect(locateFrontmatter('# Architecture\n')).toEqual({ kind: 'none' });
    expect(locateFrontmatter('text\n---\na: 1\n---\n')).toEqual({ kind: 'none' });
    expect(locateFrontmatter('')).toEqual({ kind: 'none' });
  });

  it('returns the YAML span, the file line it starts on, and what follows the closing line', () => {
    expect(locateFrontmatter('---\na: 1\nb: 2\n---\n# Prose\n')).toEqual({ kind: 'block', yaml: 'a: 1\nb: 2\n', firstLine: 2, bom: '', after: '# Prose\n' });
    expect(locateFrontmatter('---\n---\nx')).toEqual({ kind: 'block', yaml: '', firstLine: 2, bom: '', after: 'x' });
  });

  it('keeps a byte order mark aside and reads CRLF lines', () => {
    expect(locateFrontmatter('\uFEFF---\r\na: 1\r\n---\r\nrest')).toEqual({ kind: 'block', yaml: 'a: 1\r\n', firstLine: 2, bom: '\uFEFF', after: 'rest' });
  });

  it('reports a block closed by `...`, by `---` plus trailing blanks, or never closed as unreadable', () => {
    expect(locateFrontmatter('---\na: 1\n...\nprose\n')).toEqual({ kind: 'unreadable', why: 'delimiter', line: '...' });
    expect(locateFrontmatter('---\na: 1\n---  \nprose\n---\n')).toEqual({ kind: 'unreadable', why: 'delimiter', line: '---  ' });
    expect(locateFrontmatter('---\na: 1\n')).toEqual({ kind: 'unreadable', why: 'unclosed' });
  });
});
