import { symlink } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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

  it('refuses a DESIGN.md larger than 1 MiB without reading it', async () => {
    const root = await repo({ 'DESIGN.md': `---\nname: "x"\n---\n${'a'.repeat(1024 * 1024)}` }); // test input
    await expect(runScan(root, [])).rejects.toThrow(/DESIGN\.md is larger than 1 MiB/);
  });

  it.skipIf(process.platform === 'win32')('refuses a DESIGN.md that links outside the repository', async () => {
    const outside = await repo({ 'DESIGN.md': DESIGN_MD });
    const root = await repo({});
    await symlink(path.join(outside, 'DESIGN.md'), path.join(root, 'DESIGN.md'));
    await expect(runScan(root, [])).rejects.toThrow(/outside the root/);
  });
});

describe('renderAdoptionReport', () => {
  const scan: ScanResult = {
    platforms: ['web'],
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
    const empty: ScanResult = { platforms: [], sections: [], product: false, design: { present: false, values: [] } };
    const md = renderAdoptionReport(empty, '0.1.0', '2026-11-26', 'npx izzy-ds@0.1.0');
    expect(md).toContain('No supported platform was detected.');
    expect(md).toContain('No raw values were found.');
    expect(md).toContain('PRODUCT.md: not found');
    expect(md).toContain('DESIGN.md: not found');
  });
});
