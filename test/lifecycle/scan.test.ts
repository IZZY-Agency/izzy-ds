import * as fsp from 'node:fs/promises';
import { chmod, mkdir, symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScanSection } from '../../src/core/seams.js';
import { REPORT_PATH, renderAdoptionReport, runScan, type ScanResult } from '../../src/lifecycle/adopt/scan.js';
import { lifecycleStub } from './helpers/adapter-stub.js';
import { readTree, readTreeAndFolders } from './helpers/tree.js';
import { makeRepo, removeRepo } from '../support/repo.js';

// Test input: a DESIGN.md using IZZY's real background and accent colours from spec §10.
const DESIGN_MD = [
  '---',
  'version: "alpha"',
  'name: "IZZY"',
  'colors:',
  '  "background": "#0a0b10"',
  '  "accent": "#f5c542"',
  'typography:',
  '  "body":',
  '    fontFamily: "Inter"',
  '    fontSize: "16px"',
  '    fontWeight: "400"',
  '    lineHeight: "1.5"',
  '    letterSpacing: "0px"',
  'rounded:',
  '  "md": "8px"',
  'spacing:',
  '  "sm": "4px"',
  'components:',
  '  "button":',
  '    "backgroundColor": "{colors.accent}"',
  '    "textColor": "#0a0b10"',
  '    "padding": "12px"',
  '---',
  '',
  '# Design notes (test input)',
  '',
].join('\n');

const roots: string[] = [];
async function repo(files: Record<string, string>): Promise<string> {
  const r = await makeRepo(files);
  roots.push(r);
  return r;
}
afterEach(async () => {
  for (const r of roots.splice(0)) await removeRepo(r);
});

