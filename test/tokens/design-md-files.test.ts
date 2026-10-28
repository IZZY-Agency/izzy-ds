// Token names, values and project names in this suite are test inputs, not a real brand: the fixture under
// test/fixtures/tokens/basic and the hand-written DESIGN.md and sidecar texts below.
import fs from 'node:fs';
import { DtcgEmitterHandler, lint } from '@google/design.md/linter';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  DesignMdError,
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

  it('treats unparseable existing JSON as absent', () => {
    expect(renderSidecar(projection, title, 'not json')).toBe(renderSidecar(projection, title, null));
    expect(renderSidecar(projection, title, '[]')).toBe(renderSidecar(projection, title, null));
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
