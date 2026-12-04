// Review round 1 of the web adoption scan (PR #44): one test per finding (S01-S20), each from the finding's own input.
// Every stylesheet, markup file and manifest written here is a test input, not a real project.
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { declarationsOf } from '../../../src/adapters/web/scan/declarations.js';
import { collectWebScan, webScan } from '../../../src/adapters/web/scan.js';
import { tempDir } from '../../helpers/temp.js';

// A temp project holding `files` (test inputs).
function project(files: Record<string, string>): string {
  const dir = realpathSync(tempDir('izzy-web-scan-r1-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}
const ASTRO = '{"dependencies":{"astro":"7.4.2"}}';

describe('S01: every read goes through one capped reader and one budget, regular files only', () => {
  it('a manifest symlinked inside the project is not a second package', async () => {
    const dir = project({ 'package.json': ASTRO, 'app/x.css': 'a{}' });
    symlinkSync(path.join(dir, 'package.json'), path.join(dir, 'app/package.json'));
    const facts = await collectWebScan(dir);
    expect(facts.packages.map((p) => p.dir)).toEqual(['.']);
  });

  it('a manifest over the cap is named and never parsed', async () => {
    const dir = project({ 'package.json': `{"dependencies":{"astro":"7.4.2"},"description":"${'x'.repeat(400)}"}` });
    const facts = await collectWebScan(dir, { maxFileBytes: 100 });
    expect(facts.packages).toEqual([]);
    expect(facts.tooLarge).toEqual(['package.json']);
  });

  it('manifests and Astro configs count in the file budget', async () => {
    const dir = project({ 'package.json': ASTRO, 'astro.config.mjs': 'export default { i18n: { locales: ["en"] } };\n', 'a.css': 'a{}' });
    const facts = await collectWebScan(dir, { maxFiles: 1 });
    expect(facts.stopped).toEqual({ read: 1, total: 3 });
    // T20 (review 2): the skipped config's routing is undetermined, never read
    expect(facts.astroI18n).toEqual([{ file: 'astro.config.mjs', routing: { state: 'undetermined', reason: "not read: past the scan's file budget" } }]);
  });
});

describe('S02: block flags live in the frame; the work is linear', () => {
  const steps = (css: string) => {
    const counter = { n: 0 };
    declarationsOf(css, { lineComments: false, steps: counter });
    return counter.n;
  };
  it('N nested blocks, each with a declaration: steps grow linearly', () => {
    const nested = (n: number) => `${'.x{margin-left:1px;'.repeat(n)}${'}'.repeat(n)}`;
    const a = steps(nested(1000));
    const b = steps(nested(4000));
    expect(a).toBeGreaterThan(0);
    expect(b / a).toBeLessThan(4.5);
  });
  it('a long whitespace run before the value: steps grow linearly', () => {
    const value = (n: number) => `a{margin-left:${' '.repeat(n)}1px x}`;
    expect(steps(value(40_000)) / steps(value(10_000))).toBeLessThan(4.5);
  });
});

describe('S04: project text in the report cannot become a link', () => {
  it('a URL as a dependency version is no autolink', async () => {
    const dir = project({ 'package.json': '{"dependencies":{"astro":"7.4.2","react":"https://example.com/react.tgz"}}' });
    const { markdown } = await webScan(dir);
    expect(markdown).toContain('react');
    expect(markdown).not.toMatch(/https:\/\/example/);
  });
});

describe('S05: <style> blocks are found as the markup parser finds them', () => {
  it('a commented-out <style> and one in a script template literal add nothing', async () => {
    const dir = project({
      'package.json': ASTRO,
      'a.html': '<!-- <style>.old{margin-left:12px}</style> -->\n<script>const t = `<style>.b{margin-left:3px}</style>`;</script>\n',
    });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map());
  });
  it('a `>` inside a quoted attribute does not end the open tag', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.html': '<style title=">">.a{margin-left:1px}</style>\n' });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map([['a.html', 1]]));
  });
  it('Astro frontmatter is code: a <style> in it is no block', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.astro': '---\nconst s = "<style>.a{margin-left:1px}</style>";\n---\n<p>x</p>\n' });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map());
  });
});

describe('S06: a brace in a custom property value is part of the value', () => {
  it('reads --config whole, invents nothing, and keeps the empty custom property', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': ':root { --config: { margin-left: 12px; }; --empty: ; }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.physicalByFile).toEqual(new Map());
    expect(facts.layoutByProperty).toEqual(new Map());
    expect(facts.tokenFiles.get('a.css')).toEqual({ root: 0, theme: 0, other: 0, preprocessor: 0, unvalued: 2 });
  });
});

