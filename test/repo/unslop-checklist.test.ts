// The unslop review checklist, skills/izzy-ds/unslop.md (docs/plans/2026-11-01-unslop.md Task 5): the kit's one CC BY
// 4.0 file, adapted from heydamir/unslop. These tests keep its credit in place and its citations honest: every kit rule
// it says `izzy-ds check` runs exists in src/, and every impeccable rule it cites is one impeccable's detector reports.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { engineBinary } from '../../src/adapters/web/source/impeccable-run.js';
import { COPY_RULE } from '../../src/check/copy-tells.js';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const read = (repoPath: string) => readFileSync(path.join(repoRoot, repoPath), 'utf8');
const CHECKLIST = 'skills/izzy-ds/unslop.md';
// Test inputs (test/fixtures/unslop/README.md): the smallest CSS and HTML each cited impeccable rule fires on.
const PROBES = ['test/fixtures/unslop/probe.css', 'test/fixtures/unslop/probe.html'];

// The rules this plan adds (Tasks 2-4, and Plan 4 Task 12's rendered one): the checklist tells the agent not to review them.
const PLAN_RULES = [
  'web/copy-emoji', 'web/copy-exclamation', 'web/transition-all', 'web/animated-layout-property', 'web/hover-scale', 'web/looping-animation',
  'ios/copy-emoji', 'ios/copy-exclamation', // Plan 5 Task 5's String Catalog copy units, cited once the adapter is registered (Task 11)
  'android/copy-emoji', 'android/copy-exclamation', // Plan 6's string-resource copy units (copy.ts), cited with the registration (Task 11)
];

