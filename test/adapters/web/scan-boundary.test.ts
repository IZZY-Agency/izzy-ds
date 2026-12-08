// Review 3, R01's class: everything the scan does with one style or markup file (parsing, the walk, the counting)
// sits behind one boundary, so any throw makes that file "Not read" with its message and counts nothing of it. The throws
// are forced here by wrapping two kit modules for one sentinel input each. Every file written here is a test input.
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { collectWebScan, MAX_LESS_BYTES, webScan } from '../../../src/adapters/web/scan.js';
import { tempDir } from '../../helpers/temp.js';

vi.mock('../../../src/adapters/web/source/css-tokens.js', async (original) => {
  const real = await original<typeof import('../../../src/adapters/web/source/css-tokens.js')>();
  return { ...real, soleName: (text: string) => (text.includes('w\\61lk') ? (() => { throw new Error('thrown in the walk'); })() : real.soleName(text)) };
});
vi.mock('../../../src/adapters/web/scan/grammar.js', async (original) => {
  const real = await original<typeof import('../../../src/adapters/web/scan/grammar.js')>();
  return { ...real, namedKind: (value: string) => (value === 'count-boom' ? (() => { throw new Error('thrown while counting'); })() : real.namedKind(value)) };
});

function project(files: Record<string, string>): string {
  const dir = realpathSync(tempDir('izzy-web-scan-boundary-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ASTRO = '{"dependencies":{"astro":"7.4.2"}}';

describe('one boundary per style or markup file', () => {
  it('a throw in the walk or in the counting makes only that file "Not read", with nothing of it counted', async () => {
    const dir = project({
      'package.json': ASTRO,
      'a.css': '/* stylelint-disable */\n.a { margin-left: 1px; w\\61lk: 1px }\n',
      'b.vue': '<!-- stylelint-disable -->\n<style>:root { --x: 4px; --y: count-boom }\n.b { margin-left: 1px }</style>\n',
      'c.css': '.c { margin-left: 1px }\n',
    });
    const facts = await collectWebScan(dir);
    expect(facts.notParsed).toEqual([
      { file: 'a.css', line: null, message: 'thrown in the walk' },
      { file: 'b.vue', line: null, message: 'thrown while counting' },
    ]);
    expect(facts.physicalByFile).toEqual(new Map([['c.css', 1]]));
    expect(facts.markers).toEqual(new Map());
    expect(facts.tokenFiles).toEqual(new Map());
    expect(facts.values.map((v) => v.file)).toEqual(['c.css']);
    expect((await webScan(dir)).markdown).toContain('### Not read: does not parse\n\n- a.css: thrown in the walk\n- b.vue: thrown while counting\n');
  });
});

describe('R02: Less has its own size cap', () => {
  it('a .less file or a lang="less" block over it is "larger than the cap"; a .scss file of the same size is read', async () => {
    const big = `.a { margin-left: 1px }\n${'/* filler */\n'.repeat(Math.ceil(MAX_LESS_BYTES / 13))}`;
    const dir = project({ 'package.json': ASTRO, 'a.less': big, 'b.vue': `<style lang="less">${big}</style>\n`, 'c.scss': big });
    const facts = await collectWebScan(dir);
    expect(facts.tooLarge).toEqual(['a.less', 'b.vue']);
    expect(facts.physicalByFile).toEqual(new Map([['c.scss', 1]]));
    expect((await webScan(dir)).markdown).toContain("Not read, larger than the scan's per-file cap (1024 KiB; 256 KiB for Less, whose parser is quadratic): a.less, b.vue.");
  });
});
