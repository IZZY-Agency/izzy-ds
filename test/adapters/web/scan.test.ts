import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { lineAt, lineIndex } from '../../../src/adapters/web/scan/lines.js';
import { readStyles, type StyleSyntax } from '../../../src/adapters/web/scan/styles.js';
import { collectWebScan, webScan } from '../../../src/adapters/web/scan.js';
import { tempDir } from '../../helpers/temp.js';
import { COMMIT, workingTreeProblem } from '../../support/site-copy.js';

const fixture = (name: string) => realpathSync(path.join(import.meta.dirname, '../../fixtures', name));
const ADOPT = fixture('web-adopt');

// Every path, link target and file's bytes under `dir`: changes if the scan writes, removes or touches anything.
function digest(dir: string): string {
  const h = createHash('sha256');
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel)).sort()) {
      const r = rel === '' ? name : `${rel}/${name}`;
      const st = lstatSync(path.join(dir, r));
      h.update(`${r}\u0000${st.mode}\u0000${st.size}\u0000${st.mtimeMs}\u0000`);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) h.update(readFileSync(path.join(dir, r)));
    }
  };
  walk('');
  return h.digest('hex');
}

const SECTIONS = [
  'Frameworks',
  'Where tokens live',
  'Raw values per file',
  'Physical properties',
  'i18n',
  'Accessibility tests',
  'Existing tool suppressions and baselines',
  'Not checked in v1',
];

