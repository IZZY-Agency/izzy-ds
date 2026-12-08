// S20 (PR #44 review 1): an always-run fixture whose figures were counted by hand, in its README, before the scan ran:
// same-line duplicates, two @page rules, layout findings in values, CR and CRLF files, a commented-out <style>.
import { readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectWebScan, webScan } from '../../../src/adapters/web/scan.js';

const FIXTURE = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-adopt-counts'));
const README = readFileSync(path.join(FIXTURE, 'README.md'), 'utf8');

// The rows of the README table under `## <title>` (the header and separator rows left out), split into cells.
function table(title: string): string[][] {
  const section = README.split(`## ${title}`)[1]!.split('\n## ')[0]!;
  return section
    .split('\n')
    .filter((l) => l.startsWith('| ') && !l.startsWith('| ---'))
    .slice(1)
    .map((l) => l.slice(2, -2).split(' | '));
}
const totalOf = (title: string) => Number(/\(total (\d+)\)/.exec(README.split('\n').find((l) => l.startsWith(`## ${title}`))!)![1]);

describe('the web-adopt-counts fixture, against its hand counts', () => {
  it('physical margin/padding per file', async () => {
    const facts = await collectWebScan(FIXTURE);
    expect(Object.fromEntries(facts.physicalByFile)).toEqual(Object.fromEntries(table('Physical margin/padding').map(([f, n]) => [f, Number(n)])));
    expect((await webScan(FIXTURE)).markdown).toMatch(new RegExp(`^Physical margin/padding: ${totalOf('Physical margin/padding')}$`, 'm'));
  });
  it('layout-mapping findings per property', async () => {
    const facts = await collectWebScan(FIXTURE);
    expect(Object.fromEntries(facts.layoutByProperty)).toEqual(Object.fromEntries(table('Layout-mapping findings').map(([p, n]) => [p, Number(n)])));
    expect((await webScan(FIXTURE)).markdown).toMatch(new RegExp(`^All layout-mapping findings: ${totalOf('Layout-mapping findings')}$`, 'm'));
  });
  it('lines across CR, CRLF and a <style> block', async () => {
    const { values } = await collectWebScan(FIXTURE);
    for (const [file, value, line] of table('Lines')) {
      expect(values).toContainEqual(expect.objectContaining({ file, value, line: Number(line) }));
    }
  });
});
