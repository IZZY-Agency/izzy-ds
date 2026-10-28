// All spec text is test input (fixtures derived from the design §6.2 example).
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { generators } from '../../src/build/generators.js';
import { INDEX_HEADER, renderSpecIndex, specIndexGenerator } from '../../src/spec/index-md.js';
import { parseSpec } from '../../src/spec/parse.js';
import { testConfig, testSpec } from '../support/fixtures.js';
import { makeRepo, removeRepo } from '../support/repo.js';

const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const BUTTON = read('fixtures/specs/components/button.md');
const FORM_ROW = read('fixtures/specs/patterns/form-row.md');

const cleanup: string[] = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map(removeRepo));
});

describe('renderSpecIndex', () => {
  it('renders the exact index', () => {
    const button = parseSpec(BUTTON, 'specs/components/button.md');
    const formRow = { ...parseSpec(FORM_ROW, 'specs/patterns/form-row.md'), status: 'draft' as const, tokens: { web: ['space.inline.md'] } };
    expect(renderSpecIndex([formRow, button], 'specs')).toBe(
      [
        INDEX_HEADER,
        '# Specs',
        '',
        '| Name | Kind | Status | Platforms | Tokens | Path |',
        '|---|---|---|---|---|---|',
        '| Button | component | stable | web, ios, android | color.action.primary, color.text.on-action, radius.control, space.inline.md | [components/button.md](components/button.md) |',
        '| FormRow | pattern | draft | web | space.inline.md | [patterns/form-row.md](patterns/form-row.md) |',
        '',
      ].join('\n'),
    );
  });

  it('no specs renders the header and the table head only', () => {
    expect(renderSpecIndex([], 'specs')).toBe(
      [INDEX_HEADER, '# Specs', '', '| Name | Kind | Status | Platforms | Tokens | Path |', '|---|---|---|---|---|---|', ''].join('\n'),
    );
  });

  it('shows a dash for no tokens, orders platforms web, ios, android, and links relative to specsDir', () => {
    const spec = testSpec({ name: 'Card', platforms: ['android', 'web'], file: '.izzy-ds/home/specs/components/card.md' });
    const out = renderSpecIndex([spec], '.izzy-ds/home/specs');
    expect(out).toContain('| Card | component | stable | web, android | — | [components/card.md](components/card.md) |');
  });

  it('puts components before patterns, each sorted by name', () => {
    const out = renderSpecIndex(
      [
        testSpec({ name: 'Zed', kind: 'pattern', file: 'specs/patterns/zed.md' }),
        testSpec({ name: 'Beta', file: 'specs/components/beta.md' }),
        testSpec({ name: 'Alpha', kind: 'pattern', file: 'specs/patterns/alpha.md' }),
        testSpec({ name: 'Aaa', file: 'specs/components/aaa.md' }),
      ],
      'specs',
    );
    expect(out.split('\n').filter((l) => /^\| [A-Z]/.test(l)).slice(1).map((l) => l.split(' | ')[0])).toEqual(['| Aaa', '| Beta', '| Alpha', '| Zed']);
  });

  const HOSTILE = ['a|b', 'a\nb', 'a b', 'a(b)', 'a<b>', 'a‮b', 'a\u0001b', 'a]b[c'];
  it.each(HOSTILE)('a hostile file %j keeps the row on one line with six cells and never throws', (bad) => {
    const spec = testSpec({ name: 'Card', file: `specs/components/${bad}.md` });
    let out = '';
    expect(() => {
      out = renderSpecIndex([spec], 'specs');
    }).not.toThrow();
    const rows = out.split('\n').filter((l) => l.startsWith('| Card'));
    expect(rows).toHaveLength(1);
    // six cells = seven unescaped pipes
    expect((rows[0] as string).match(/(?<!\\)\|/g)).toHaveLength(7);
    expect(rows[0]).toContain('[components/card.md](components/');
    expect(out.endsWith('|\n')).toBe(true);
    expect(out.split('\n')).toHaveLength(7);
  });

  it('percent-encodes each segment of the link destination', () => {
    const out = renderSpecIndex([testSpec({ name: 'Card', file: 'specs/components/a b(c)|d.md' })], 'specs');
    expect(out).toContain('](components/a%20b%28c%29%7Cd.md)');
  });

  it('skips a row whose name cannot be escaped instead of throwing', () => {
    const good = testSpec({ name: 'Good' });
    const bad = testSpec({ name: 'Bad\u0001', file: 'specs/components/bad.md' });
    const out = renderSpecIndex([bad, good], 'specs');
    expect(out).toContain('| Good |');
    expect(out).not.toContain('Bad');
  });

  it('skips a row whose token cannot be escaped instead of throwing', () => {
    const out = renderSpecIndex([testSpec({ name: 'Bad', tokens: { web: ['x\u0001y'] } })], 'specs');
    expect(out).not.toContain('Bad');
  });
});

describe('specIndexGenerator', () => {
  it('has name spec-index, is checked elsewhere, and roles is undefined', () => {
    expect(specIndexGenerator.name).toBe('spec-index');
    expect(specIndexGenerator.checkedElsewhere).toBe(true);
    expect(specIndexGenerator.roles).toBeUndefined();
  });

  it('generates specs/index.md from the specs directory', async () => {
    const root = await makeRepo({ 'specs/components/button.md': BUTTON, 'specs/patterns/form-row.md': FORM_ROW });
    cleanup.push(root);
    const files = await specIndexGenerator.generate(root, testConfig());
    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe('specs/index.md');
    expect(files[0]?.contents).toBe(
      renderSpecIndex(
        [parseSpec(BUTTON, 'specs/components/button.md'), parseSpec(FORM_ROW, 'specs/patterns/form-row.md')],
        'specs',
      ),
    );
  });

  it('generator skips a malformed spec', async () => {
    const root = await makeRepo({ 'specs/components/button.md': BUTTON, 'specs/components/broken.md': 'no frontmatter\n' });
    cleanup.push(root);
    const files = await specIndexGenerator.generate(root, testConfig());
    const text = String(files[0]?.contents);
    expect(text).toContain('| Button |');
    expect(text).not.toContain('broken');
  });
  it('a hostile filename on disk is rejected by loadSpecs and never reaches the index', async () => {
    const root = await makeRepo({ 'specs/components/button.md': BUTTON, 'specs/components/a|b (c).md': BUTTON });
    cleanup.push(root);
    const files = await specIndexGenerator.generate(root, testConfig());
    const text = String(files[0]?.contents);
    expect(text).toContain('| Button |');
    expect(text).not.toContain('a|b');
    expect(text).not.toContain('a%7Cb');
    expect(text.split('\n').filter((l) => l.startsWith('| ')).length).toBe(2);
  });
});

describe('generators registry', () => {
  it("contains an entry named 'spec-index'", () => {
    expect(generators.map((g) => g.name)).toContain('spec-index');
  });
});