describe('webScan on the web-adopt fixture (test inputs)', () => {
  it('reports the CSS-in-JS it finds as unsupported', async () => {
    const s = await webScan(ADOPT);
    expect(s.platform).toBe('web');
    expect(s.unsupported).toEqual(['styled-components']);
  });

  it('lists every named custom property with a raw value, typed by rawKind, with its file and line', async () => {
    const { values } = await webScan(ADOPT);
    expect(values).toContainEqual({ type: 'color', value: '#0a0b10', name: '--bg', file: 'src/styles/tokens.css', line: 3 });
    expect(values).toContainEqual({ type: 'color', value: 'rgb(240 240 245)', name: '--fg', file: 'src/styles/tokens.css', line: 4 });
    expect(values).toContainEqual({ type: 'dimension', value: '16px', name: '--space-md', file: 'src/styles/tokens.css', line: 5 });
    expect(values).toContainEqual({ type: 'cubicBezier', value: 'cubic-bezier(0.2, 0, 0, 1)', name: '--ease-out', file: 'src/styles/tokens.css', line: 7 });
    expect(values).toContainEqual({ type: 'shadow', value: '0 1px 2px rgb(0 0 0 / 0.2)', name: '--shadow-card', file: 'src/styles/tokens.css', line: 8 });
    expect(values).toContainEqual({ type: 'fontFamily', value: '"Space Grotesk", sans-serif', name: '--font-body', file: 'src/styles/tokens.css', line: 9 });
    expect(values).toContainEqual({ type: 'duration', value: '150ms', name: '--duration-fast', file: 'src/styles/tokens.css', line: 10 });
    // a Tailwind @theme block and a markup <style> block
    expect(values).toContainEqual({ type: 'color', value: '#3366ff', name: '--color-brand', file: 'src/styles/theme.css', line: 5 });
    expect(values).toContainEqual({ type: 'color', value: '#ffaa00', name: '--note-accent', file: 'src/components/Note.astro', line: 7 });
    // --link: var(--fg) holds no raw value of its own
    expect(values.some((v) => v.name === '--link')).toBe(false);
  });

  it('lists every raw constrained value without a name, one atom each', async () => {
    const raw = (await webScan(ADOPT)).values.filter((v) => v.name === undefined);
    expect(raw).toEqual([
      { type: 'dimension', value: '12px', file: 'src/components/Note.astro', line: 8 },
      { type: 'color', value: '#b00020', file: 'src/styles/a.css', line: 3 },
      { type: 'dimension', value: '13px', file: 'src/styles/a.css', line: 5 },
      { type: 'dimension', value: '13px', file: 'src/styles/a.css', line: 6 },
      { type: 'dimension', value: '320px', file: 'src/styles/a.css', line: 7 },
      { type: 'dimension', value: '6px', file: 'src/styles/a.css', line: 8 },
      { type: 'dimension', value: '15px', file: 'src/styles/a.css', line: 9 },
      { type: 'duration', value: '200ms', file: 'src/styles/a.css', line: 10 },
      { type: 'cubicBezier', value: 'ease-in', file: 'src/styles/a.css', line: 10 },
      { type: 'shadow', value: '0 2px 8px rgba(0, 0, 0, 0.3)', file: 'src/styles/a.css', line: 11 },
    ]);
  });

  it('writes its sections in order, with the two physical-property figures apart', async () => {
    const { markdown } = await webScan(ADOPT);
    const at = SECTIONS.map((s) => markdown.indexOf(`### ${s}\n`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(markdown).toMatch(/^Physical margin\/padding: 2$/m);
    expect(markdown).toMatch(/^All layout-mapping findings: 3$/m);
    expect(markdown).toContain('| width | 1 |');
    expect(markdown).toContain('astro');
    expect(markdown).toContain('jest-axe');
    expect(markdown).toContain('.stylelintignore');
    expect(markdown).toContain('eslint-suppressions.json');
    expect(markdown).toContain('styled-components');
    expect(markdown).toMatch(/src\/i18n\/en\.json/);
  });

  it('counts physical declarations per file', async () => {
    const facts = await collectWebScan(ADOPT);
    expect(facts.physicalByFile).toEqual(new Map([['src/styles/a.css', 2]]));
    expect(facts.layoutByProperty).toEqual(new Map([['margin-left', 1], ['padding-right', 1], ['width', 1]]));
    expect(facts.stopped).toBeNull();
  });

  it('changes nothing: the fixture digest is the same before and after', async () => {
    const before = digest(ADOPT);
    await webScan(ADOPT);
    expect(digest(ADOPT)).toBe(before);
  });

  it('is the adapter scan seam', async () => {
    expect(await webAdapter.scan(ADOPT)).toEqual(await webScan(ADOPT));
  });
});

const declarationsOf = (text: string, syntax: StyleSyntax) => {
  const read = readStyles(text, syntax);
  if (!read.ok) throw new Error(read.message);
  return read.declarations;
};

describe('the style reader', () => {
  it('skips comments, strings, url() and SCSS line comments, and gives each declaration its line', () => {
    const lines = (text: string, syntax: StyleSyntax) => {
      const starts = lineIndex(text);
      return declarationsOf(text, syntax).map((d) => [d.prop, d.value, lineAt(starts, d.offset)]);
    };
    const css = 'a {\n  /* margin-left: 1px; */\n  content: "x; y";\n  background: url(data:a;b);\n  margin-left: 2px\n}\n';
    expect(lines(css, 'css')).toEqual([
      ['content', '"x; y"', 3],
      ['background', 'url(data:a;b)', 4],
      ['margin-left', '2px', 5],
    ]);
    const scss = '$gap: 4px; // padding-left: 9px;\n.a { #{$p}: 1px; &:hover { color: red } }';
    expect(lines(scss, 'scss')).toEqual([
      ['$gap', '4px', 1],
      ['#{$p}', '1px', 2],
      ['color', 'red', 2],
    ]);
  });

  it('marks @theme and @page context', () => {
    const d = declarationsOf('@theme { --c: #fff; }\n@page { margin-left: 1cm }\n', 'css');
    expect(d.map((x) => [x.prop, x.inTheme, x.inPage])).toEqual([['--c', true, false], ['margin-left', false, true]]);
  });
});

describe('bounds and containment', () => {
  const temp = () => realpathSync(tempDir('izzy-web-scan-'));

  it('stops after the file budget and says the figures are lower bounds', async () => {
    const facts = await collectWebScan(ADOPT, { maxFiles: 2 });
    expect(facts.stopped).toEqual({ read: 2, total: 5 }); // package.json and the four style and markup files
    const { markdown } = await webScan(ADOPT, { maxFiles: 2 });
    expect(markdown).toContain('stopped after reading 2 of 5 files (package.json files, Astro configs, style and markup files)');
  });

  it('skips a file over the size cap and names it', async () => {
    const dir = temp(); // test input
    writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"astro":"7.4.2"}}');
    writeFileSync(path.join(dir, 'big.css'), `a { margin-left: 1px; }\n${'/* pad */\n'.repeat(200)}`);
    writeFileSync(path.join(dir, 'small.css'), 'a { margin-right: 1px; }\n');
    const facts = await collectWebScan(dir, { maxFileBytes: 100 });
    expect(facts.tooLarge).toEqual(['big.css']);
    expect(facts.physicalByFile).toEqual(new Map([['small.css', 1]]));
    expect((await webScan(dir, { maxFileBytes: 100 })).markdown).toContain('big.css');
  });

  it('never follows a symlink out of the repository, and skips node_modules and build output', async () => {
    const outside = temp();
    writeFileSync(path.join(outside, 'secret.css'), 'a { margin-left: 1px; }\n');
    const dir = temp(); // test input
    writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"astro":"7.4.2"}}');
    symlinkSync(path.join(outside, 'secret.css'), path.join(dir, 'linked.css'));
    symlinkSync(outside, path.join(dir, 'linked-dir'));
    for (const d of ['node_modules/pkg', 'dist']) {
      mkdirSync(path.join(dir, d), { recursive: true });
      writeFileSync(path.join(dir, d, 'x.css'), 'a { margin-left: 1px; }\n');
    }
    const facts = await collectWebScan(dir);
    expect(facts.physicalByFile).toEqual(new Map());
  });
});

