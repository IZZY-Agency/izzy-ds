// The IZZY example's pinned fonts (Plan 4 Task 17): real upstream files from google/fonts at e7db6ca, SIL OFL 1.1.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { sha256 } from '../../src/core/safe-fs.js';

const EXAMPLE = path.join(import.meta.dirname, '../../examples/izzy');
const FONTS = path.join(EXAMPLE, 'fonts');
const read = (p: string) => readFileSync(path.join(FONTS, p));

const LOCK = {
  version: 1,
  source: { repo: 'https://github.com/google/fonts', commit: 'e7db6ca603fd4862010383ff17ffd6cc4ffac1c0' },
  license: 'OFL-1.1',
  files: [
    {
      path: 'SpaceGrotesk-Variable.ttf',
      from: 'ofl/spacegrotesk/SpaceGrotesk[wght].ttf',
      sha256: 'sha256:acad6de1fc93436f5c0f1f4137751ef04f1aea3063e7036535970ffcfbd79f72',
    },
    {
      path: 'OFL-SpaceGrotesk.txt',
      from: 'ofl/spacegrotesk/OFL.txt',
      sha256: 'sha256:564ce565c371c5e5bbf286006565a7c9aa55a9f56e7ca58d56e05d649dd61a72',
    },
    {
      path: 'JetBrainsMono-Variable.ttf',
      from: 'ofl/jetbrainsmono/JetBrainsMono[wght].ttf',
      sha256: 'sha256:48715a42ec242c21e9f02692891e147d022299a52e48d5e413e1a942193ffeda',
    },
    {
      path: 'OFL-JetBrainsMono.txt',
      from: 'ofl/jetbrainsmono/OFL.txt',
      sha256: 'sha256:b2fe5e8987594e9ffd1d2ca52a2f5d73eb8335243893c5d6254b5ad69269591d',
    },
  ],
};

type Lock = typeof LOCK;
const lock = (): Lock => JSON.parse(read('fonts.lock.json').toString('utf8'));

/** The first entry of a fontFamily token's list in the brand file. */
function firstFamily(key: 'sans' | 'mono'): string {
  const brand = JSON.parse(readFileSync(path.join(EXAMPLE, 'tokens/brands/izzy.tokens.json'), 'utf8'));
  return brand.font.family[key].$value[0];
}

describe('examples/izzy/fonts', () => {
  it('fonts.lock.json pins the four files at google/fonts e7db6ca, OFL-1.1', () => {
    expect(lock()).toStrictEqual(LOCK);
  });

  it.each(LOCK.files)('$path matches its locked sha256', ({ path: p }) => {
    const row = lock().files.find((f) => f.path === p)!;
    expect(sha256(read(p))).toBe(row.sha256);
  });

  it.each(['OFL-SpaceGrotesk.txt', 'OFL-JetBrainsMono.txt'])('%s is the SIL Open Font License 1.1', (p) => {
    expect(read(p).toString('utf8')).toContain('SIL OPEN FONT LICENSE Version 1.1');
  });

  it('holds only the locked files, fonts.lock.json and fonts.css', () => {
    expect(readdirSync(FONTS).sort()).toStrictEqual([...LOCK.files.map((f) => f.path), 'fonts.css', 'fonts.lock.json'].sort());
  });

  it('fonts.css has exactly two active @font-face rules, one per family, naming the locked .ttf files', () => {
    // Parsed with PostCSS (a kit dependency), so a commented-out rule is not counted.
    const root = postcss.parse(read('fonts.css').toString('utf8'), { from: 'examples/izzy/fonts/fonts.css' });
    const rules: Record<string, string>[] = [];
    root.walkAtRules((at) => {
      const decls: Record<string, string> = {};
      at.walkDecls((d) => void (decls[d.prop] = d.value));
      rules.push({ name: at.name, ...decls });
    });
    const urls = (src: string) => [...src.matchAll(/url\("([^"]+)"\)/g)].map((m) => m[1]);
    // The weight ranges are each family's wght axis in METADATA.pb at google/fonts e7db6ca (plan Task 17).
    expect(rules).toStrictEqual([
      {
        name: 'font-face',
        'font-family': `"${firstFamily('sans')}"`,
        'font-style': 'normal',
        'font-weight': '300 700',
        'font-display': 'swap',
        src: 'url("./SpaceGrotesk-Variable.ttf") format("truetype")',
      },
      {
        name: 'font-face',
        'font-family': `"${firstFamily('mono')}"`,
        'font-style': 'normal',
        'font-weight': '100 800',
        'font-display': 'swap',
        src: 'url("./JetBrainsMono-Variable.ttf") format("truetype")',
      },
    ]);
    expect(rules.map((r) => urls(r.src!))).toStrictEqual([['./SpaceGrotesk-Variable.ttf'], ['./JetBrainsMono-Variable.ttf']]);
    // Nothing but the two rules and comments: no stray declaration or rule outside them.
    expect(root.nodes.filter((n) => n.type !== 'comment').map((n) => n.type)).toStrictEqual(['atrule', 'atrule']);
  });
});