describe('S07: comments, escapes and url() as the CSS tokenizer reads them', () => {
  it('a comment between two tokens does not join them', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': ':root { --gap: 1/**/px }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.values).toEqual([]);
    expect(facts.tokenFiles.get('a.css')?.unvalued).toBe(1);
  });
  it('a `/*` in an unquoted url() is no comment', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { background: url(https://example.test/a/*b); margin-left: 4px; }\n' });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map([['a.css', 1]]));
  });
  it('an escaped `)` in an unquoted url() does not end it', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { background: url(a\\);b); margin-left: 4px; }\n' });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map([['a.css', 1]]));
  });
});

describe('S08: lone CR, CRLF and LF are each a line break', () => {
  it('a declaration after a lone CR is on line 2', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a {\rmargin-left: 4px;\r}' });
    const facts = await collectWebScan(dir);
    expect(facts.values).toEqual([{ type: 'dimension', value: '4px', file: 'a.css', line: 2 }]);
  });
  it('an SCSS line comment ends at a lone CR', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.scss': '// note\r.a { margin-left: 4px; }' });
    expect((await collectWebScan(dir)).physicalByFile).toEqual(new Map([['a.scss', 1]]));
  });
  it('CRLF counts one line per break', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a {\r\n\r\n  margin-left: 4px;\r\n}' });
    expect((await collectWebScan(dir)).values).toEqual([{ type: 'dimension', value: '4px', file: 'a.css', line: 3 }]);
  });
});

describe('S09: the two physical figures follow their own definitions', () => {
  it('@page margin-left is a physical margin declaration, and no layout-mapping finding', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '@page { margin-left: 1cm }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.physicalByFile).toEqual(new Map([['a.css', 1]]));
    expect(facts.layoutByProperty).toEqual(new Map());
  });
  it('property names in transition-property values are layout-mapping findings, as stylelint reports them', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': 'a { transition-property: width, margin-left }\nb { will-change: left }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.layoutByProperty).toEqual(new Map([['width', 1], ['margin-left', 1], ['left', 1]]));
    expect(facts.physicalByFile).toEqual(new Map());
  });
});

describe('S10: every table sums to its headline', () => {
  it('51 files with one physical declaration each: the rows and the remainder sum to 51', async () => {
    const files: Record<string, string> = { 'package.json': ASTRO };
    for (let i = 0; i < 51; i++) files[`s/f${String(i).padStart(2, '0')}.css`] = '.a { margin-left: 1px; color: #fff }\n';
    const { markdown } = await webScan(project(files));
    expect(markdown).toMatch(/^Physical margin\/padding: 51$/m);
    const section = (title: string) => markdown.slice(markdown.indexOf(`### ${title}`), markdown.indexOf('###', markdown.indexOf(`### ${title}`) + 4));
    const cells = (s: string, col: number) =>
      s.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| File') && !l.startsWith('| ---') && !l.startsWith('| Property'))
        .map((l) => Number(l.split('|')[col + 1]!.trim() || 'NaN'));
    const physical = section('Physical properties').split('Every finding')[0]!;
    expect(cells(physical, 1).reduce((a, b) => a + b, 0)).toBe(51);
    const raw = section('Raw values per file');
    expect(cells(raw, 1).reduce((a, b) => a + b, 0)).toBe(51); // colour
    expect(cells(raw, 2).reduce((a, b) => a + b, 0)).toBe(51); // space
  });
});

describe('S11: an escaped spelling is the same identity everywhere', () => {
  it('color: r\\65 d is the colour red, and --br\\61 nd is --brand', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { color: r\\65 d }\n:root { --br\\61 nd: #fff }\n' });
    const { values } = await collectWebScan(dir);
    expect(values).toContainEqual({ type: 'color', value: 'r\\65 d', file: 'a.css', line: 1 });
    expect(values).toContainEqual({ type: 'color', value: '#fff', name: '--brand', file: 'a.css', line: 2 });
  });
});