// Local only: an izzy.agency checkout, only read (plan Task 14 Step 4). Its HEAD must be the pinned commit (b078e5c),
// with no changed or untracked file: the scan walks the working tree, so this test cannot read at a commit with
// `git show` as the example's tests do (issue #187). Two states pass that precondition and still give a wrong count, until
// #187 is done: a file that git ignores (through .git/info/exclude, say) is scanned and `git status` does not name it, and
// a sparse checkout lacks files of the commit and counts as clean. Spec §10's 27 was a grep over src/styles/*.css; the site also holds
// four such declarations in markup <style> blocks (coordinator ruling, 2026-12-04).
describe.runIf(process.env.IZZY_SITE)('real-site', () => {
  it('real-site: counts physical margin/padding in the stylesheets and the <style> blocks', async () => {
    const site = process.env.IZZY_SITE!;
    const problem = workingTreeProblem(site, COMMIT);
    if (problem !== null) throw new Error(problem);
    const facts = await collectWebScan(site);
    const byFile = Object.fromEntries(facts.physicalByFile);
    console.log(JSON.stringify({ physicalByFile: byFile, layoutByProperty: Object.fromEntries(facts.layoutByProperty), stopped: facts.stopped }, null, 2));
    const styles = Object.entries(byFile).filter(([f]) => /^src\/styles\/[^/]+\.css$/.test(f));
    expect(styles.reduce((n, [, c]) => n + c, 0)).toBe(27);
    const others = Object.fromEntries(Object.entries(byFile).filter(([f]) => !/^src\/styles\/[^/]+\.css$/.test(f)));
    expect(others).toEqual({ 'email/layouts/base.html': 2, 'src/components/CookieConsent.astro': 2 });
    const { markdown, values } = await webScan(site);
    console.log(`values: ${values.length} (${values.filter((v) => v.name !== undefined).length} named)\n${markdown}`);
    expect(markdown).toMatch(/^Physical margin\/padding: 31$/m);
    const all = Number(/^All layout-mapping findings: (\d+)$/m.exec(markdown)?.[1]);
    expect(all).toBeGreaterThanOrEqual(31);
  });
});