describe('runScan', () => {
  it('scans only the adapters that detect their platform', async () => {
    const root = await repo({ 'src/a.css': ':root { --bg: #0a0b10; }\n' }); // test input
    const web = lifecycleStub('web', { detect: true, scan: { values: [{ type: 'color', value: '#0a0b10', file: 'src/a.css' }] } });
    const ios = lifecycleStub('ios');
    const scan = await runScan(root, [web, ios]);
    expect(scan.platforms).toEqual(['web']);
    expect(scan.sections).toEqual([{ platform: 'web', markdown: '', values: [{ type: 'color', value: '#0a0b10', file: 'src/a.css' }], unsupported: [] }]);
    expect(ios.calls.map((c) => c.method)).toEqual(['detect']);
  });

  it('reads the DESIGN.md frontmatter values, each from DESIGN.md', async () => {
    const root = await repo({ 'DESIGN.md': DESIGN_MD });
    const scan = await runScan(root, []);
    expect(scan.design.present).toBe(true);
    const colors = scan.design.values.filter((v) => v.type === 'color');
    expect(colors.map((v) => v.value)).toEqual(['#0a0b10', '#f5c542', '#0a0b10']);
    expect(scan.design.values.every((v) => v.file === 'DESIGN.md')).toBe(true);
    expect(scan.design.values).toEqual([
      { type: 'color', value: '#0a0b10', name: 'colors.background', file: 'DESIGN.md', line: 5 },
      { type: 'color', value: '#f5c542', name: 'colors.accent', file: 'DESIGN.md', line: 6 },
      { type: 'fontFamily', value: 'Inter', name: 'typography.body.fontFamily', file: 'DESIGN.md', line: 9 },
      { type: 'dimension', value: '16px', name: 'typography.body.fontSize', file: 'DESIGN.md', line: 10 },
      { type: 'fontWeight', value: '400', name: 'typography.body.fontWeight', file: 'DESIGN.md', line: 11 },
      { type: 'number', value: '1.5', name: 'typography.body.lineHeight', file: 'DESIGN.md', line: 12 },
      { type: 'dimension', value: '0px', name: 'typography.body.letterSpacing', file: 'DESIGN.md', line: 13 },
      { type: 'dimension', value: '8px', name: 'rounded.md', file: 'DESIGN.md', line: 15 },
      { type: 'dimension', value: '4px', name: 'spacing.sm', file: 'DESIGN.md', line: 17 },
      // backgroundColor is a reference to colors.accent, not a raw value
      { type: 'color', value: '#0a0b10', name: 'components.button.textColor', file: 'DESIGN.md', line: 21 },
      { type: 'dimension', value: '12px', name: 'components.button.padding', file: 'DESIGN.md', line: 22 },
    ]);
  });

  it('reports no design values without a DESIGN.md, and none from a DESIGN.md with no frontmatter', async () => {
    expect((await runScan(await repo({}), [])).design).toEqual({ present: false, values: [] });
    const prose = await repo({ 'DESIGN.md': '# Architecture (test input)\n\nNo frontmatter here.\n' });
    expect((await runScan(prose, [])).design).toEqual({ present: true, values: [] });
  });

  it('keeps a DESIGN.md whose frontmatter is not YAML as present, with no values', async () => {
    const root = await repo({ 'DESIGN.md': '---\ncolors: [unclosed\n---\n' }); // test input
    expect((await runScan(root, [])).design).toEqual({ present: true, values: [] });
  });

  it('notes a PRODUCT.md', async () => {
    expect((await runScan(await repo({ 'PRODUCT.md': '# Product (test input)\n' }), [])).product).toBe(true);
    expect((await runScan(await repo({}), [])).product).toBe(false);
  });

  it('changes nothing in the scanned repository', async () => {
    const root = await repo({ 'DESIGN.md': DESIGN_MD, 'PRODUCT.md': '# Product (test input)\n', 'src/a.css': 'a { color: #f5c542; }\n' });
    const before = await readTreeAndFolders(root);
    const files = await readTree(root);
    await runScan(root, [lifecycleStub('web', { detect: true }), lifecycleStub('android')]);
    expect(await readTree(root)).toEqual(files);
    expect(await readTreeAndFolders(root)).toEqual(before);
  });

  it('shows a DESIGN.md larger than 1 MiB as a problem, never as an error', async () => {
    const root = await repo({ 'DESIGN.md': `---\nname: "x"\n---\n${'a'.repeat(1024 * 1024)}` }); // test input
    const scan = await runScan(root, []);
    expect(scan.design).toEqual({ present: true, values: [] });
    expect(scan.problems?.design?.kind).toBe('too-large');
    expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toMatch(/DESIGN\.md: found, but it is larger than 1 MiB/);
  });

  it.skipIf(process.platform === 'win32')('shows a DESIGN.md that links outside the repository as a link izzy-ds does not follow', async () => {
    const outside = await repo({ 'DESIGN.md': DESIGN_MD });
    const root = await repo({});
    await symlink(path.join(outside, 'DESIGN.md'), path.join(root, 'DESIGN.md'));
    const scan = await runScan(root, []);
    expect(scan.design).toEqual({ present: true, values: [] });
    expect(scan.problems?.design?.kind).toBe('link');
    expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toMatch(/DESIGN\.md: found, but it is a link izzy-ds doesn't follow/);
  });

  it.skipIf(process.platform === 'win32')('shows a PRODUCT.md that is a dangling or an outside link, and does not abort the scan', async () => {
    const outside = await repo({ 'PRODUCT.md': '# Product (test input)\n' });
    const dangling = await repo({});
    await symlink(path.join(dangling, 'no-such-target.md'), path.join(dangling, 'PRODUCT.md'));
    const out = await repo({ 'DESIGN.md': DESIGN_MD });
    await symlink(path.join(outside, 'PRODUCT.md'), path.join(out, 'PRODUCT.md'));
    for (const root of [dangling, out]) {
      const scan = await runScan(root, []);
      expect(scan.product).toBe(true);
      expect(scan.problems?.product?.kind).toBe('link');
      expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toMatch(/PRODUCT\.md: found, but it is a link izzy-ds doesn't follow/);
    }
    expect((await runScan(out, [])).design.values).toHaveLength(11); // the DESIGN.md next to it is still read
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('shows an unreadable DESIGN.md (EACCES) as a problem', async () => {
    const root = await repo({ 'DESIGN.md': DESIGN_MD });
    await chmod(path.join(root, 'DESIGN.md'), 0o000);
    try {
      const scan = await runScan(root, []);
      expect(scan.design).toEqual({ present: true, values: [] });
      expect(scan.problems?.design?.kind).toBe('unreadable');
      expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toMatch(/DESIGN\.md: found, but izzy-ds can't read it \(EACCES/);
    } finally {
      await chmod(path.join(root, 'DESIGN.md'), 0o644);
    }
  });

  it('shows a DESIGN.md or PRODUCT.md that is a folder as unreadable', async () => {
    const root = await repo({});
    await mkdir(path.join(root, 'DESIGN.md'));
    await mkdir(path.join(root, 'PRODUCT.md'));
    const scan = await runScan(root, []);
    expect(scan.problems?.design?.kind).toBe('unreadable');
    expect(scan.problems?.product?.kind).toBe('unreadable');
  });

  it('reads nothing past the cap from DESIGN.md', async () => {
    const root = await repo({ 'DESIGN.md': `---\nname: "x"\n---\n${'a'.repeat(1024 * 1024)}` }); // test input
    const probe = await fsp.open(path.join(root, 'DESIGN.md'));
    const proto = Object.getPrototypeOf(probe) as { readFile: () => Promise<unknown> };
    await probe.close();
    const read = vi.spyOn(proto, 'readFile');
    try {
      await runScan(root, []);
      expect(read).not.toHaveBeenCalled(); // the whole-file read is never used; the capped read stops at the cap
    } finally {
      read.mockRestore();
    }
  });

  describe('frontmatter that cannot be read', () => {
    const readable = async (design: string) => runScan(await repo({ 'DESIGN.md': design }), []);

    it.each([
      ['closed by `...`', '---\ncolors:\n  a: "#0a0b10"\n...\nprose\n---\n'],
      ['closed by `---` plus trailing blanks', '---\ncolors:\n  a: "#0a0b10"\n---  \nprose\n'],
      ['never closed', '---\ncolors:\n  a: "#0a0b10"\n'],
      ['not YAML', '---\ncolors: [unclosed\n---\n'],
      ['not a mapping', '---\n- a\n- b\n---\n'],
      ['a mapping with no DESIGN.md key', '---\ntitle: "Docs page (test input)"\n---\n'],
    ])('reports frontmatter %s as unreadable, with no values', async (_name, design) => {
      const scan = await readable(design);
      expect(scan.design).toEqual({ present: true, values: [] });
      expect(scan.problems?.design?.kind).toBe('frontmatter');
      const md = renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0');
      expect(md).toMatch(/DESIGN\.md: found, but its frontmatter can't be read \(.+\); fix it by hand before --propose/);
      expect(md).not.toContain('no frontmatter values');
    });

    it('tells readable frontmatter with no values apart from frontmatter that cannot be read', async () => {
      for (const design of ['---\n---\n# Prose\n', '---\nname: "x"\n---\n', '# No frontmatter (test input)\n']) {
        const scan = await readable(design);
        expect(scan.problems).toBeUndefined();
        expect(renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0')).toContain('DESIGN.md: found, with no frontmatter values');
      }
    });

    it('treats flow collections nested deeper than 64 as unreadable, before parsing them', async () => {
      const deep = (n: number) => `---\ncolors: ${'['.repeat(n)}${']'.repeat(n)}\n---\n`; // test input
      expect((await readable(deep(65))).problems?.design?.kind).toBe('frontmatter');
      expect((await readable(`---\ncolors: ${'['.repeat(400_000)}\n---\n`)).problems?.design?.kind).toBe('frontmatter');
      expect((await readable(deep(64))).problems).toBeUndefined();
      // brackets inside quoted scalars and comments are not nesting
      const quoted = await readable(`---\ncolors:\n  a: "${'['.repeat(100)}"\n  b: '${'{'.repeat(100)}'\n  c: "#0a0b10" # ${'['.repeat(100)}\n---\n`);
      expect(quoted.problems).toBeUndefined();
      expect(quoted.design.values.map((v) => v.name)).toEqual(['colors.a', 'colors.b', 'colors.c']);
    });
  });

  it('reads scalars as the file writes them, never as numbers', async () => {
    const root = await repo({
      'DESIGN.md': '---\ntypography:\n  body:\n    lineHeight: 1.50\n    fontWeight: 0400\nspacing:\n  a: 1e2\n  b: 0x10\n  c: .inf\n  d: 010\n---\n', // test input
    });
    const values = (await runScan(root, [])).design.values;
    expect(values.map((v) => [v.name, v.value, v.type])).toEqual([
      ['typography.body.lineHeight', '1.50', 'number'],
      ['typography.body.fontWeight', '0400', 'fontWeight'],
      ['spacing.a', '1e2', 'dimension'],
      ['spacing.b', '0x10', 'dimension'],
      ['spacing.c', '.inf', 'dimension'],
      ['spacing.d', '010', 'dimension'],
    ]);
  });

  it('does not list a plain null as a value', async () => {
    const root = await repo({ 'DESIGN.md': '---\ncolors:\n  a: ~\n  b: null\n  c:\n  d: "#0a0b10"\n---\n' }); // test input
    expect((await runScan(root, [])).design.values.map((v) => v.name)).toEqual(['colors.d']);
  });
});

describe('renderAdoptionReport', () => {
  const scan: ScanResult = {
    platforms: ['web'],
    gaps: [],
    sections: [
      {
        platform: 'web',
        markdown: '### Tokens today (test input)\n\nCSS custom properties in `src/a.css`.',
        // test inputs: a path with a `|` in it must stay in one table cell
        values: [
          { type: 'color', value: '#0a0b10', file: 'src/we|ird.css' },
          { type: 'dimension', value: '4px', file: 'src/we|ird.css' },
          { type: 'fontFamily', value: 'Inter', file: 'src/b.css' },
        ],
        unsupported: ['styled-components in src/c.tsx'],
      },
    ],
    product: false,
    design: { present: true, values: [{ type: 'color', value: '#f5c542', name: 'colors.accent', file: 'DESIGN.md', line: 6 }] },
  };

  it('names the report path', () => {
    expect(REPORT_PATH).toBe('.izzy-ds/adoption-report.md');
  });

  it('has its sections in order, the adapter markdown verbatim and the pinned next step', () => {
    const md = renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@9.9.9');
    const headings = md.split('\n').filter((l) => /^#{1,2} /.test(l));
    expect(headings).toEqual([
      '# izzy-ds adoption report',
      '## Platforms',
      '## Product and design files',
      '## Raw values per file',
      '## web',
      '## Not checked (unsupported styling)',
      '## Next steps',
    ]);
    expect(md).toContain('Generated by izzy-ds 0.1.0 on 2026-11-26. This scan changed nothing else.');
    expect(md).toContain('### Tokens today (test input)\n\nCSS custom properties in `src/a.css`.');
    expect(md).toContain('npx izzy-ds@9.9.9 adopt --propose');
    expect(md).not.toMatch(/npx izzy-ds(?!@)/);
    expect(md).toContain('styled-components in src/c.tsx');
  });

  it('keeps a path with a | in one table cell', () => {
    const md = renderAdoptionReport(scan, '0.1.0', '2026-11-26', 'npx izzy-ds@9.9.9');
    const lines = md.split('\n');
    const header = lines.indexOf('| File | Platform | Colors | Dimensions | Other |');
    expect(header).toBeGreaterThan(-1);
    const rows = lines.slice(header + 2).filter((l) => l.startsWith('|'));
    const cells = (row: string) => row.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
    for (const row of rows) expect(cells(row)).toHaveLength(5);
    const weird = rows.find((r) => r.includes('we\\|ird'));
    expect(weird).toBeDefined();
    expect(cells(weird!)).toEqual(['src/we\\|ird.css', 'web', '\\#0a0b10', '4px', '']);
    const design = rows.find((r) => r.startsWith('| DESIGN.md'));
    expect(cells(design!)).toEqual(['DESIGN.md', 'DESIGN.md frontmatter', '\\#f5c542', '', '']);
  });

  it('says so when nothing was found', () => {
    const empty: ScanResult = { platforms: [], gaps: [], sections: [], product: false, design: { present: false, values: [] } };
    const md = renderAdoptionReport(empty, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0');
    expect(md).toContain('No supported platform was detected.');
    expect(md).toContain('No raw values were found.');
    expect(md).toContain('PRODUCT.md: not found');
    expect(md).toContain('DESIGN.md: not found');
  });

  const report = (over: Partial<ScanResult>, cli = 'npx izzy-ds@0.1.0') =>
    renderAdoptionReport({ platforms: [], gaps: [], sections: [], product: false, design: { present: false, values: [] }, ...over }, '0.1.0', '2026-11-26', cli);
  const section = (over: Partial<ScanSection> = {}): ScanSection => ({ platform: 'web', markdown: '', values: [], unsupported: [], ...over });

  it('puts the unsupported entries, as `- <platform>: <entry>` lines, between their heading and the next steps', () => {
    const md = report({ platforms: ['web', 'ios'], sections: [section({ unsupported: ['styled-components in src/c.tsx'] }), section({ platform: 'ios', unsupported: ['SwiftUI colour literals'] })] });
    expect(md).toContain(
      '## Not checked (unsupported styling)\n\n- web: styled-components in src/c.tsx\n- ios: SwiftUI colour literals\n\n## Next steps',
    );
    expect(md).not.toContain('Nothing found is outside');
  });

  it('says so when nothing is outside what izzy-ds checks, and when an adapter reported no markdown', () => {
    const md = report({ platforms: ['web'], sections: [section()] });
    expect(md).toContain('## Not checked (unsupported styling)\n\nNothing found is outside what izzy-ds checks.\n');
    expect(md).toContain('## web\n\nThe web adapter reported nothing more.\n');
  });

  it('counts one frontmatter value in the singular and several in the plural', () => {
    const v = (value: string) => ({ type: 'color' as const, value, name: 'colors.a', file: 'DESIGN.md' });
    expect(report({ design: { present: true, values: [v('#0a0b10')] } })).toContain('DESIGN.md: found, with 1 frontmatter value; the proposal merges them and never overwrites it');
    expect(report({ design: { present: true, values: [v('#0a0b10'), v('#f5c542')] } })).toContain('DESIGN.md: found, with 2 frontmatter values;');
  });

  it('shows each problem with what is wrong and what to do', () => {
    const md = report({
      product: true,
      design: { present: true, values: [] },
      problems: {
        product: { kind: 'link', detail: '"PRODUCT.md" resolves outside the root' },
        design: { kind: 'frontmatter', detail: 'it is never closed' },
      },
    });
    expect(md).toContain("PRODUCT.md: found, but it is a link izzy-ds doesn't follow (\"PRODUCT.md\" resolves outside the root); replace it with a regular file in the repository");
    expect(md).toContain("DESIGN.md: found, but its frontmatter can't be read (it is never closed); fix it by hand before --propose");
    expect(report({ design: { present: true, values: [] }, problems: { design: { kind: 'too-large', detail: '' } } })).toContain(
      'DESIGN.md: found, but it is larger than 1 MiB, which izzy-ds does not read; shrink it',
    );
    expect(report({ design: { present: true, values: [] }, problems: { design: { kind: 'unreadable', detail: 'EACCES' } } })).toContain(
      "DESIGN.md: found, but izzy-ds can't read it (EACCES); fix its permissions or make it a regular file",
    );
  });

  it('sizes the code span of the next step by the backticks in the command', () => {
    expect(report({}, 'npx `x`')).toContain('- Run ``npx `x` adopt --propose`` to propose tokens from these values.');
    expect(report({}, '`x`')).toContain('- Run `` `x` adopt --propose `` to propose');
  });

  it('shows a control character or a lone surrogate from the repo as a visible escape, never throws', () => {
    const md = report({
      platforms: ['web'],
      sections: [
        section({
          values: [
            { type: 'color', value: '\u0007', file: 'src/a\u0001.css' }, // test inputs: hostile names and values
            { type: 'color', value: '\uD800', file: 'src/a\u0001.css' },
            { type: 'dimension', value: '\u007f4px', file: 'src/a\u0001.css' },
          ],
          unsupported: ['styled\u001b-components in src/c.tsx'],
        }),
      ],
      design: { present: true, values: [{ type: 'color', value: '\u0000', name: 'colors.a', file: 'DESIGN.md' }] },
    });
    expect(md).toContain('src/a\\\\u{0001}.css');
    expect(md).toContain('\\\\u{0007}');
    expect(md).toContain('\\\\u{D800}');
    expect(md).toContain('\\\\u{007F}4px');
    expect(md).toContain('styled\\\\u{001B}-components');
    expect(md).toContain('\\\\u{0000}');
    expect(md).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/);
    expect(md).not.toMatch(/[\uD800-\uDFFF]/);
  });

  it('keeps a well-formed surrogate pair as it is', () => {
    const md = report({ platforms: ['web'], sections: [section({ values: [{ type: 'other' as never, value: 'café \u{1F3A8}', file: 'src/a.css' }] })] });
    expect(md).toContain('café \u{1F3A8}');
  });

  it('de-duplicates the values of a cell in linear time, keeping the first-seen order', () => {
    const values = [
      ...Array.from({ length: 100_000 }, (_, i) => ({ type: 'color' as const, value: `#${i.toString(16).padStart(6, '0')}`, file: 'src/big.css' })), // test inputs
      { type: 'color' as const, value: '#000000', file: 'src/big.css' },
      { type: 'color' as const, value: '#000001', file: 'src/big.css' },
    ];
    const started = performance.now();
    const md = report({ platforms: ['web'], sections: [section({ values })] });
    expect(performance.now() - started).toBeLessThan(3000);
    const row = md.split('\n').find((l) => l.startsWith('| src/big.css'))!;
    const colors = row.split(/(?<!\\)\|/)[3]!.split(', ').map((c) => c.trim());
    expect(colors).toHaveLength(100_000);
    expect(colors.slice(0, 3)).toEqual(['\\#000000', '\\#000001', '\\#000002']);
  });
});