// Markdown paragraphs: the blocks between blank lines, headings left out.
const paragraphs = (md: string) => md.split(/\n[ \t]*\n/).map((b) => b.trim()).filter((b) => b !== '' && !b.startsWith('#'));
// The distinct ids a pattern's first group captures, sorted.
const cited = (md: string, pattern: RegExp) => [...new Set([...md.matchAll(pattern)].map((m) => m[1]!))].sort();
const KIT_CITE = /`((?:web|ios|android)\/[^`\s]+)`/g;
const IMPECCABLE_CITE = /`impeccable:([^`\s]+)`/g;

// PR #16 row 7, with round 2's row 13: what impeccable 4.7.0's detector reads each cited rule in, from
// `impeccable detect --json --no-config --no-design-system` on one probe per rule and file type (checked 2026-11-02, 132
// files): stylesheets (CSS, SCSS, Less), the style blocks and inline styles of Vue, Svelte, Astro and HTML pages, JSX
// inline styles, Tailwind classes in HTML, JSX, Vue, Svelte and Astro, HTML page text, JSON catalogs and Markdown. A
// citation carries its note right after the id, so the agent reviews the sign by hand everywhere else.
const SCOPE_NOTES: Record<string, string> = {
  'ai-color-palette': 'HTML pages and Tailwind gradient classes only',
  'gradient-text': 'stylesheets, style blocks, HTML pages, Tailwind classes and inline styles outside JSX',
  'dark-glow': 'the inline styles and style blocks of HTML pages only',
  'overused-font': 'stylesheets, style blocks, HTML pages and inline styles outside JSX; not Tailwind classes',
  'marketing-buzzword': 'HTML pages only',
  'nested-cards': 'HTML pages only',
  'codex-grid-background': 'stylesheets, style blocks, HTML pages and inline styles outside JSX; not Tailwind classes',
  'bounce-easing': 'stylesheets, style blocks, inline styles, and Tailwind classes in JSX, Vue, Svelte and Astro',
};

function sourceText(dir: string): string {
  return readdirSync(path.join(repoRoot, dir), { withFileTypes: true })
    .map((e) => (e.isDirectory() ? sourceText(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? read(`${dir}/${e.name}`) : ''))
    .join('\n');
}

describe('the unslop review checklist', () => {
  it('opens with the CC BY 4.0 credit, then the changes', () => {
    const [credit, changes] = paragraphs(read(CHECKLIST));
    expect(credit).toContain('Adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir))');
    expect(credit).toContain('commit a6f121e');
    expect(credit).toContain('[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)');
    expect(credit).toContain('This file is licensed CC BY 4.0, not MIT');
    expect(changes).toMatch(/^Changes:/);
  });

  it('cites only kit rules that exist in src/', () => {
    const ids = cited(read(CHECKLIST), KIT_CITE);
    expect(ids).toEqual(expect.arrayContaining(PLAN_RULES));
    const src = sourceText('src');
    // A platform's copy rule ids are composed from COPY_RULE (copy.ts: `web/${COPY_RULE[kind]}`, ios/source/copy.ts:
    // `ios/${COPY_RULE[kind]}`, android/copy.ts: `android/${COPY_RULE[kind]}`), not written out.
    const composed = ['web', 'ios', 'android'].flatMap((p) => Object.values(COPY_RULE).map((rule) => `${p}/${rule}`));
    const exists = (id: string) => src.includes(`'${id}'`) || composed.includes(id);
    expect(ids.filter((id) => !exists(id))).toEqual([]);
  });

  // A fast test, in every CI job: the native engine scans both probes in tens of milliseconds. An engine that isn't
  // installed (a platform without its optional dependency) fails it; it never skips.
  it("cites only impeccable rules impeccable's detector reports on the probes", async () => {
    const ids = cited(read(CHECKLIST), IMPECCABLE_CITE);
    expect(ids.length).toBeGreaterThan(0);
    // the repo's devDependency, through its native engine as the kit runs it (never the npm shim, which may download)
    const engine = await engineBinary(repoRoot).catch((err: unknown) => {
      throw new Error(`impeccable's native engine checks the checklist's impeccable citations: ${(err as Error).message}`);
    });
    const run = spawnSync(engine, ['detect', '--json', '--no-config', '--no-design-system', ...PROBES], {
      cwd: repoRoot, encoding: 'utf8', timeout: 60_000,
    });
    expect(run.status, run.stderr).toBe(2); // 2: the scan completed, with findings
    const found = new Set((JSON.parse(run.stdout) as { antipattern: string }[]).map((f) => f.antipattern));
    expect(ids.filter((id) => !found.has(id))).toEqual([]);
  }, 90_000);

  it('gives each impeccable citation its scope note: the file types the detector reads it in', () => {
    const md = read(CHECKLIST);
    expect(cited(md, IMPECCABLE_CITE)).toEqual(Object.keys(SCOPE_NOTES).sort());
    for (const m of md.matchAll(/`impeccable:([^`\s]+)`([^)]*)\)/g)) {
      expect(m[2], `impeccable:${m[1]}`).toBe(`, ${SCOPE_NOTES[m[1]!]}`);
    }
    // and the agent is told what to do where a check doesn't read
    expect(md).toContain('review the sign by hand everywhere else');
  });

  it("says what the copy and motion rules don't read", () => {
    const md = read(CHECKLIST);
    expect(md).not.toContain('Every UI string lives in a translation catalog');
    // each line that cites a copy rule says it reads JSON catalogs only
    for (const line of md.split('\n').filter((l) => /`web\/copy-/.test(l))) expect(line).toMatch(/JSON catalogs only/);
    expect(md).toMatch(/hard-coded strings and other catalog formats \(`\.po`\)/i);
    expect(md).toMatch(/framer-motion/);
    expect(md).toMatch(/GSAP/);
    for (const id of ['web/tailwind-off-scale', 'web/tailwind-utility-value']) expect(cited(md, KIT_CITE), id).toContain(id);
  });

  it('is credited in CREDITS.md and the README', () => {
    for (const file of ['CREDITS.md', 'README.md']) {
      expect(read(file), file).toContain('https://github.com/heydamir/unslop');
      expect(read(file), file).toContain('CC BY 4.0');
    }
  });
});