describe('S12: each atom lands in the group its property gives it', () => {
  it('border: 1px solid red is one colour and one border width; animation-name: red is no colour', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { border: 1px solid red; animation-name: red }\n' });
    const facts = await collectWebScan(dir);
    expect(facts.rawByFile.get('a.css')).toEqual(new Map([['color', 1], ['border-width', 1]]));
    expect(facts.values).toEqual([
      { type: 'dimension', value: '1px', file: 'a.css', line: 1 },
      { type: 'color', value: 'red', file: 'a.css', line: 1 },
    ]);
  });
});

describe('S13: each value is placed on its own line', () => {
  it('a multiline margin gives each value its line', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a {\n  margin:\n    10px\n    20px;\n}\n' });
    expect((await collectWebScan(dir)).values).toEqual([
      { type: 'dimension', value: '10px', file: 'a.css', line: 3 },
      { type: 'dimension', value: '20px', file: 'a.css', line: 4 },
    ]);
  });
});

describe('S14: a named value is the whole declaration, one concrete value', () => {
  it('--accent: var(--brand, #369) is no named colour; its fallback is a raw one', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': ':root { --accent: var(--brand, #369) }\n' });
    const { values } = await collectWebScan(dir);
    expect(values).toEqual([{ type: 'color', value: '#369', file: 'a.css', line: 1 }]);
  });
});

describe('S15: font stacks and shadows by their grammar', () => {
  it('a font-family list with a digit in a quoted name is one font value', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { font-family: "Inter 18", Arial, sans-serif }\n' });
    expect((await collectWebScan(dir)).values).toEqual([{ type: 'fontFamily', value: '"Inter 18", Arial, sans-serif', file: 'a.css', line: 1 }]);
  });
  it('box-shadow with zero offsets is one shadow', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { box-shadow: 0 0 #0008 }\n' });
    expect((await collectWebScan(dir)).values).toEqual([{ type: 'shadow', value: '0 0 #0008', file: 'a.css', line: 1 }]);
  });
});

describe('S16: the dependency inventory reads the root and the workspace manifests', () => {
  it('root dev dependencies are reported beside an app that declares the framework', async () => {
    const dir = project({
      'package.json': '{"private":true,"workspaces":["apps/*"],"devDependencies":{"jest-axe":"10.0.0","styled-components":"6.1.19"}}',
      'apps/web/package.json': '{"dependencies":{"react":"19.2.0"}}',
    });
    const s = await webScan(dir);
    expect(s.markdown).toContain('jest-axe');
    expect(s.unsupported).toEqual(['styled-components']);
    expect(s.markdown).toContain('- apps/web: react 19\\.2.0'); // markdownInline escapes a leading `19.`
  });
});

describe('S17: one exclusion rule, by path segment at every depth, for every discovery path', () => {
  it('a nested tokens-dist and a build/package.json are excluded', async () => {
    const dir = project({
      'package.json': ASTRO,
      'apps/web/tokens-dist/generated.css': '.a { margin-left: 1px }\n',
      'build/package.json': '{"dependencies":{"react":"19.2.0"}}',
    });
    const facts = await collectWebScan(dir);
    expect(facts.physicalByFile).toEqual(new Map());
    expect(facts.packages.map((p) => p.dir)).toEqual(['.']);
  });
});

describe('S18: a directive counts only inside a real comment', () => {
  it('a string that reads like a directive is none; the report says script files are not read', async () => {
    const dir = project({ 'package.json': ASTRO, 'a.css': '.a { content: "stylelint-disable" }\n/* stylelint-disable color-named */\n' });
    const facts = await collectWebScan(dir);
    expect(facts.markers).toEqual(new Map([['stylelint-disable', 1]]));
    expect((await webScan(dir)).markdown).toMatch(/ESLint directives in script files are not counted/);
  });
});

describe('S19: Astro i18n routing from the static config, never evaluated', () => {
  const i18n = async (config: string) => {
    const dir = project({ 'package.json': ASTRO, 'astro.config.mjs': config });
    return (await webScan(dir)).markdown.match(/^- Astro `i18n` routing: (.*)$/m)?.[1];
  };
  it('a comment is not configuration; a quoted key is; a spread is undetermined', async () => {
    expect(await i18n('// i18n: add later\nexport default defineConfig({});\n')).toBe('not configured');
    expect(await i18n("export default defineConfig({ 'i18n': { locales: ['en'], defaultLocale: 'en' } });\n")).toMatch(/^configured in astro\.config\.mjs/);
    expect(await i18n('import base from "./base.mjs";\nexport default defineConfig({ ...base });\n')).toMatch(/^undetermined/);
  });
});
