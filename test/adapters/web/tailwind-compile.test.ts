// Plan 4 Task 22: Tailwind classes compiled with the project's own Tailwind (the real tailwindcss 4.3.3, the kit's
// devDependency) and judged. test/fixtures/web-tailwind is a test input (see its README.md); tests that need another
// layout copy it to a temporary directory and change the copy, linking the kit's node_modules unless Tailwind must be
// absent. Every expectation holds with and without the W1 fixes stream's wider theme reset (H1(a)).
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, Finding } from '../../../src/core/types.js';
import { fingerprintAll } from '../../../src/check/baseline.js';
import { runBuild } from '../../../src/build/run-build.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { readWebProject } from '../../../src/adapters/web/project.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';
import { applySitesOf, blankResets, buildTailwind, registeredProperties } from '../../../src/adapters/web/source/tailwind-compile.js';
import postcss from 'postcss';
import { spawnSync } from 'node:child_process';
import { tailwindUnits } from '../../../src/adapters/web/source/tailwind-judge.js';
import { selectedClasses } from '../../../src/adapters/web/source/css-ident.js';
import { tempDir } from '../../helpers/temp.js';
import { leastOf, logCost } from '../../helpers/cpu.js';
import { git, isolateGit } from '../../support/git.js';

const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-tailwind'));
const ALL: CheckScope = { all: true };
const RULE = 'web/tailwind-utility-value';
const OFF_SCALE = 'web/tailwind-off-scale';

async function ctxOf(root: string, scope: CheckScope = ALL): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  return {
    root,
    config,
    options: webOptionsSchema.parse(config.platforms.web?.options ?? {}),
    registry: await loadRegistry(root),
    specs: [],
    tier: 'pr',
    scope,
  };
}
const tailwind = async (root: string, scope: CheckScope = ALL) => tailwindUnits(await ctxOf(root, scope));

const temps: string[] = [];
/**
 * A copy of the fixture in a temporary directory, a git repository of its own (a build asks git about it), changed by
 * `edit`, with the kit's node_modules linked unless `link` is false.
 */
function copyOf(edit: (root: string) => void, link = true): string {
  const dir = realpathSync(tempDir('izzy-tailwind-'));
  temps.push(dir);
  const root = path.join(dir, 'project');
  cpSync(fixture, root, { recursive: true });
  git(root, 'init', '-q');
  if (link) symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  edit(root);
  return root;
}
const write = (root: string, file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
const read = (root: string, file: string) => readFileSync(path.join(root, file), 'utf8');
const editJson = (root: string, file: string, change: (json: Record<string, unknown>) => void) => {
  const json = JSON.parse(read(root, file)) as Record<string, unknown>;
  change(json);
  write(root, file, `${JSON.stringify(json, null, 2)}\n`);
};
const webOptions = (json: Record<string, unknown>) => (json.platforms as { web: { options: Record<string, unknown> } }).web.options;
afterAll(() => {
  for (const d of temps) rmSync(d, { recursive: true, force: true });
});

// The README's tables, written with the fixture before the implementation.
function readmeTable(title: string): string[][] {
  const section = read(fixture, 'README.md').split(/^## /m).find((s) => s.startsWith(title));
  if (section === undefined) throw new Error(`the fixture README has no "## ${title}" section`);
  return section
    .split('\n')
    .filter((l) => l.startsWith('|'))
    .slice(2)
    .map((l) => l.slice(1, -1).split('|').map((c) => c.trim().replace(/^`(.*)`$/, '$1')));
}
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const findingsOf = (units: CheckUnitResult[]) => units.flatMap((u) => u.findings);
const at = (findings: Finding[], file: string, line: number, token: string) =>
  findings.filter((f) => f.file === file && f.line === line && f.snippet === token);
const only = (units: CheckUnitResult[], id: string) => {
  const found = units.find((u) => u.unit === id);
  if (found === undefined) throw new Error(`no unit ${id}; units: ${units.map((u) => `${u.unit} ${u.outcome}`).join(', ')}`);
  return found;
};

describe('the Tailwind check on test/fixtures/web-tailwind', () => {
  let units: CheckUnitResult[];
  let findings: Finding[];
  beforeAll(async () => {
    units = await tailwind(fixture);
    findings = findingsOf(units);
  }, 60_000);

  it('gives the README unit set', () => {
    expect(units.map((u) => [u.unit, u.outcome]).sort((a, b) => byText(a[0]!, b[0]!))).toEqual(
      readmeTable('Expected Tailwind units').sort((a, b) => byText(a[0]!, b[0]!)),
    );
  });

  it('gives exactly the README findings: each class that compiles to a raw value, where it is written', () => {
    const raw = findings.filter((f) => f.rule !== OFF_SCALE);
    const rows = [...new Set(raw.map((f) => JSON.stringify([f.file, String(f.line), f.snippet])))].map((r) => JSON.parse(r) as string[]);
    const key = (r: string[]) => r.join('\u0000');
    expect(rows.map(key).sort(byText)).toEqual(readmeTable('Expected Tailwind findings').map(key).sort(byText));
    for (const f of raw) {
      expect(f).toMatchObject({ rule: RULE, scope: 'web', stage: 'source' });
      expect(isRepoPath(f.file!)).toBe(true);
      expect(f.message).toMatch(new RegExp(`^Tailwind class "${f.snippet!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"( in @apply)? \\(column \\d+\\) compiles to "`));
    }
  });

  it("fails the report's classes, each on its own column with the declaration it compiles to", () => {
    const card = 'src/components/Card.tsx';
    const cases: [string, number, string][] = [
      ['rounded-full', 23, 'border-radius: calc(infinity * 1px)'],
      ['border', 36, 'border-width: 1px'],
      ['p-px', 43, 'padding: 1px'],
      ['leading-none', 48, 'line-height: 1'],
      ['duration-150', 61, 'transition-duration: 150ms'],
      ['transition', 74, 'transition-timing-function: var(--tw-ease, '],
    ];
    for (const [token, column, compiled] of cases) {
      const hit = at(findings, card, 7, token);
      expect(hit.length, token).toBeGreaterThan(0);
      expect(hit[0]!.message, token).toContain(`(column ${column}) compiles to "${compiled}`);
      expect(hit[0]!.symbol, token).toBe('Card');
    }
    // one finding for leading-none: its --tw-leading slot holds the line-height it also writes itself
    expect(at(findings, card, 7, 'leading-none')).toHaveLength(1);
  });

  it("names the fix for a transition utility's default easing", () => {
    const [transition] = at(findings, 'src/components/Card.tsx', 7, 'transition');
    expect(transition!.message).toContain('declare motion.easing.standard in your tokens');
    expect(transition!.message).not.toContain('.;'); // one sentence: the hint follows the violation without its full stop
    expect(transition!.message).toContain('duration-(--fx-motion-duration-<name>) beside transition-[<property>]');
  });

  it('judges md:, hover:, dark: and [&>*]: variants, each on its own token', () => {
    const tokens = ['md:p-px', 'hover:p-px', 'dark:p-px', '[&>*]:p-px'];
    const columns = tokens.map((t) => {
      const hit = at(findings, 'src/components/Card.tsx', 9, t);
      expect(hit, t).toHaveLength(1);
      expect(hit[0]!.message, t).toContain('compiles to "padding: 1px"');
      return /\(column (\d+)\)/.exec(hit[0]!.message)![1];
    });
    expect(new Set(columns).size).toBe(4);
    expect(at(findings, 'src/page.html', 2, 'md:rounded-full')[0]!.message).toContain('(column 11)');
  });

  it('fails max-w-3xl, container and @md:max-w-3xl, naming the class, and passes a token size utility', () => {
    const card = 'src/components/Card.tsx';
    expect(at(findings, card, 13, 'max-w-3xl')[0]!.message).toContain('"var(--container-3xl)" in "max-width" is not a registry token');
    expect(at(findings, card, 13, '@md:max-w-3xl')[0]!.message).toContain('"var(--container-3xl)" in "max-width"');
    const container = at(findings, card, 13, 'container');
    expect(container.length).toBeGreaterThan(0);
    for (const f of container) expect(f.message).toMatch(/^Tailwind class "container" \(column 31\) compiles to "max-width: [\d.]+rem": Raw value/);
    expect(at(findings, card, 8, 'max-w-inline-md')).toEqual([]);
  });

  it("passes the registry utilities, Tailwind's own slots included", () => {
    for (const token of ['p-inline-md', 'bg-action-primary', 'text-text-default', 'rounded-control', 'shadow-raised', 'md:p-inline-md']) {
      expect(at(findings, 'src/components/Card.tsx', 8, token), token).toEqual([]);
    }
    expect(only(units, 'web:source:tailwind:src/components/Tokens.tsx')).toMatchObject({ outcome: 'pass', findings: [] });
  });

  it('fails ring through the slot it fills, once', () => {
    const ring = at(findings, 'src/components/Card.tsx', 12, 'ring');
    expect(ring).toHaveLength(1);
    expect(ring[0]!.message).toContain('compiles to "--tw-ring-shadow: ');
  });

  it('keeps color-mix() raw, and suggests an alpha token for an opacity modifier', () => {
    const [mix] = at(findings, 'src/components/Card.tsx', 14, 'bg-action-primary/50');
    expect(mix!.message).toContain('color-mix(in oklab, var(--fx-color-action-primary) 50%, transparent)');
    expect(mix!.message).toContain('the /50 opacity modifier mixes the colour in the browser: declare the translucent colour as its own token (an alpha token)');
    expect(mix!.message).not.toContain('.;');
  });

  it('reports a declaration where it is written: @utility and hand-written rules at globals.css, not at their uses', () => {
    expect(at(findings, 'src/components/Card.tsx', 11, 'card')).toEqual([]);
    expect(at(findings, 'src/components/Card.tsx', 11, 'my-pad')).toEqual([]);
  });

  it('places what @source inline(…) generates on that at-rule', () => {
    const [inline] = at(findings, 'src/app/globals.css', 4, 'p-px');
    expect(inline!.message).toMatch(/^Tailwind class "p-px" \(column 1\) compiles to "padding: 1px": Raw value "1px" in "padding"; use a design token/);
    expect(inline!.symbol).toBe('@source inline');
  });

  it('judges @apply classes in a CSS module and in a Vue <style> block, on their line and column', () => {
    const [css] = at(findings, 'src/styles/button.module.css', 5, 'rounded-full');
    expect(css!.message).toContain('Tailwind class "rounded-full" in @apply (column 10) compiles to "border-radius: calc(infinity * 1px)"');
    expect(css!.symbol).toBe('.btn');
    expect(at(findings, 'src/styles/button.module.css', 5, 'p-inline-md')).toEqual([]);
    expect(at(findings, 'src/components/Panel.vue', 12, 'border')[0]!.message).toContain('in @apply (column 10)');
  });

  it("judges the class helpers' string arguments, the project's own helper included", () => {
    const helpers = 'src/components/Helpers.tsx';
    expect(at(findings, helpers, 7, 'rounded-full')).toHaveLength(1); // a cva variant value
    expect(at(findings, helpers, 8, 'p-px')).toHaveLength(1); // a tv slot
    expect(at(findings, helpers, 8, 'border')).toHaveLength(1); // a tv variant's slot value
    expect(at(findings, helpers, 14, 'duration-150')).toHaveLength(1); // twJoin, a conditional's branch
    expect(at(findings, helpers, 15, 'p-px')).toHaveLength(1); // twMerge, an array's object key
    expect(at(findings, helpers, 16, 'rounded-full')).toHaveLength(1); // classnames, an object key
    expect(at(findings, helpers, 17, 'container').length).toBeGreaterThan(0); // sx, from platforms.web.options.classHelpers
    for (const name of ['size', 'round', 'base', 'slots', 'media', 'variants', 'tone', 'raised']) {
      expect(findings.filter((f) => f.file === helpers && f.snippet === name), name).toEqual([]);
    }
  });

  it('annotates a finding with the marker above it', () => {
    const [marked] = at(findings, 'src/components/Card.tsx', 16, 'p-px');
    expect(marked!.suppression).toEqual({ marker: 'stylelint-disable-next-line', reason: 'test input' });
  });

  it('leaves an arbitrary value to web/tailwind-arbitrary-value, with its baseline id unchanged, and adds what it misses', async () => {
    const all = await runSource(await ctxOf(fixture));
    const card = only(all, 'web:source:templates:src/components/Card.tsx').findings;
    const arbitrary = card.filter((f) => f.rule === 'web/tailwind-arbitrary-value');
    expect(arbitrary.map((f) => f.snippet).sort()).toEqual(['p-[13px]', 'text-[13px]/[20px]']);
    expect(at(findings, 'src/components/Card.tsx', 10, 'p-[13px]')).toEqual([]);
    const [lineHeight] = at(findings, 'src/components/Card.tsx', 10, 'text-[13px]/[20px]');
    expect(lineHeight!.message).toContain('compiles to "line-height: 20px"');
    // the id the code before this task (390ff48) computes for the same finding
    const ids = fingerprintAll(arbitrary);
    expect(ids.get(arbitrary.find((f) => f.snippet === 'p-[13px]')!)!.id).toBe(P_13PX_ID);
    // runSource carries the same Tailwind units
    expect(all.filter((u) => u.unit.startsWith('web:source:tailwind'))).toEqual(units);
  }, 60_000);

  it("gives a scoped file exactly the full run's unit", async () => {
    const scoped = await tailwind(fixture, { all: false, files: ['src/components/Card.tsx'], components: [] });
    expect(scoped).toEqual([only(units, 'web:source:tailwind:src/components/Card.tsx')]);
  });

  it("splits the batch into each candidate's own build", async () => {
    const p = await readWebProject(fixture, '.');
    const candidates = [...new Set(findings.map((f) => f.snippet!)), 'p-inline-md', 'shadow-raised', 'md:p-inline-md', 'max-w-inline-md'];
    const batch = await buildTailwind(p, 'src/app/globals.css', candidates, new Set());
    for (const c of candidates) {
      const solo = await buildTailwind(p, 'src/app/globals.css', [c], new Set());
      expect(batch.byClass.get(c), c).toEqual(solo.byClass.get(c));
    }
  });
});

// Tailwind's default scale after the theme reset (follow-up to Task 22): a class that Tailwind's default theme builds but
// the project's entry builds to nothing is reported, with the token utilities of its root that the project builds.
describe('Tailwind default-scale classes on test/fixtures/web-tailwind', () => {
  let units: CheckUnitResult[];
  let offScale: Finding[];
  beforeAll(async () => {
    units = await tailwind(fixture);
    offScale = findingsOf(units).filter((f) => f.rule === OFF_SCALE);
  }, 60_000);

  it('reports exactly the README off-scale classes, each with its suggestions, nearest value first', () => {
    const rows = offScale.map((f) => [f.file!, String(f.line), f.snippet!, /; use (.*) \(at column \d+\)$/.exec(f.message)?.[1] ?? f.message]);
    const key = (r: string[]) => r.join('\u0000');
    expect(rows.map(key).sort(byText)).toEqual(readmeTable('Expected off-scale findings').map(key).sort(byText));
  });

  it('words the finding as the rule says, on the class, with its column', () => {
    const [p4] = offScale.filter((f) => f.snippet === 'p-4');
    expect(p4).toMatchObject({ rule: OFF_SCALE, scope: 'web', stage: 'source', file: 'src/components/Scale.tsx', line: 7, symbol: 'Scale' });
    expect(p4!.message).toBe('"p-4" is Tailwind\'s default scale, not a design token; use p-stack-lg, p-inline-md, p-stack-sm (at column 21)');
    const [md] = offScale.filter((f) => f.snippet === 'md:p-4');
    expect(md!.message).toMatch(/^"md:p-4" is Tailwind's default scale, not a design token; use md:p-stack-lg, md:p-inline-md, md:p-stack-sm \(at column \d+\)$/);
  });

  it('leaves plain class names, a CSS-module key, a token utility and an arbitrary value alone', () => {
    const line8 = findingsOf(units).filter((f) => f.file === 'src/components/Scale.tsx' && f.line === 8);
    expect(line8).toEqual([]);
    expect(offScale.filter((f) => ['card', 'btn', 'my-pad', 'group', 'p-inline-md', 'p-[13px]'].includes(f.snippet!))).toEqual([]);
  });

  it('keeps p-[13px] to its one web/tailwind-arbitrary-value', async () => {
    const all = await runSource(await ctxOf(fixture));
    const scale = all.filter((u) => u.unit.endsWith(':src/components/Scale.tsx')).flatMap((u) => u.findings).filter((f) => f.snippet === 'p-[13px]');
    expect(scale.map((f) => f.rule)).toEqual(['web/tailwind-arbitrary-value']);
  }, 60_000);

  it('reports an @apply of a default-scale class as off-scale, not as an unknown class', async () => {
    const root = copyOf((r) => write(r, 'src/styles/scale.module.css', '/* test input */\n.box {\n  @apply p-4;\n}\n'));
    const unit = (await tailwind(root)).find((u) => u.unit === 'web:source:tailwind:src/styles/scale.module.css');
    expect(unit?.outcome).toBe('fail');
    expect(unit!.findings.map((f) => [f.rule, f.line, f.message])).toEqual([
      [OFF_SCALE, 3, '"p-4" is Tailwind\'s default scale, not a design token; use p-stack-lg, p-inline-md, p-stack-sm (at column 10)'],
    ]);
  });

  it("blanks every theme namespace reset for the default build, the project's own included, keeping its lines", () => {
    const css = '@theme {\n  --spacing-*: initial;\n  --brand: red;\n}\n@theme inline { --*: initial; }\n.a { --x-*: 1; }\n';
    const out = blankResets(css);
    expect(out.split('\n').length).toBe(css.split('\n').length);
    expect(out).not.toContain('initial');
    expect(out).toContain('--brand: red;');
    expect(out).toContain('.a { --x-*: 1; }'); // outside @theme: left alone
  });

  // W1 guide replay N3: a colour suggestion matches the utility's role, as Plan 1's standard names spell it
  // (color.surface.*, color.text.*, color.border.* / color.focus.*): other colours only when none matches
  it('suggests the colour tokens of the utility role: surface for bg-, text for text-', async () => {
    const root = copyOf((r) => write(r, 'src/components/Colours.tsx', '// test input\nexport const C = () => <p className="bg-zinc-50 text-zinc-900" />;\n'));
    const found = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Colours.tsx' && f.rule === OFF_SCALE);
    const use = (token: string) => /; use (.*) \(at column \d+\)$/.exec(found.find((f) => f.snippet === token)!.message)?.[1];
    expect(use('bg-zinc-50')).toBe('bg-surface-default');
    expect(use('text-zinc-900')).toBe('text-text-default, text-text-on-action');
  });

  // PR #15 Codex review (P2): a `.p-4` rule the project writes in a scanned stylesheet is subtracted with the baseline,
  // so p-4 looked like it emitted nothing. A class that emits any CSS in the project's build isn't the default scale.
  it('leaves a class the project writes itself alone, and still reports one it does not write', async () => {
    expect(offScale.filter((f) => f.snippet === 'p-4').map((f) => f.line)).toEqual([7]); // the fixture writes no .p-4
    const root = copyOf((r) => write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n.p-4 {\n  padding: var(--fx-space-inline-md);\n}\n`));
    const found = findingsOf(await tailwind(root)).filter((f) => f.rule === OFF_SCALE && f.file === 'src/components/Scale.tsx');
    expect(found.map((f) => f.snippet!).sort(byText)).toEqual(['font-semibold', 'leading-10', 'md:p-4', 'tracking-tight']);
  });

  // PR #15 second Codex review (P2): a shared selector list counted only its longest class as emitted
  it('counts every class a shared selector list selects as emitted', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n.p-4,\n.custom-padding {\n  padding: var(--fx-space-inline-md);\n}\n`);
      write(r, 'src/components/Shared.tsx', '// test input\nexport const S = () => <p className="custom-padding" />;\n');
    });
    expect(findingsOf(await tailwind(root)).filter((f) => f.rule === OFF_SCALE && f.snippet === 'p-4')).toEqual([]);
  });

  // PR #15 second Codex review (P2): a class a selector only refers to isn't one its rule emits
  it.each([':not(.p-4)', '[data-kind=".p-4"]', ':has(.p-4)', ':nth-child(n of :not(.p-4))'])('leaves p-4 reported beside a rule that only refers to it: %s', async (selector) => {
    const root = copyOf((r) => write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n${selector} {\n  padding: var(--fx-space-inline-md);\n}\n`));
    const found = findingsOf(await tailwind(root)).filter((f) => f.rule === OFF_SCALE && f.snippet === 'p-4');
    expect(found.map((f) => [f.file, f.line])).toEqual([['src/components/Scale.tsx', 7]]);
  });

  // PR #15 fifth Codex review (P2): the selector list after `of` in :nth-child() and :nth-last-child() matches the
  // element itself, as :is() does
  it.each(['.p-4:hover', ':is(.p-4)', '.card .p-4', '.p-\\34 ', ':nth-child(n of .p-4)', ':nth-last-child(2 of .p-4)'])('counts p-4 as emitted by a rule that selects it: %s', async (selector) => {
    const root = copyOf((r) => write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n${selector} {\n  padding: var(--fx-space-inline-md);\n}\n`));
    expect(findingsOf(await tailwind(root)).filter((f) => f.rule === OFF_SCALE && f.snippet === 'p-4')).toEqual([]);
  });

  it('reads the classes a selector selects with the CSS tokenizer', () => {
    expect(selectedClasses('.md\\:p-4:hover, :where(.a .b) > .c, :not(.d), [x=".e"], :has(.f), .g\\31 0, ".h", :nth-child(2n of .i)')).toEqual(['md:p-4', 'a', 'b', 'c', 'g10', 'i']);
  });

  it("reads :nth-child()'s and :nth-last-child()'s `of` list as :is(), and never their An+B", () => {
    expect(selectedClasses(':nth-child(2n+1)')).toEqual([]);
    expect(selectedClasses(':nth-child(.p-4)')).toEqual([]); // no `of`: all of it is An+B
    expect(selectedClasses(':nth-child(n of :not(.p-4))')).toEqual([]);
    expect(selectedClasses(':NTH-CHILD(odd OF .a, .b)')).toEqual(['a', 'b']);
    expect(selectedClasses(':nth-last-child(2 \\6f f .c)')).toEqual(['c']); // an escaped `of`
    expect(selectedClasses(':is(:nth-child(n of .d)) :not(:nth-child(n of .e))')).toEqual(['d']);
    expect(selectedClasses(':nth-child(2nof .f)')).toEqual([]); // `2nof` is one token, a dimension: no `of`
    expect(selectedClasses(':nth-of-type(n of .g)')).toEqual([]); // :nth-of-type() takes no selector list
  });

  // PR #15 Codex review (P2): the default-theme build dropped every @source inline(…), so a default-scale class
  // safelisted there was never reported. It is, on that at-rule, as an inline class's raw value is.
  it('reports a default-scale class an @source inline(…) safelists, on that at-rule, and leaves a token utility alone', async () => {
    const root = copyOf((r) =>
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@source inline("p-px");\n', '@source inline("p-px");\n@source inline("p-4");\n@source inline("p-inline-md");\n')),
    );
    const found = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/app/globals.css');
    expect(found.filter((f) => f.rule === OFF_SCALE).map((f) => [f.line, f.snippet, f.symbol, f.message])).toEqual([
      [5, 'p-4', '@source inline', '"p-4" is Tailwind\'s default scale, not a design token; use p-stack-lg, p-inline-md, p-stack-sm (at column 1)'],
    ]);
    expect(found.filter((f) => f.line === 6)).toEqual([]);
  });

  // PR #15 Codex review (P3): a negative utility's value was ranked against the tokens' positive values
  it('ranks a negative utility by its size, keeping the sign: -m-4 (-16px) suggests -m-stack-lg first', async () => {
    const root = copyOf((r) => write(r, 'src/components/Negative.tsx', '// test input\nexport const N = () => <p className="-m-4" />;\n'));
    const found = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Negative.tsx' && f.rule === OFF_SCALE);
    expect(found.map((f) => /; use (.*) \(at column \d+\)$/.exec(f.message)?.[1])).toEqual(['-m-stack-lg, -m-inline-md, -m-stack-sm']);
  });

  it('says so when no token utility of the registry fits the class', async () => {
    const root = copyOf((r) => write(r, 'src/components/Blur.tsx', '// test input\nexport const B = () => <p className="text-sm" />;\n'));
    const [f] = findingsOf(await tailwind(root)).filter((x) => x.file === 'src/components/Blur.tsx');
    expect(f).toMatchObject({ rule: OFF_SCALE, snippet: 'text-sm' });
    expect(f!.message).toBe('"text-sm" is Tailwind\'s default scale, not a design token; no token utility of the registry fits text-*: add a font-size token, or use an arbitrary value with a registry variable (at column 38)');
  });
});

// Pinned from a run of the same test file on the code before this task (390ff48): the id of `p-[13px]`'s
// web/tailwind-arbitrary-value finding in Card.tsx.
const P_13PX_ID = 'sha256:ac5008cb6933654577e5cbdffe7863f175bcd0bf9e7e55653979b7998d35c3fd';

describe('the transition fix the message names', () => {
  // Only the test that builds: the others load the kit's own packages, and in CI's container git reads the kit's checkout
  // only by the safe.directory entry of the global config, which isolateGit() hides.
  beforeEach(() => isolateGit());
  afterEach(() => vi.unstubAllEnvs());

  it('passes transition-[<property>] beside ease-<token> and duration-(…), and maps the standard easing as the default', async () => {
    const root = copyOf((r) => {
      // test input: the fixture's motion tokens with a standard easing
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', standard: { $value: [0.2, 0, 0, 1] } };
      });
      write(r, 'src/components/Card.tsx', [
        '// Test input for izzy-ds tests (Plan 4 Task 22): a transition written with registry tokens.',
        'export const Fade = () => <p className="transition-[opacity] ease-standard duration-(--fx-motion-duration-fast)" />;',
        'export const Plain = () => <p className="transition" />;',
        '',
      ].join('\n'));
    });
    await runBuild(root, await loadConfig(root));
    expect(read(root, 'tokens-dist/css/tailwind.css')).toContain('--default-transition-timing-function: var(--fx-motion-easing-standard);');
    const card = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Card.tsx');
    expect(card.filter((f) => f.line === 2)).toEqual([]);
    // transition alone: its easing is the token now (its duration depends on the theme reset, so it isn't asserted)
    expect(card.filter((f) => f.line === 3 && f.message.includes('transition-timing-function'))).toEqual([]);
  }, 60_000);
});

// unslop plan Task 4: the motion rules (motion-check.ts) on each class's compiled declarations, under the fixture's
// token theme, reported as the motion rule on the class, never as web/tailwind-utility-value.
describe('motion rules on compiled Tailwind classes', () => {
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  const COMPONENT = 'src/components/Motion.tsx';
  const SHEET = 'src/styles/motion.module.css';
  // test inputs: one class per line, so a finding's line names its class
  const componentLines = [
    '// Test input for izzy-ds tests (unslop plan Task 4): motion classes, one per line. Not a real component.',
    'export function Motion() {',
    '  return (',
    '    <div className="group">',
    '      <p className="transition-all duration-300" />',
    '      <p className="hover:scale-105" />',
    '      <p className="group-hover:scale-105" />',
    '      <p className="transition-[width] duration-300" />',
    '      <p className="transition" />',
    '      <p className="transition-colors" />',
    '      <p className="active:scale-95" />',
    '      <p className="hover:bg-surface-default" />',
    '      <p className="hover:scale-95" />',
    '    </div>',
    '  );',
    '}',
    '',
  ];
  const sheetLines = [
    '/* Test input for izzy-ds tests (unslop plan Task 4): @apply of motion classes. */',
    '.lift {',
    '  @apply hover:scale-105;',
    '}',
    '.card:hover {',
    '  @apply scale-105;',
    '}',
    '.calm:not(:hover) {',
    '  @apply scale-105;',
    '}',
    '@keyframes grow {',
    '  to {',
    '    @apply w-full;',
    '  }',
    '}',
    '',
  ];
  const HOVER = (shown: string) => `scaling up on hover ("${shown}") moves what's under the pointer; use a color or surface step on hover, and keep scale for press (:active)`;
  const columnOf = (lines: string[], line: number, token: string) => lines[line - 1]!.indexOf(token) + 1;
  const motionOf = (findings: Finding[], file: string) => findings.filter((f) => MOTION.has(f.rule) && f.file === file);

  let findings: Finding[];
  beforeAll(async () => {
    const root = copyOf((r) => {
      write(r, COMPONENT, componentLines.join('\n'));
      write(r, SHEET, sheetLines.join('\n'));
    });
    findings = findingsOf(await tailwind(root));
  }, 60_000);

  it('fails transition-all, hover:scale-105, group-hover:scale-105 and transition-[width], once each, as the motion rule', () => {
    const cases: [number, string, string, string, string][] = [
      [5, 'transition-all', 'web/transition-all', 'transition-property: all', '"transition-property: all" animates every property, layout included; name the properties instead (transition-property: color, background-color, opacity, transform)'],
      [6, 'hover:scale-105', 'web/hover-scale', '--tw-scale-x: 105%', HOVER('--tw-scale-x: 105%')],
      [7, 'group-hover:scale-105', 'web/hover-scale', '--tw-scale-x: 105%', HOVER('--tw-scale-x: 105%')],
      [8, 'transition-[width]', 'web/animated-layout-property', 'transition-property: width', 'animating "width" re-runs layout on every frame; animate transform or opacity instead'],
    ];
    for (const [line, token, rule, compiled, motion] of cases) {
      const found = motionOf(findings, COMPONENT).filter((f) => f.line === line);
      expect(found, token).toEqual([
        {
          rule,
          scope: 'web',
          stage: 'source',
          message: `Tailwind class "${token}" (column ${columnOf(componentLines, line, token)}) compiles to "${compiled}": ${motion}`,
          file: COMPONENT,
          line,
          symbol: 'Motion',
          snippet: token,
        },
      ]);
    }
  });

  it('fails @apply hover:scale-105 in a CSS file, saying in @apply', () => {
    const found = motionOf(findings, SHEET).filter((f) => f.line === 3);
    expect(found).toEqual([
      {
        rule: 'web/hover-scale',
        scope: 'web',
        stage: 'source',
        message: `Tailwind class "hover:scale-105" in @apply (column ${columnOf(sheetLines, 3, 'hover:scale-105')}) compiles to "--tw-scale-x: 105%": ${HOVER('--tw-scale-x: 105%')}`,
        file: SHEET,
        line: 3,
        symbol: '.lift',
        snippet: 'hover:scale-105',
      },
    ]);
  });

  it('passes transition, transition-colors, active:scale-95, hover:bg-surface-default (a token utility) and hover:scale-95 (95%: a scale-down)', () => {
    expect(motionOf(findings, COMPONENT).filter((f) => (f.line ?? 0) >= 9)).toEqual([]);
  });

  it('reports a class compiling to several --tw-scale-* slots plus scale: once per class site, per motion rule', () => {
    // --tw-scale-x, --tw-scale-y and --tw-scale-z each break web/hover-scale with a message of its own
    const scale = motionOf(findings, COMPONENT).filter((f) => f.snippet === 'hover:scale-105' || f.snippet === 'group-hover:scale-105');
    expect(scale.map((f) => [f.line, f.rule])).toEqual([
      [6, 'web/hover-scale'],
      [7, 'web/hover-scale'],
    ]);
  });

  it("reads an @apply's enclosing rules: under :hover it fails, under :not(:hover) it passes, in @keyframes a layout property fails", () => {
    expect(motionOf(findings, SHEET).map((f) => [f.line, f.rule, f.message])).toEqual([
      [3, 'web/hover-scale', expect.any(String)],
      [6, 'web/hover-scale', `Tailwind class "scale-105" in @apply (column 10) compiles to "--tw-scale-x: 105%": ${HOVER('--tw-scale-x: 105%')}`],
      [13, 'web/animated-layout-property', 'Tailwind class "w-full" in @apply (column 12) compiles to "width: 100%": animating "width" re-runs layout on every frame; animate transform or opacity instead'],
    ]);
  });

  it('gives a class that builds nothing under the token theme its off-scale finding only, whatever the default theme builds', async () => {
    // test input: `transition-size` builds `transition-property: width` once the project's own reset is blanked (the
    // default-theme build), and nothing under the project's theme
    const root = copyOf((r) => {
      write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n/* test input */\n@theme inline {\n  --transition-property-size: width;\n}\n@theme {\n  --transition-property-*: initial;\n}\n`);
      write(r, 'src/components/Size.tsx', '// test input\nexport const S = () => <p className="transition-size" />;\n');
    });
    const found = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Size.tsx');
    expect(found.map((f) => [f.rule, f.snippet])).toEqual([[OFF_SCALE, 'transition-size']]);
  }, 60_000);

  it('leaves a motion finding the source pass reports where an @utility writes it to that line, not to each class', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n/* test input */\n@utility grow {\n  &:hover {\n    scale: 1.05;\n  }\n}\n`);
      write(r, 'src/components/Grow.tsx', '// test input\nexport const G = () => <p className="grow" />;\n');
    });
    const line = read(root, 'src/app/globals.css').split('\n').indexOf('    scale: 1.05;') + 1;
    const found = (await runSource(await ctxOf(root))).flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule));
    expect(found.map((f) => [f.file, f.line, f.rule])).toEqual([['src/app/globals.css', line, 'web/hover-scale']]);
  }, 60_000);

  // PR #16: the review's repros. Each runs the whole source stage (stylelint, the templates and the Tailwind check).
  const motionIn = async (root: string, scope: CheckScope = ALL) =>
    (await runSource(await ctxOf(root, scope))).flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule)).map((f) => [f.file, f.line, f.rule, f.snippet]);
  const entryLine = (root: string, text: string) => read(root, 'src/app/globals.css').split('\n').indexOf(text) + 1;
  const appendEntry = (r: string, text: string) => write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n/* test input */\n${text}`);
  const importRaw = (r: string, text: string) => {
    write(r, 'src/app/raw.txt', `/* test input */\n${text}`);
    write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "./raw.txt";'));
  };
  const scale = (selector: string, variant: string) => `${selector} {\n  @variant ${variant} {\n    scale: 1.05;\n  }\n}\n`;

  it('row 3: a scale-up inside @variant hover fails exactly once, written or applied', async () => {
    const applied = copyOf((r) => write(r, 'src/styles/card.module.css', '/* test input */\n.card {\n  @variant hover {\n    @apply scale-105;\n  }\n}\n'));
    expect(await motionIn(applied)).toEqual([['src/styles/card.module.css', 4, 'web/hover-scale', 'scale-105']]);
    const direct = copyOf((r) => appendEntry(r, '.card {\n  @variant hover {\n    scale: 1.05;\n  }\n}\n'));
    expect(await motionIn(direct)).toEqual([['src/app/globals.css', entryLine(direct, '    scale: 1.05;'), 'web/hover-scale', 'scale: 1.05']]);
    // Codex r3 #9: a class's place is read from the @apply's own params, line breaks included, never a source map
    const split = copyOf((r) => write(r, 'src/styles/split.module.css', '/* test input */\n.safe {\n  @apply scale-100;\n}\n.bad:hover {\n  @apply\n      scale-105;\n}\n'));
    expect(await motionIn(split)).toEqual([['src/styles/split.module.css', 7, 'web/hover-scale', 'scale-105']]);
  }, 60_000);

  it("row 6: a finding's place never depends on the scope, and a repo utility's consumer never gets one", async () => {
    const root = copyOf((r) => {
      appendEntry(r, '@utility grow {\n  &:hover {\n    scale: 1.05;\n  }\n}\n@utility fade {\n  transition: all 200ms;\n}\n@utility lift {\n  scale: 1.05;\n}\n');
      write(r, 'src/components/Btn.tsx', '// test input\nexport const B = () => <p className="grow fade hover:lift" />;\n');
    });
    expect(await motionIn(root)).toEqual([
      ['src/app/globals.css', entryLine(root, '    scale: 1.05;'), 'web/hover-scale', 'scale: 1.05'],
      ['src/app/globals.css', entryLine(root, '  transition: all 200ms;'), 'web/transition-all', 'transition: all 200ms'],
    ]);
    // the definitions are out of an edit scope that holds only Btn.tsx: reported nowhere, never at the class
    expect(await motionIn(root, { all: false, files: ['src/components/Btn.tsx'], components: [] })).toEqual([]);
  }, 60_000);

  it('rows 6, 7 and 13: only the built-in hover variants are hover, a /name modifier included, in a CSS module and a Vue <style>', async () => {
    const variants = ['group-pointer', 'peer-pointer', 'has-pointer', 'group-hover/not', 'peer-hover/not', 'group-hover/not-selected', 'not-hover', 'group-not-hover', 'can-hover', 'card-hover', 'any-hover'];
    const css = variants.map((v, i) => scale(`.v${i}`, v)).join('');
    const root = copyOf((r) => {
      appendEntry(r, '@custom-variant pointer (&:hover);\n@custom-variant can-hover (@media (hover: hover));\n@custom-variant card-hover (&:focus-within);\n');
      write(r, 'src/styles/v.module.css', `/* test input */\n@reference "../app/globals.css";\n${css}`);
      write(r, 'src/components/V.vue', `<template>\n  <p class="v0">test input</p>\n</template>\n<style scoped>\n@reference "../app/globals.css";\n${css}</style>\n`);
    });
    const hover = ['group-hover/not', 'peer-hover/not', 'group-hover/not-selected'];
    const found = (await motionIn(root)).map(([file, line]) => [file, variants[Math.floor((((line as number) - (file === 'src/styles/v.module.css' ? 3 : 6)) / 5))]]);
    expect(found.sort()).toEqual([...hover.map((v) => ['src/components/V.vue', v]), ...hover.map((v) => ['src/styles/v.module.css', v])].sort());
  }, 60_000);

  it('row 14 (N13): a literal :hover in a CSS module fails; a custom variant beside it gives none', async () => {
    const root = copyOf((r) => {
      appendEntry(r, '@custom-variant pointer (&:hover);\n');
      write(r, 'src/styles/n.module.css', `/* test input */\n@reference "../app/globals.css";\n.a:hover {\n  scale: 1.05;\n}\n${scale('.b', 'pointer')}`);
    });
    expect(await motionIn(root)).toEqual([['src/styles/n.module.css', 4, 'web/hover-scale', 'scale: 1.05']]);
  }, 60_000);

  // PR #16 round 4: a source finding only where one place proves it. Each repro below gave a source finding on 4e97987
  // and gives none now; the comment names the rendered rule (Plan 4 Task 12) that judges it instead. Test inputs.
  describe('round 4: what needs a second place is the rendered stage\'s', () => {
    it('a custom variant, an overridden one and a compound one: pointer, group-pointer, written and applied', async () => {
      // rendered web/hover-scale: the element is hovered with the real pointer
      const root = copyOf((r) => {
        appendEntry(r, `@custom-variant pointer (&:hover);\n@custom-variant ptr (&:hover);\n@custom-variant ptr (&:focus);\n${scale('.a', 'pointer')}${scale('.b', 'ptr')}${scale('.c', 'group-pointer')}.d {\n  @variant pointer {\n    @apply scale-105;\n  }\n}\n`);
        write(r, 'src/styles/p.module.css', `/* test input */\n@reference "../app/globals.css";\n${scale('.e', 'pointer')}.f {\n  @variant pointer {\n    @apply scale-105;\n  }\n}\n`);
        write(r, 'src/components/P.vue', `<template>\n  <p class="e">test input</p>\n</template>\n<style scoped>\n@reference "../app/globals.css";\n${scale('.e', 'pointer')}</style>\n`);
        write(r, 'src/components/P.tsx', '// test input\nexport const P = () => <p className="pointer:scale-105" />;\n');
      });
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it('an SCSS @variant made by interpolation', async () => {
      // rendered web/hover-scale
      const root = copyOf((r) => write(r, 'src/styles/s.scss', '/* test input */\n$state: hover;\n.card {\n  @variant #{$state} {\n    scale: 1.05;\n  }\n}\n'));
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it('an @apply beside hand-written transition declarations, either way round', async () => {
      // rendered web/animated-layout-property: the computed transition of the element
      const longhand = copyOf((r) => appendEntry(r, '.side {\n  @apply transition-[width];\n  transition-duration: 300ms;\n}\n.wide {\n  transition-property: width;\n  @apply duration-300;\n}\n.all {\n  transition: width;\n  @apply duration-300;\n}\n'));
      expect(await motionIn(longhand)).toEqual([]);
    }, 60_000);

    it('a utility that completes its own transition with @apply, used as a class', async () => {
      // rendered web/animated-layout-property
      const root = copyOf((r) => {
        appendEntry(r, '@utility stretch {\n  transition: width;\n  @apply duration-300;\n}\n');
        write(r, 'src/components/S.tsx', '// test input\nexport const S = () => <p className="stretch" />;\n');
      });
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it('a repo utility that sets scale, under hover:', async () => {
      // rendered web/hover-scale
      const root = copyOf((r) => {
        appendEntry(r, '@utility swell {\n  scale: 1.05;\n}\n');
        write(r, 'src/components/Swell.tsx', '// test input\nexport const L = () => <p className="hover:swell" />;\n');
      });
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it('a stylesheet the run does not scan, written or applied', async () => {
      // rendered web/transition-all and web/hover-scale
      const root = copyOf((r) => importRaw(r, '.card {\n  transition-property: all;\n}\n.card:hover {\n  scale: 1.05;\n}\n.c {\n  @variant hover {\n    @apply\n      scale-105;\n  }\n}\n'));
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it('transition-all with a zero duration: beside it, or under a condition', async () => {
      // rendered web/transition-all, in each state the page is rendered in
      const root = copyOf((r) => {
        write(r, 'src/components/Zero.tsx', [
          '// test input',
          "import { cn } from './cn';",
          'export const Z = ({ c }: { c: boolean }) => (',
          '  <div>',
          '    <p className="transition-all duration-0" />',
          "    <p className={cn('transition-all duration-300', c && 'duration-0')} />",
          '  </div>',
          ');',
          '',
        ].join('\n'));
      });
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);

    it("a class list the scan can't read whole, and a component's classes", async () => {
      // rendered web/transition-all: what reaches the element is the component's and the caller's merge
      const root = copyOf((r) => {
        write(r, 'src/components/Merge.tsx', [
          '// test input',
          "import { cn } from './cn';",
          'export const M = ({ className }: { className: string }) => (',
          '  <div>',
          "    <p className={cn('transition-all duration-300', className)} />",
          '    <p className={`transition-all duration-300 ${className}`} />',
          '    <Card className="transition-all duration-300 hover:scale-105" />',
          '    <p {...{ id: className }} className="transition-all duration-300" />',
          '  </div>',
          ');',
          '',
        ].join('\n'));
      });
      expect(await motionIn(root)).toEqual([]);
    }, 60_000);
  });

  it('round 4: a class list judged whole: a zero duration on hover keeps the base transition, a slot it sets is read', async () => {
    const root = copyOf((r) => {
      write(r, 'src/components/List.tsx', [
        '// test input',
        'export const L = () => (',
        '  <div>',
        '    <p className="transition-all duration-300 hover:duration-0" />',
        '    <p className="duration-0 hover:transition-all" />',
        '    <p className="hover:scale-105 hover:scale-100" />',
        '    <p className="hover:scale-105 hover:-translate-y-1" />',
        '  </div>',
        ');',
        '',
      ].join('\n'));
    });
    expect(await motionIn(root)).toEqual([
      ['src/components/List.tsx', 4, 'web/transition-all', 'transition-all'],
      ['src/components/List.tsx', 7, 'web/hover-scale', 'hover:scale-105'],
    ]);
  }, 60_000);

  // PR #16 round 15, row 13 (Codex medium on 52b2690..67a5bfa, a regression of row 2): a helper reached through an optional
  // call applies only when it is there, so its classes are conditional, as `cn && cn(…)`'s are, and give no motion finding.
  it("round 15, row 13: an optional helper call's classes are conditional: no motion finding", async () => {
    const root = copyOf((r) => {
      write(r, 'src/components/Optional.tsx', [
        '// test input: one case per line (PR #16 round 15, row 13)',
        'export const O = ({ cn, ui }) => (',
        '  <div>',
        '    <i className={clsx(cn?.("hover:scale-105"))} />',
        '    <i className={clsx(cn("hover:scale-105"))} />',
        '    <i className={clsx(cn && cn("hover:scale-105"))} />',
        '    <i className={cn?.("hover:scale-105")} />',
        '    <i className={clsx(ui?.cn("hover:scale-105"))} />',
        '    <i className={clsx(ui.cn?.("hover:scale-105"))} />',
        '    <i className={cn?.("transition-all duration-300")} />',
        '    <i className={cn && cn("transition-all duration-300")} />',
        '    <i className={cn("transition-all duration-300")} />',
        '  </div>',
        ');',
        '',
      ].join('\n'));
    });
    // lines 4 and 7 gave web/hover-scale at 67a5bfa (none at 52b2690); only the plain calls, lines 5 and 12, are certain
    const found = (await motionIn(root)).filter(([file]) => file === 'src/components/Optional.tsx');
    expect(found, JSON.stringify(found)).toEqual([
      ['src/components/Optional.tsx', 5, 'web/hover-scale', 'hover:scale-105'],
      ['src/components/Optional.tsx', 12, 'web/transition-all', 'transition-all'],
    ]);
  }, 60_000);

  // PR #16 round 5 (Codex rows 1, 5-8, 18-20, 25; the confirm's 3-6 and 12). Test inputs throughout; each line of a
  // component is one case, so a finding's line names its case.
  describe('round 5: one class list, as written', () => {
    const sixteen = (slot: string) => Array.from({ length: 16 }, () => `var(--tw-${slot})`).join('+');
    const LINES = [
      '// test input: one case per line (PR #16 round 5)',
      "import { cn } from './cn';",
      'export const R = ({ c }: { c: boolean }) => (',
      '  <div>',
      '    <p className="transition-all [--tw-duration:var(--tw-ease)] [--tw-ease:var(--tw-duration)]" />',
      '    <p className="transition-all duration-300" />',
      '    <button className="hover:scale-105 scale-100!" />',
      '    <button className="hover:scale-105 !scale-100" />',
      '    <button className="hover:scale-105 scale-100" />',
      '    <button className="hover:scale-105! scale-100!" />',
      '    <button className="transition-all [--tw-duration:0s]" />',
      '    <button className="transition-all [--tw-duration:200ms]" />',
      '    <button className="transition-all duration-300 [--tw-duration:0s]" />',
      '    <button className="hover:not-hover:scale-105" />',
      '    <button className="md:hover:scale-105" />',
      '    <button className="dark:group-hover:scale-105" />',
      '    <button className="focus:hover:scale-105" />',
      '    <button className="pointer:hover:scale-105" />',
      '    <button className="[&:hover]:scale-105" />',
      '    <button className="[&:not(:hover)]:scale-105" />',
      '    <button className="[&.active]:hover:scale-105" />',
      '    <button className="transition-all duration-300 transition-discrete" />',
      '    <button className="transition-all transition-colors" />',
      "    <p className={cn('duration-300', c && 'transition-[width]')} />",
      '    <p className="transition-all duration-0 duration-300" />',
      '    <div class="transition-all duration-300" className="duration-0" />',
      '    <div class="transition-all duration-300" classList={{ "duration-0": c }} />',
      "    <p className={'transition-all duration-300 ' + 'duration-' + '0'} />",
      `    <p className="transition-all [--tw-duration:calc(${sixteen('b')})] [--tw-b:calc(${sixteen('c')})] [--tw-c:calc(${sixteen('d')})] [--tw-d:var(--fx-d)]" />`,
      '    <p className="transition-all transition-[width]" />',
      '  </div>',
      ');',
      '',
    ];
    const at = (text: string) => LINES.indexOf(text) + 1;
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => {
        appendEntry(r, '@custom-variant pointer (&:hover);\n');
        write(r, 'src/components/Round5.tsx', LINES.join('\n'));
        write(r, 'src/components/Round5.astro', '<i class="transition-all duration-300" class:list={["duration-0"]} />\n<i class="transition-all" class:list={["duration-300"]} />\n');
        write(r, 'src/components/Round5.vue', '<template>\n  <div>\n    <i class="transition-all duration-300" :class="[\'duration-0\']" />\n    <i class="transition-all duration-300" :class />\n  </div>\n</template>\n');
        write(r, 'src/components/Round5.svelte', '<i class="transition-all duration-300" class:duration-0={on}></i>\n');
        write(r, 'src/pages/round5.html', '<p class="transition-all duration-300" class="duration-0">test input</p>\n');
        write(r, 'src/styles/round5.module.css', '/* test input */\n@reference "../app/globals.css";\n.btn {\n  @apply transition-all;\n  @apply hover:duration-0;\n}\n');
      });
      found = (await motionIn(root)).filter(([file]) => String(file).includes('ound5'));
    }, 120_000);
    const lines = (file: string) => found.filter(([f]) => f === file).map(([, line, rule]) => [line, rule]);

    it('row 1: a slot cycle is never filled in; a slot the list sets plainly is', () => {
      expect(lines('src/components/Round5.tsx').filter(([line]) => (line as number) <= at('    <p className="transition-all duration-300" />'))).toEqual([
        [at('    <p className="transition-all duration-300" />'), 'web/transition-all'],
      ]);
    });

    it('row 1: a slot filled in past 4,096 characters is skipped', () => {
      // slots that multiply a value at each step: rendered web/transition-all reads the computed duration
      // filled in, the duration holds a var(): non-zero by the convention, so only the cap keeps it out
      const line = LINES.findIndex((l) => l.includes('[--tw-d:var(--fx-d)]')) + 1;
      expect(lines('src/components/Round5.tsx').filter(([l]) => l === line)).toEqual([]);
    });

    it('row 6: an important scale on another class beats a hover one that isn\'t', () => {
      const scale = lines('src/components/Round5.tsx').filter(([, rule]) => rule === 'web/hover-scale').map(([line]) => LINES[(line as number) - 1]!.trim());
      expect(scale.filter((l) => l.includes('scale-100'))).toEqual(['<button className="hover:scale-105 scale-100" />', '<button className="hover:scale-105! scale-100!" />']);
    });

    it('row 7: every slot the list sets is read; one set twice is skipped', () => {
      const transitions = lines('src/components/Round5.tsx').filter(([, rule]) => rule === 'web/transition-all').map(([line]) => LINES[(line as number) - 1]!.trim());
      expect(transitions.filter((l) => l.includes('[--tw-duration:'))).toEqual(['<button className="transition-all [--tw-duration:200ms]" />']);
    });

    it('rows 8 and 18: hover needs a hover variant and only condition variants beside it; an arbitrary one is read literally', () => {
      const scale = lines('src/components/Round5.tsx').filter(([, rule]) => rule === 'web/hover-scale').map(([line]) => LINES[(line as number) - 1]!.trim());
      // rendered web/hover-scale judges the rest: a negating, focus, custom or :not(:hover) variant
      expect(scale.filter((l) => !l.includes('scale-100'))).toEqual([
        '<button className="md:hover:scale-105" />',
        '<button className="dark:group-hover:scale-105" />',
        '<button className="[&:hover]:scale-105" />',
        '<button className="[&.active]:hover:scale-105" />',
      ]);
    });

    it("row 19: transition-discrete is tailwind-merge's other family; two transition-property classes are skipped", () => {
      const transitions = lines('src/components/Round5.tsx').map(([line, rule]) => [LINES[(line as number) - 1]!.trim(), rule]);
      expect(transitions.filter(([l]) => String(l).includes('transition-discrete') || String(l).includes('transition-colors') || String(l).includes('transition-[width]'))).toEqual([
        ['<button className="transition-all duration-300 transition-discrete" />', 'web/transition-all'],
      ]);
    });

    it('row 20: the confirm\'s pinned skips (M10, M12, M22) give no source finding', () => {
      // rendered web/animated-layout-property and web/transition-all read what the element computes
      for (const text of ["    <p className={cn('duration-300', c && 'transition-[width]')} />", '    <p className="transition-all duration-0 duration-300" />']) {
        expect(lines('src/components/Round5.tsx').filter(([line]) => line === at(text)), text).toEqual([]);
      }
      expect(lines('src/styles/round5.module.css')).toEqual([]);
    });

    it("rows 5, 17 and 25: all of an element's class attributes are one list; a joined string or a repeated attribute is skipped", () => {
      // rendered web/transition-all
      for (const text of ['    <div class="transition-all duration-300" className="duration-0" />', '    <div class="transition-all duration-300" classList={{ "duration-0": c }} />', "    <p className={'transition-all duration-300 ' + 'duration-' + '0'} />"]) {
        expect(lines('src/components/Round5.tsx').filter(([line]) => line === at(text)), text).toEqual([]);
      }
      expect(lines('src/components/Round5.astro')).toEqual([[2, 'web/transition-all']]);
      expect(lines('src/components/Round5.vue')).toEqual([]);
      expect(lines('src/components/Round5.svelte')).toEqual([]);
      expect(lines('src/pages/round5.html')).toEqual([]);
    });
  });

  it('row 1: sixteen self-referencing slot terms finish fast, with no finding', async () => {
    const terms = Array.from({ length: 16 }, () => 'var(--tw-duration)').join('+');
    const root = copyOf((r) => write(r, 'src/pages/slots.html', `<p class="transition-all duration-[calc(${terms})]">test input</p>\n`));
    // the whole source run, in this thread's CPU time, where the slot terms were expanded, the least of three (round 15,
    // row 7: test/helpers/cpu.ts); its wall time is only a hang guard
    const m = await leastOf(() => motionIn(root));
    logCost('tailwind compile: sixteen self-referencing slot terms, the whole source run', m);
    expect(m.value.filter(([file]) => file === 'src/pages/slots.html')).toEqual([]);
    // CI's most in run 43504684526 (four jobs, 67a5bfa): 59.7 ms, this Mac's median 25; the bound is 2.5 times that,
    // rounded up (test/helpers/cpu.ts); the wall guard is far over five times CI's wall median (about 500 ms, the whole
    // test's duration in five CI runs)
    expect(m.cpu).toBeLessThan(150);
    expect(m.wall).toBeLessThan(15_000);
  }, 60_000);

  // PR #16 round 6 (Codex rows 2, 3, 6 and 7; the confirm's 9, 10, 12, 14 and 19). Test inputs throughout; each line of a
  // component is one case. Each case that gives nothing names the rendered rule that reads it instead.
  describe('round 6: one class list, as written', () => {
    const chain = (n: number, end: string) => ['transition-all', '[--tw-duration:var(--tw-x0)]', ...Array.from({ length: n }, (_, i) => `[--tw-x${i}:${i === n - 1 ? end : `var(--tw-x${i + 1})`}]`)].join(' ');
    const LINES = [
      '// test input: one case per line (PR #16 round 6)',
      'export const R = () => (',
      '  <div>',
      `    <p className="${chain(2000, '1s')}" />`,
      `    <p className="${chain(3, '1s')}" />`,
      `    <p className="${chain(3, '0s')}" />`,
      '    <button className="transition-all duration-300 hover:scale-105 [all:initial]!" />',
      '    <button className="transition-all [all:initial]" />',
      '    <button className="transition-all duration-300 [all:initial]" />',
      '    <button className="hover:scale-105 hover:[all:unset]" />',
      '    <i className="pointer:transition-all pointer:duration-300" />',
      '    <i className="focus:transition-all focus:duration-300" />',
      '    <i className="md:transition-all md:duration-300" />',
      '    <i className="hover:transition-all hover:duration-300" />',
      '    <i className="transition-all duration-300 focus:duration-0" />',
      '    <button className="transition-all duration-300 bg-linear-to-r from-action-primary to-surface-default" />',
      '    <button className="transition-all duration-300 drop-shadow-md drop-shadow-black" />',
      '    <p className="transition-all duration-0 *:[transition-duration:300ms]" />',
      '    <p className="transition-all duration-0 before:[transition-duration:300ms]" />',
      '    <p className="transition-all duration-0 [&>li]:[transition-duration:300ms]" />',
      '    <button className="hover:scale-105 [&:hover]:scale-100" />',
      '    <button className="hover:scale-105 group-hover:scale-100" />',
      '    <button className="hover:scale-105 focus:scale-100" />',
      '    <button className="pointer-fine:hover:scale-105" />',
      '    <button className="not-md:hover:scale-105" />',
      '    <button className="not-hover:scale-105" />',
      '    <button className="wide:hover:scale-105" />',
      '    <button className="hover:-scale-105" />',
      '    <button className="hover:-scale-95" />',
      '  </div>',
      ');',
      '',
    ];
    const at = (text: string) => LINES.findIndex((l) => l.includes(text)) + 1;
    let found: unknown[][];
    let units: CheckUnitResult[];
    beforeAll(async () => {
      const root = copyOf((r) => {
        appendEntry(r, '@custom-variant pointer (&:hover);\n@theme {\n  --breakpoint-wide: 90rem;\n}\n');
        write(r, 'src/components/Round6.tsx', LINES.join('\n'));
        write(r, 'src/components/Round6.svelte', '<i class="transition-all duration-300 duration-{0}"></i>\n<i class="transition-all duration-300 {x}"></i>\n');
        write(r, 'src/styles/round6.module.css', [
          '/* test input */',
          '@reference "../app/globals.css";',
          '.a { @apply transition-all; all: initial; }',
          '.b:hover { @apply scale-105; all: initial; }',
          '.c:not(:hover) { @apply hover:scale-105; }',
          '.d { @variant not-hover { @apply hover:scale-105; } }',
          '.e { @variant focus { @apply hover:scale-105; } }',
          '.f { @apply hover:scale-105; }',
          '',
        ].join('\n'));
      });
      units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('ound6')).map((f) => [f.file, f.line, f.rule, f.snippet]);
    }, 120_000);
    const on = (file: string, line: number) => found.filter(([f, l]) => f === file && l === line).map(([, , rule]) => rule);
    const tsx = (text: string) => on('src/components/Round6.tsx', at(text));

    it('row 2: a 2,000-slot chain never throws and gives nothing; a 3-slot one is read', () => {
      expect(units.find((u) => u.unit === 'web:source:tailwind:src/components/Round6.tsx')?.outcome).toBe('fail');
      expect(tsx('[--tw-x1999:1s]')).toEqual([]);
      expect(tsx('[--tw-x2:1s]')).toEqual(['web/transition-all']);
      expect(tsx('[--tw-x2:0s]')).toEqual([]);
    });

    it('row 3: a class setting all takes part at its place and priority', () => {
      // rendered web/transition-all and web/hover-scale
      expect(tsx('transition-all duration-300 hover:scale-105 [all:initial]!')).toEqual([]);
      expect(tsx('"transition-all [all:initial]"')).toEqual([]);
      expect(tsx('transition-all duration-300 [all:initial]')).toEqual([]);
      expect(tsx('hover:scale-105 hover:[all:unset]')).toEqual([]);
      expect(on('src/styles/round6.module.css', 3)).toEqual([]);
      expect(on('src/styles/round6.module.css', 4)).toEqual([]);
    });

    it('row 6: an expression in a class attribute makes it dynamic', () => {
      // rendered web/transition-all
      expect(found.filter(([f]) => f === 'src/components/Round6.svelte')).toEqual([]);
    });

    it('row 7: transitions use the variant guard; the unconditional bucket is still judged', () => {
      // a custom or focus state: rendered web/transition-all
      expect(tsx('pointer:transition-all pointer:duration-300')).toEqual([]);
      expect(tsx('focus:transition-all focus:duration-300')).toEqual([]);
      expect(tsx('md:transition-all md:duration-300')).toEqual(['web/transition-all']);
      expect(tsx('"hover:transition-all hover:duration-300"')).toEqual(['web/transition-all']);
      expect(tsx('transition-all duration-300 focus:duration-0')).toEqual(['web/transition-all']);
    });

    it("row 9 (the confirm's 1): only the slots a transition reads decide it", () => {
      expect(tsx('bg-linear-to-r from-action-primary')).toEqual(['web/transition-all']);
      expect(tsx('drop-shadow-md drop-shadow-black')).toEqual(['web/transition-all']);
    });

    it("row 10 (the confirm's 2): an @apply class's variants and its block's chain go through one guard", () => {
      // rendered web/hover-scale
      for (const line of [5, 6, 7]) expect(on('src/styles/round6.module.css', line), String(line)).toEqual([]);
      expect(on('src/styles/round6.module.css', 8)).toEqual(['web/hover-scale']);
    });

    it("row 12 (the confirm's 4): a child or pseudo-element variant styles another box; a hover one in any spelling stops a hover scale", () => {
      // rendered web/transition-all and web/hover-scale
      for (const text of ['*:[transition-duration:300ms]', 'before:[transition-duration:300ms]', '[&>li]:[transition-duration:300ms]', '[&:hover]:scale-100', 'group-hover:scale-100']) {
        expect(tsx(text), text).toEqual([]);
      }
      // PR #16 round 7, row 10: a focus scale may win on hover too: rendered web/hover-scale
      expect(tsx('hover:scale-105 focus:scale-100')).toEqual([]);
    });

    it("row 14 (the confirm's 6): more condition variants; a theme's breakpoint isn't readable, so it gives none", () => {
      expect(tsx('pointer-fine:hover:scale-105')).toEqual(['web/hover-scale']);
      expect(tsx('not-md:hover:scale-105')).toEqual(['web/hover-scale']);
      expect(tsx('not-hover:scale-105')).toEqual([]);
      // Tailwind 4.3.3's compile() gives no theme, and emits no --breakpoint-*: rendered web/hover-scale
      expect(tsx('wide:hover:scale-105')).toEqual([]);
    });

    it('row 19: a mirrored scale-up is one', () => {
      expect(tsx('hover:-scale-105')).toEqual(['web/hover-scale']);
      expect(tsx('hover:-scale-95')).toEqual([]);
    });
  });

  // PR #16 round 7 (Codex rows 4 to 6 and 16; the confirm's 2, 3, 4, 7, 9, 10 and 12; the confirm's mutants R1, R2, R7, R8
  // and R12). Test inputs throughout; each skipped case names the rendered rule that reads it instead.
  describe('round 7: one class list, as written', () => {
    const chain = (n: number, end: string) => ['transition-all', '[--tw-duration:var(--tw-x0)]', ...Array.from({ length: n }, (_, i) => `[--tw-x${i}:${i === n - 1 ? end : `var(--tw-x${i + 1})`}]`)].join(' ');
    const slots33 = `[transition-property:${Array.from({ length: 33 }, (_, i) => `var(--tw-p${i})`).join(',')}] duration-300 ${Array.from({ length: 33 }, (_, i) => `[--tw-p${i}:width]`).join(' ')}`;
    const CLASSES = [
      'hover:[&:not(:hover)]:transition-all',
      'hover:[&:not(:hover)]:scale-105',
      'hover:transition-all',
      '[transition:all_var(--tw-duration,1s)] [--tw-duration:initial]',
      '[transition:all_var(--tw-duration)] [--tw-duration:initial]',
      'transition-all [--tw-duration:inherit]',
      'transition-all [--tw-duration:initial]',
      'hover:scale-105 pointer:scale-100',
      'hover:scale-105 md:scale-100',
      'transition-all duration-0 [&:before]:[transition-duration:300ms]',
      'transition-all duration-0 [&:after]:[transition-duration:300ms]',
      '[&:first-line]:hover:scale-105',
      '[@starting-style]:hover:scale-105',
      chain(10, '1s'),
      slots33,
      'transition-all [--tw-duration:var(--tw-x)] [--tw-x:1s] [--tw-x:0s]',
      '[&:not(:hover)]:hover:scale-105',
      'transition-all duration-0! [transition-duration:300ms]',
      'transition-all duration-300 [transition-duration:0s]!',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 7)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <p className="${c}" />`), '  </div>', ');', ''];
    const SVELTE = [
      '<i class={cn("transition-all duration-300")}></i>',
      '<i class={"transition-all duration-300"}></i>',
      '<i class={["transition-all","duration-300"]}></i>',
      '<i class="transition-all {b}"></i>',
      '',
    ];
    const MARKUP = ['<p class class="transition-all"></p>', '<p class="transition-all"></p>', ''];
    let found: unknown[][];
    let units: CheckUnitResult[];
    beforeAll(async () => {
      const root = copyOf((r) => {
        // the default theme's duration (the kit's theme resets it: transition-all's fallback is then 0s)
        appendEntry(r, '@custom-variant pointer (&:hover);\n@theme {\n  --default-transition-duration: 150ms;\n}\n');
        write(r, 'src/components/Round7.tsx', LINES.join('\n'));
        write(r, 'src/components/Round7.svelte', SVELTE.join('\n'));
        write(r, 'src/components/round7.html', MARKUP.join('\n'));
        write(r, 'src/components/Round7.vue', `<template>\n  <div>\n    ${MARKUP.slice(0, 2).join('\n    ')}\n  </div>\n</template>\n`);
        write(r, 'src/components/Round7.astro', MARKUP.join('\n'));
        write(r, 'src/components/round7-broken.html', `<p style="font-family: 'a;transition: all 1s'; x: 'oops">x</p>\n`);
      });
      units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('ound7')).map((f) => [f.file, f.line, f.rule, f.snippet]);
    }, 120_000);
    const on = (file: string, line: number) => found.filter(([f, l]) => f === file && l === line).map(([, , rule]) => rule);
    const tsx = (classes: string) => on('src/components/Round7.tsx', LINES.indexOf(`    <p className="${classes}" />`) + 1);

    it('row 5: one guard result decides every motion rule: a negated or contradictory stack is skipped', () => {
      // rendered web/transition-all and web/hover-scale: `:hover:not(:hover)` never matches
      expect(tsx('hover:[&:not(:hover)]:transition-all')).toEqual([]);
      expect(tsx('hover:[&:not(:hover)]:scale-105')).toEqual([]);
      expect(tsx('[&:not(:hover)]:hover:scale-105')).toEqual([]); // the confirm's R8
      expect(tsx('hover:transition-all')).toEqual(['web/transition-all']);
    });

    it("row 6: a slot set to a CSS-wide keyword: initial takes the var()'s fallback, any other is unknown", () => {
      expect(tsx('[transition:all_var(--tw-duration,1s)] [--tw-duration:initial]')).toEqual(['web/transition-all']);
      // rendered web/transition-all: no fallback, or a value set elsewhere
      expect(tsx('[transition:all_var(--tw-duration)] [--tw-duration:initial]')).toEqual([]);
      expect(tsx('transition-all [--tw-duration:inherit]')).toEqual([]);
      // the fallback is var(--default-transition-duration): non-zero, by the convention
      expect(tsx('transition-all [--tw-duration:initial]')).toEqual(['web/transition-all']);
    });

    it('row 10: another scale class leaves a hover scale only under built-in conditions alone', () => {
      // rendered web/hover-scale: @custom-variant pointer (&:hover) is emitted later, with equal specificity
      expect(tsx('hover:scale-105 pointer:scale-100')).toEqual([]);
      expect(tsx('hover:scale-105 md:scale-100')).toEqual(['web/hover-scale']);
    });

    it('rows 11 and 12: a legacy pseudo-element variant, and any arbitrary at-rule but @media, @supports and @container, are judged by no rule', () => {
      // rendered web/transition-all and web/hover-scale
      expect(tsx('transition-all duration-0 [&:before]:[transition-duration:300ms]')).toEqual([]);
      expect(tsx('transition-all duration-0 [&:after]:[transition-duration:300ms]')).toEqual([]);
      expect(tsx('[&:first-line]:hover:scale-105')).toEqual([]);
      expect(tsx('[@starting-style]:hover:scale-105')).toEqual([]);
    });

    it("the confirm's R1, R2, R7 and R12: slot hops, a slot set twice, and an important class's priority", () => {
      expect(tsx(chain(10, '1s'))).toEqual(['web/transition-all']);
      // rendered web/animated-layout-property: 33 substitutions, past MAX_HOPS
      expect(tsx(slots33)).toEqual([]);
      // rendered web/transition-all: the slot the duration reads through is set twice
      expect(tsx('transition-all [--tw-duration:var(--tw-x)] [--tw-x:1s] [--tw-x:0s]')).toEqual([]);
      expect(tsx('transition-all duration-0! [transition-duration:300ms]')).toEqual([]);
      expect(tsx('transition-all duration-300 [transition-duration:0s]!')).toEqual([]);
    });

    it('row 9: a whole-attribute Svelte expression of literals is a static list; a hole mixed into a quoted value is not', () => {
      for (const line of [1, 2, 3]) expect(on('src/components/Round7.svelte', line), String(line)).toEqual(['web/transition-all']);
      expect(on('src/components/Round7.svelte', 4)).toEqual([]);
    });

    it('row 4: a class attribute written without a value is the first of a repeated pair', () => {
      // rendered web/transition-all: the browser keeps the first, empty, class
      expect(on('src/components/round7.html', 1)).toEqual([]);
      expect(on('src/components/round7.html', 2)).toEqual(['web/transition-all']);
      expect(on('src/components/Round7.vue', 3)).toEqual([]);
      expect(on('src/components/Round7.vue', 4)).toEqual(['web/transition-all']);
      expect(on('src/components/Round7.astro', 1)).toEqual([]);
      expect(on('src/components/Round7.astro', 2)).toEqual(['web/transition-all']);
    });

    it("row 16: a style attribute PostCSS can't read keeps stylelint's parse error, and gives no motion finding", () => {
      const unit = (id: string) => units.find((u) => u.unit === id);
      expect(unit('web:source:stylelint:src/components/round7-broken.html')?.outcome).toBe('error');
      expect(unit('web:source:stylelint:src/components/round7-broken.html')?.detail).toMatch(/Unclosed string/);
      expect(unit('web:source:templates:src/components/round7-broken.html')).toMatchObject({ outcome: 'pass', findings: [] });
    });

    // PR #16 round 7, row 15: a forced failure of the motion rules (the test seam) is said in every pass's unit
    describe('when the motion rules throw', () => {
      let failed: CheckUnitResult[];
      beforeAll(async () => {
        const root = copyOf((r) => {
          write(r, 'src/components/Fail.tsx', "// test input\nexport const F = () => <p className=\"transition-all\" style={{ transition: 'width 1s', padding: '13px' }} />;\n");
          write(r, 'src/styles/fail.css', '/* test input */\n.a { transition: width 1s; color: #777; }\n');
        });
        process.env.IZZY_DS_TEST_MOTION_FAILURE = 'test input: a forced failure'; // the seam: motion-check.ts's MOTION_FAILURE_ENV
        try {
          failed = await runSource(await ctxOf(root));
        } finally {
          delete process.env.IZZY_DS_TEST_MOTION_FAILURE;
        }
      }, 120_000);
      const unit = (id: string) => failed.find((u) => u.unit === id)!;

      it('gives the detail in the stylelint, template and Tailwind units, and keeps the other rules\' findings', () => {
        expect(unit('web:source:stylelint:src/styles/fail.css')).toMatchObject({ outcome: 'fail', detail: "the motion rules couldn't judge src/styles/fail.css: test input: a forced failure" });
        // the other rules' findings stay
        expect(unit('web:source:stylelint:src/styles/fail.css').findings.map((f) => [f.rule, f.snippet])).toEqual([
          ['web/registry-only', 'transition: width 1s'],
          ['web/stylelint/property-layout-mappings', 'transition: width 1s'],
          ['web/registry-only', 'color: #777'],
          ['web/stylelint/scale-unlimited/declaration-strict-value', 'color: #777'],
          ['web/stylelint/color-no-hex', 'color: #777'],
        ]);
        expect(unit('web:source:templates:src/components/Fail.tsx')).toMatchObject({ outcome: 'fail', detail: "the motion rules couldn't judge src/components/Fail.tsx (its inline styles): test input: a forced failure" });
        expect(unit('web:source:templates:src/components/Fail.tsx').findings.map((f) => [f.rule, f.snippet])).toEqual([['web/registry-only', "transition: 'width 1s'"], ['web/registry-only', "padding: '13px'"]]);
        expect(unit('web:source:tailwind:src/components/Fail.tsx').findings.map((f) => f.rule)).toEqual(['web/tailwind-utility-value']);
        expect(unit('web:source:tailwind:src/components/Fail.tsx')).toMatchObject({ detail: "the motion rules couldn't judge src/components/Fail.tsx (its classes): test input: a forced failure" });
        expect(failed.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule))).toEqual([]);
      });
    });
  });

  // PR #16 round 8 (Codex rows 2, 3, 7, 8 and 9). Test inputs throughout; each skipped case names the rendered rule that
  // reads it instead.
  describe('round 8: one class list, as written', () => {
    it('row 2: nested @apply sites share their chain of selectors: 12,000 levels in a 256 MB child, in linear time', () => {
      const script = `
        const { registerHooks, createRequire } = await import('node:module');
        const { existsSync } = await import('node:fs');
        registerHooks({ resolve(s, c, next) {
          if (s.startsWith('.') && s.endsWith('.js') && c.parentURL?.includes('/src/')) {
            const u = new URL(s.slice(0, -3) + '.ts', c.parentURL);
            if (existsSync(u)) return { url: u.href, shortCircuit: true };
          }
          return next(s, c);
        } });
        const repo = ${JSON.stringify(packageRoot())};
        const { applySitesOf } = await import(repo + '/src/adapters/web/source/tailwind-compile.ts');
        const root = createRequire(repo + '/package.json')('postcss').parse('.a{@apply p-px;'.repeat(12000) + '}'.repeat(12000));
        const cpu = () => { const { user, system } = process.threadCpuUsage(); return (user + system) / 1000; };
        // one warm run, then the least of three, in this thread's CPU and wall ms (round 15, row 7: test/helpers/cpu.ts)
        const least = async (run) => {
          let value = await run();
          let best = { ms: Infinity, cpu: Infinity };
          for (let i = 0; i < 3; i++) {
            const [w, c] = [performance.now(), cpu()];
            value = await run();
            best = { ms: Math.min(best.ms, performance.now() - w), cpu: Math.min(best.cpu, cpu() - c) };
          }
          return { ...best, value };
        };
        const m = await least(() => applySitesOf('A.css', root));
        const sites = m.value;
        console.log(JSON.stringify({ ms: m.ms, cpu: m.cpu, sites: sites.length, first: sites[0].symbol, second: sites[1].symbol }));
      `;
      const child = spawnSync(process.execPath, ['--max-old-space-size=256', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL' });
      expect(child.signal, child.stderr.slice(0, 300)).toBeNull();
      expect(child.status, child.stderr.slice(0, 300)).toBe(0);
      const out = JSON.parse(child.stdout.trim().split('\n').pop()!) as { ms: number; cpu: number; sites: number; first: string; second: string };
      expect(out).toMatchObject({ sites: 12_000, first: '.a', second: '.a > .a' });
      // its cost in the child's own CPU time; the wall time only a hang guard (round 15, row 7: test/helpers/cpu.ts)
      logCost('tailwind compile: 12,000 nested @apply levels', { cpu: out.cpu, wall: out.ms });
      // CI's most in run 43504684526 (four jobs, 67a5bfa): 83.5 ms, this Mac's median 20; the bound is 2.5 times that,
      // rounded up (test/helpers/cpu.ts); the wall guard over five times CI's wall median
      expect(out.cpu).toBeLessThan(210);
      expect(out.ms).toBeLessThan(2000);
    }, 60_000);

    it('row 3: sibling @apply rules read their block once: 16,000 of them (192 KB) in linear time', async () => {
      const root = postcss.parse(`.a{${'@apply p-px;'.repeat(16_000)}}`);
      // in this thread's CPU time, the least of three (round 15, row 7: test/helpers/cpu.ts)
      const m = await leastOf(() => applySitesOf('A.css', root).length);
      logCost('tailwind compile: 16,000 sibling @apply rules', m);
      expect(m.value).toBe(16_000);
      // CI's most: 70.54 ms in run 49577649469 (the ubuntu job, ee45a27c, 2026-12-15), where the old bound of 70 failed;
      // run 43504684526's most was 28 ms (four jobs, 67a5bfa), this Mac's median 12. The bound is 2.5 times CI's most,
      // rounded up (test/helpers/cpu.ts). A quadratic reading of 16,000 rules would take seconds.
      expect(m.cpu).toBeLessThan(180);
    });

    const CLASSES = [
      '[&[data-x=a:after]]:hover:scale-105',
      "[&[data-x='a:after']]:hover:scale-105",
      '[&[data-x=a]]:hover:scale-105',
      "[&[data-x=':before']]:hover:scale-105",
      "hover:[&[data-x='(']_>_span]:scale-105",
      "[&[data-x='\\:hover']]:scale-105",
      'hover:[transition:all_1s] [&:hover]:[transition-duration:0s]',
      'transition-all duration-300 [&:hover]:duration-0',
      'hover:transition-all hover:duration-0',
      'hover:transition-all hover:duration-300',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 8)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => {
        write(r, 'src/components/Round8.tsx', LINES.join('\n'));
        write(r, 'src/styles/round8.module.css', [
          '/* test input */',
          '@reference "../app/globals.css";',
          '@keyframes grow { to { @apply w-full!; } }',
          '@keyframes wide { to { @apply w-full; } }',
          '',
        ].join('\n'));
      });
      const units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('ound8')).map((f) => [f.file, f.line, f.rule, f.snippet]);
    }, 120_000);
    const on = (file: string, line: number) => found.filter(([f, l]) => f === file && l === line).map(([, , rule]) => rule);
    const tsx = (classes: string) => on('src/components/Round8.tsx', LINES.indexOf(`    <button className="${classes}" />`) + 1);

    it("row 7: an arbitrary variant's strings and attribute values are never selector syntax", () => {
      expect(tsx("[&[data-x=':before']]:hover:scale-105")).toEqual(['web/hover-scale']);
      // rendered web/hover-scale: a child combinator styles another box
      expect(tsx("hover:[&[data-x='(']_>_span]:scale-105")).toEqual([]);
      expect(tsx("[&[data-x='\\:hover']]:scale-105")).toEqual([]);
    });

    it("follow-up: an arbitrary variant whose selector isn't valid CSS is never judged; a valid one is", () => {
      // the browser drops the rule: `a:after` is no identifier, so the unquoted attribute value is invalid
      expect(tsx('[&[data-x=a:after]]:hover:scale-105')).toEqual([]);
      expect(tsx("[&[data-x='a:after']]:hover:scale-105")).toEqual(['web/hover-scale']);
      expect(tsx('[&[data-x=a]]:hover:scale-105')).toEqual(['web/hover-scale']);
    });

    it('row 8: two hover stacks, or an arbitrary selector variant, leave only the unconditional bucket judged', () => {
      // rendered web/transition-all: `[&:hover]` is emitted later, with equal specificity
      expect(tsx('hover:[transition:all_1s] [&:hover]:[transition-duration:0s]')).toEqual([]);
      expect(tsx('transition-all duration-300 [&:hover]:duration-0')).toEqual(['web/transition-all']);
      expect(tsx('hover:transition-all hover:duration-0')).toEqual([]);
      expect(tsx('hover:transition-all hover:duration-300')).toEqual(['web/transition-all']);
    });

    it('row 9: an important class in @keyframes animates nothing', () => {
      expect(on('src/styles/round8.module.css', 3)).toEqual([]);
      expect(on('src/styles/round8.module.css', 4)).toEqual(['web/animated-layout-property']);
    });
  });

  // PR #16 round 9, row 3 (Codex): the one-bucket rule reads only the classes that touch the list's transitions
  describe('round 9: one class list, as written', () => {
    const CLASSES = [
      'hover:transition-all hover:duration-300 group-hover:scale-105',
      'hover:transition-all hover:duration-300 [&:hover]:duration-0',
      'hover:transition-all hover:duration-300 group-hover:[--tw-scale-x:2]',
      'hover:transition-all hover:[--tw-duration:var(--tw-x)] group-hover:[--tw-x:0s]',
      'hover:transition-all hover:duration-300 group-hover:[--tw-ease:linear]',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 9)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => write(r, 'src/components/Round9.tsx', LINES.join('\n')));
      const units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('ound9')).map((f) => [f.file, f.line, f.rule, f.snippet]);
    }, 120_000);
    const tsx = (classes: string) => found.filter(([f, l]) => f === 'src/components/Round9.tsx' && l === LINES.indexOf(`    <button className="${classes}" />`) + 1).map(([, , rule]) => rule);

    it('row 3: a scale slot under another hover stack touches no transition, so the hover bucket is judged', () => {
      expect(tsx('hover:transition-all hover:duration-300 group-hover:scale-105')).toEqual(['web/transition-all', 'web/hover-scale']);
      expect(tsx('hover:transition-all hover:duration-300 group-hover:[--tw-scale-x:2]')).toEqual(['web/transition-all', 'web/hover-scale']);
    });

    it('row 3: a class that sets a slot the transitions read, directly or through another slot, still leaves one bucket', () => {
      // rendered web/transition-all: `[&:hover]` is emitted later, with equal specificity
      expect(tsx('hover:transition-all hover:duration-300 [&:hover]:duration-0')).toEqual([]);
      // `--tw-x` is read through `--tw-duration`; `--tw-ease` directly: each under a second hover stack
      expect(tsx('hover:transition-all hover:[--tw-duration:var(--tw-x)] group-hover:[--tw-x:0s]')).toEqual([]);
      expect(tsx('hover:transition-all hover:duration-300 group-hover:[--tw-ease:linear]')).toEqual([]);
    });
  });

  // PR #16 round 9 follow-up: every custom property a class in the list sets is a slot, whatever its name, substituted by
  // the bucket and variant rules the `--tw-*` slots follow; a `var()` or a hole there still counts as non-zero
  describe('round 9 follow-up: every custom property the list sets is a slot', () => {
    const MY = '[transition:all_var(--my-dur)]';
    const KIT = [
      `${MY} [--my-dur:0s]`,
      `${MY} [--my-dur:200ms]`,
      `${MY} [--my-dur:var(--x)]`,
      `${MY} hover:[--my-dur:0s]`,
      'transition-all hover:duration-0',
      `hover:${MY} hover:[--my-dur:0s]`,
      `hover:${MY} [--my-dur:0s]`,
      `${MY} [--my-dur:0s] [--my-dur:1s]`,
      `hover:${MY} group-hover:[--my-dur:0s]`,
      `hover:${MY} hover:[--my-dur:var(--my-x)] group-hover:[--my-x:0s]`,
    ];
    // Tailwind's default theme: `transition-all` reads `var(--tw-duration, var(--default-transition-duration))` and
    // `var(--tw-ease, var(--default-transition-timing-function))`
    const DEFAULT = [
      'transition-all [--default-transition-duration:0s]',
      'transition-all [--default-transition-duration:200ms]',
      'transition-all [--default-transition-duration:var(--x)]',
      'transition-all hover:[--default-transition-duration:0s]',
      'transition-all hover:duration-0',
      'transition-all [--tw-duration:initial] [--default-transition-duration:0s]',
      'transition-all [--tw-duration:initial] [--default-transition-duration:200ms]',
      'transition-all [--tw-duration:initial] [--default-transition-duration:var(--x)]',
      'transition-all [--tw-duration:initial] hover:[--default-transition-duration:0s]',
      'transition-all [--default-transition-timing-function:linear]',
      'transition-all [--default-transition-timing-function:cubic-bezier(0.4,0,0.2,1)]',
      'transition-all [--default-transition-timing-function:var(--x)]',
      'transition-all hover:[--default-transition-timing-function:linear]',
      'transition-all [--tw-duration:initial] [--tw-ease:initial] [--default-transition-timing-function:linear] [--default-transition-duration:0s]',
      'transition-all [--tw-duration:initial] [--tw-ease:initial] [--default-transition-timing-function:linear] [--default-transition-duration:200ms]',
    ];
    const linesOf = (classes: string[]) => ['// test input: one case per line (PR #16 round 9 follow-up)', 'export const R = () => (', '  <div>', ...classes.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const kit = copyOf((r) => write(r, 'src/components/Slots.tsx', linesOf(KIT).join('\n')));
      const plain = copyOf((r) => {
        write(r, 'src/app/globals.css', '/* test input: Tailwind with its default theme */\n@import "tailwindcss";\n');
        write(r, 'src/components/Slots.tsx', linesOf(DEFAULT).join('\n'));
      });
      found = [];
      for (const [root, label] of [[kit, 'kit'], [plain, 'default']] as const) {
        const units = await runSource(await ctxOf(root));
        for (const f of units.flatMap((u) => u.findings)) if (MOTION.has(f.rule) && (f.file ?? '').includes('Slots')) found.push([label, f.line, f.rule]);
      }
    }, 240_000);
    const on = (theme: 'kit' | 'default', list: string[], classes: string) => {
      const line = linesOf(list).indexOf(`    <button className="${classes}" />`) + 1;
      expect(line, classes).toBeGreaterThan(0);
      return found.filter(([t, l]) => t === theme && l === line).map(([, , rule]) => rule);
    };
    const kit = (classes: string) => on('kit', KIT, classes);
    const plain = (classes: string) => on('default', DEFAULT, classes);

    it('an arbitrary custom property the list sets is substituted: 0s gives none, a duration or a var() one', () => {
      expect(kit(`${MY} [--my-dur:0s]`)).toEqual([]);
      expect(kit(`${MY} [--my-dur:200ms]`)).toEqual(['web/transition-all']);
      // a var() in the duration slot counts as non-zero
      expect(kit(`${MY} [--my-dur:var(--x)]`)).toEqual(['web/transition-all']);
    });

    it('it follows the bucket and variant rules a --tw-* slot follows', () => {
      // the unconditional bucket holds no hover class, so the slot is unset there: the unregistered --my-dur stays
      // unknown, non-zero; the registered --tw-duration `hover:duration-0` leaves unset takes its 0s fallback (the second
      // follow-up)
      expect(kit(`${MY} hover:[--my-dur:0s]`)).toEqual(['web/transition-all']);
      expect(kit('transition-all hover:duration-0')).toEqual([]);
      // the hover bucket holds the hover class and the unconditional one
      expect(kit(`hover:${MY} hover:[--my-dur:0s]`)).toEqual([]);
      expect(kit(`hover:${MY} [--my-dur:0s]`)).toEqual([]);
      // a slot two classes set is theirs to decide: rendered web/transition-all
      expect(kit(`${MY} [--my-dur:0s] [--my-dur:1s]`)).toEqual([]);
    });

    it("row 3's one-bucket rule reads such a slot too, directly or through another one", () => {
      // a second hover stack sets a slot the transition reads: only the unconditional bucket is judged, and it has no
      // transition (rendered web/transition-all)
      expect(kit(`hover:${MY} group-hover:[--my-dur:0s]`)).toEqual([]);
      expect(kit(`hover:${MY} hover:[--my-dur:var(--my-x)] group-hover:[--my-x:0s]`)).toEqual([]);
    });

    it("Tailwind's default theme: --default-transition-duration decides only through a fallback the list reaches", () => {
      // `--tw-duration` is registered and unset, so its var() takes the fallback the list sets (the second follow-up)
      expect(plain('transition-all [--default-transition-duration:0s]')).toEqual([]);
      for (const value of ['200ms', 'var(--x)']) expect(plain(`transition-all [--default-transition-duration:${value}]`), value).toEqual(['web/transition-all']);
      expect(plain('transition-all hover:[--default-transition-duration:0s]')).toEqual(['web/transition-all']);
      expect(plain('transition-all hover:duration-0')).toEqual(['web/transition-all']);
      // `--tw-duration: initial` takes the fallback, `var(--default-transition-duration)`, which the list sets
      expect(plain('transition-all [--tw-duration:initial] [--default-transition-duration:0s]')).toEqual([]);
      expect(plain('transition-all [--tw-duration:initial] [--default-transition-duration:200ms]')).toEqual(['web/transition-all']);
      expect(plain('transition-all [--tw-duration:initial] [--default-transition-duration:var(--x)]')).toEqual(['web/transition-all']);
      // the hover class isn't in the unconditional bucket, so the fallback stays a var(): non-zero
      expect(plain('transition-all [--tw-duration:initial] hover:[--default-transition-duration:0s]')).toEqual(['web/transition-all']);
    });

    it("Tailwind's default theme: --default-transition-timing-function decides nothing", () => {
      for (const value of ['linear', 'cubic-bezier(0.4,0,0.2,1)', 'var(--x)']) expect(plain(`transition-all [--default-transition-timing-function:${value}]`), value).toEqual(['web/transition-all']);
      expect(plain('transition-all hover:[--default-transition-timing-function:linear]')).toEqual(['web/transition-all']);
      // only the duration decides, with the easing filled in or not
      expect(plain('transition-all [--tw-duration:initial] [--tw-ease:initial] [--default-transition-timing-function:linear] [--default-transition-duration:0s]')).toEqual([]);
      expect(plain('transition-all [--tw-duration:initial] [--tw-ease:initial] [--default-transition-timing-function:linear] [--default-transition-duration:200ms]')).toEqual(['web/transition-all']);
    });
  });

  // PR #16 round 9, second follow-up: a slot the list doesn't set is read as CSS defines it, from the compiled CSS's own
  // @property rule: one that doesn't inherit holds its initial-value, or is guaranteed-invalid (its var() takes the
  // fallback; with none, the bucket is skipped); an unregistered or inheriting one stays unknown, non-zero by the
  // convention in the duration slot. This reverses round 5, row 10's "a Tailwind transition-* class still reports".
  describe('round 9, second follow-up: registered slots read as CSS defines them', () => {
    const KIT = [
      'transition-all',
      'transition-all duration-300',
      'transition-all [--tw-duration:var(--x)]',
      'transition-all hover:duration-0',
      'hover:scale-x-110',
      'hover:[scale:var(--tw-scale-x)_var(--tw-scale-y)]',
      'transition-all hover:[--tw-duration:300ms]',
    ];
    // test inputs: properties the repo registers itself, in its entry
    const REGISTERED = [
      // the universal syntax: a typed one decides nothing (round 10, row 4)
      '@property --r9-dur { syntax: "*"; inherits: false; initial-value: 200ms; }',
      '@property --r9-zero { syntax: "*"; inherits: false; initial-value: 0s; }',
      '@property --r9-open { syntax: "*"; inherits: false; }',
      '@property --r9-inh { syntax: "*"; inherits: true; initial-value: 0s; }',
      '@property --r9-s { syntax: "*"; inherits: false; initial-value: 1.5; }',
      // a browser ignores one with no inherits descriptor; one nested in a condition is honoured as the condition says
      '@property --r9-bad { syntax: "*"; initial-value: 0s; }',
      '@supports (display: grid) { @property --r9-nested { syntax: "*"; inherits: false; initial-value: 200ms; } }',
    ];
    const OWN = [
      '[transition:all_var(--r9-dur)]',
      '[transition:all_var(--r9-zero,1s)]',
      '[transition:all_var(--r9-open,0s)]',
      '[transition:all_var(--r9-open)]',
      '[transition:all_var(--r9-inh)]',
      '[transition:all_var(--r9-unregistered,0s)]',
      '[transition:all_var(--r9-dur)] [--r9-dur:0s]',
      '[transition:all_var(--r9-dur,0s)] [--r9-dur:initial]',
      '[transition:all_var(--r9-dur,0s)] [--r9-dur:unset]',
      'hover:[scale:var(--r9-s)]',
      '[--r9-s:1] hover:[scale:var(--r9-s)]',
      '[transition:all_var(--r9-bad,0s)]',
      '[transition:all_var(--r9-nested,0s)]',
    ];
    const DEFAULT = [
      'transition-all',
      'transition-all [--default-transition-duration:0s]',
      'transition-all [--default-transition-duration:200ms]',
      'transition-all hover:[--default-transition-duration:0s]',
      'transition-all hover:duration-0',
    ];
    const linesOf = (classes: string[]) => ['// test input: one case per line (PR #16 round 9, second follow-up)', 'export const R = () => (', '  <div>', ...classes.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const kit = copyOf((r) => write(r, 'src/components/Registered.tsx', linesOf(KIT).join('\n')));
      const own = copyOf((r) => {
        appendEntry(r, `/* test input */\n${REGISTERED.join('\n')}\n`);
        write(r, 'src/components/Registered.tsx', linesOf(OWN).join('\n'));
      });
      const plain = copyOf((r) => {
        write(r, 'src/app/globals.css', '/* test input: Tailwind with its default theme */\n@import "tailwindcss";\n');
        write(r, 'src/components/Registered.tsx', linesOf(DEFAULT).join('\n'));
      });
      found = [];
      for (const [root, label] of [[kit, 'kit'], [own, 'own'], [plain, 'default']] as const) {
        const units = await runSource(await ctxOf(root));
        for (const f of units.flatMap((u) => u.findings)) if (MOTION.has(f.rule) && (f.file ?? '').includes('Registered')) found.push([label, f.line, f.rule]);
      }
    }, 300_000);
    const on = (theme: 'kit' | 'own' | 'default', list: string[], classes: string) => {
      const line = linesOf(list).indexOf(`    <button className="${classes}" />`) + 1;
      expect(line, classes).toBeGreaterThan(0);
      return found.filter(([t, l]) => t === theme && l === line).map(([, , rule]) => rule);
    };

    it("the kit's theme: a bare transition-all animates nothing, since its unset --tw-duration takes the 0s fallback", () => {
      const kit = (c: string) => on('kit', KIT, c);
      expect(kit('transition-all')).toEqual([]);
      expect(kit('transition-all duration-300')).toEqual(['web/transition-all']);
      // a var() the list sets in the duration slot counts as non-zero
      expect(kit('transition-all [--tw-duration:var(--x)]')).toEqual(['web/transition-all']);
      // the unconditional bucket holds no hover class: --tw-duration unset, so 0s
      expect(kit('transition-all hover:duration-0')).toEqual([]);
      // a class that only sets the read slot under a variant is judged in that state: 300ms on hover
      expect(kit('transition-all hover:[--tw-duration:300ms]')).toEqual(['web/transition-all']);
    });

    it("Tailwind's default theme: the fallback var(--default-transition-duration) is unregistered, so non-zero unless the list sets it", () => {
      const plain = (c: string) => on('default', DEFAULT, c);
      expect(plain('transition-all')).toEqual(['web/transition-all']);
      expect(plain('transition-all [--default-transition-duration:0s]')).toEqual([]);
      expect(plain('transition-all [--default-transition-duration:200ms]')).toEqual(['web/transition-all']);
      expect(plain('transition-all hover:[--default-transition-duration:0s]')).toEqual(['web/transition-all']);
      expect(plain('transition-all hover:duration-0')).toEqual(['web/transition-all']);
    });

    it('a property the repo registers: its initial-value, or its fallback when it has none, unless it inherits', () => {
      const own = (c: string) => on('own', OWN, c);
      expect(own('[transition:all_var(--r9-dur)]')).toEqual(['web/transition-all']);
      expect(own('[transition:all_var(--r9-zero,1s)]')).toEqual([]);
      expect(own('[transition:all_var(--r9-open,0s)]')).toEqual([]);
      // guaranteed-invalid with no fallback: the bucket is skipped (rendered web/transition-all)
      expect(own('[transition:all_var(--r9-open)]')).toEqual([]);
      // an inheriting or unregistered one may come from an ancestor: unknown, so non-zero
      expect(own('[transition:all_var(--r9-inh)]')).toEqual(['web/transition-all']);
      expect(own('[transition:all_var(--r9-unregistered,0s)]')).toEqual(['web/transition-all']);
      // a slot the list sets is read as now; `initial`, and `unset` on one that doesn't inherit, give its initial-value
      expect(own('[transition:all_var(--r9-dur)] [--r9-dur:0s]')).toEqual([]);
      expect(own('[transition:all_var(--r9-dur,0s)] [--r9-dur:initial]')).toEqual(['web/transition-all']);
      expect(own('[transition:all_var(--r9-dur,0s)] [--r9-dur:unset]')).toEqual(['web/transition-all']);
      // a registration a browser drops leaves the property unregistered: unknown, so non-zero
      expect(own('[transition:all_var(--r9-bad,0s)]')).toEqual(['web/transition-all']);
      // round 10, row 4 (it gave one, read as unregistered): one nested in @supports is honoured where its condition
      // holds (Chromium 143, probed), which the source can't tell, so it decides nothing and the bucket is skipped
      expect(own('[transition:all_var(--r9-nested,0s)]')).toEqual([]);
    });

    it('scale slots: an unset one holds its initial-value, never unknown', () => {
      // --tw-scale-x is 110%, y and z their initial 1: a scale-up on x, with no other class touching scale (round 7,
      // row 10), and 1.1 in magnitude above 1
      expect(on('kit', KIT, 'hover:scale-x-110')).toEqual(['web/hover-scale']);
      // both unset: 1 and 1, no scale-up
      expect(on('kit', KIT, 'hover:[scale:var(--tw-scale-x)_var(--tw-scale-y)]')).toEqual([]);
      // a registered initial-value above 1 is a scale-up on hover
      expect(on('own', OWN, 'hover:[scale:var(--r9-s)]')).toEqual(['web/hover-scale']);
      // one another class of the list sets stays unknown: here it is 1 on hover, never its initial 1.5
      expect(on('own', OWN, '[--r9-s:1] hover:[scale:var(--r9-s)]')).toEqual([]);
    });
  });

  // PR #16 round 10 (Codex xhigh on d1e8452..89311a9, rows 4, 5 and 8). Test inputs throughout.
  describe('round 10: registrations the reader validates, and cycles through fallbacks', () => {
    const REGISTERED = [
      '@property --t-num { syntax: "<number>"; inherits: false; initial-value: 0s; }',
      '@property --t-len { syntax: "<length>"; inherits: false; initial-value: 1px; }',
      '@property --t-time { syntax: "<time>"; inherits: false; initial-value: 1s; }',
      '@property --t-star { syntax: "*"; inherits: false; }',
      '@media all { @property --t-media { syntax: "*"; inherits: false; initial-value: 200ms; } }',
    ];
    const CLASSES = [
      '[transition:all_var(--t-num,1s)]',
      '[transition:all_var(--t-len,0s)] [--t-len:1s]',
      '[transition:all_var(--t-time,0s)] [--t-time:red]',
      '[transition:all_var(--t-star,0s)] [--t-star:1s]',
      '[transition:all_var(--t-media,1s)]',
      '[transition:all_var(--b,0s)] [--a:1s] [--b:var(--a,var(--b))]',
      '[transition:all_var(--b)] [--b:var(--a,0s)] [--a:1s]',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 10)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => {
        appendEntry(r, `/* test input */\n${REGISTERED.join('\n')}\n`);
        write(r, 'src/components/Round10.tsx', LINES.join('\n'));
      });
      const units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('Round10')).map((f) => [f.line, f.rule]);
    }, 120_000);
    const tsx = (classes: string) => found.filter(([l]) => l === LINES.indexOf(`    <button className="${classes}" />`) + 1).map(([, rule]) => rule);

    it('row 4: a typed registration decides nothing, so a transition that reads it is skipped', () => {
      // Codex expected one, from the fallback 1s, reading the invalid rule as dropped; the ruling skips any typed one
      expect(tsx('[transition:all_var(--t-num,1s)]')).toEqual([]);
    });

    it('row 4: a registration nested in a condition decides nothing', () => {
      // read as registered it is 200ms, as unregistered non-zero: both one
      expect(tsx('[transition:all_var(--t-media,1s)]')).toEqual([]);
    });

    it("row 5: a typed slot's assigned value is never read through its syntax: skipped", () => {
      // `1s` isn't a <length> (it gave one); `red` isn't a <time> (a ruled skip)
      expect(tsx('[transition:all_var(--t-len,0s)] [--t-len:1s]')).toEqual([]);
      expect(tsx('[transition:all_var(--t-time,0s)] [--t-time:red]')).toEqual([]);
      // the universal syntax takes any value
      expect(tsx('[transition:all_var(--t-star,0s)] [--t-star:1s]')).toEqual(['web/transition-all']);
    });

    it('row 8: a slot depends on every var() its value names, fallbacks included, so a cycle through one is skipped', () => {
      // --b names itself in its fallback: a cycle, rendered web/transition-all
      expect(tsx('[transition:all_var(--b,0s)] [--a:1s] [--b:var(--a,var(--b))]')).toEqual([]);
      expect(tsx('[transition:all_var(--b)] [--b:var(--a,0s)] [--a:1s]')).toEqual(['web/transition-all']);
    });

    it('rows 4 and 5: registeredProperties honours valid universal rules, the last winning; any typed or nested one decides nothing', () => {
      const read = (css: string) => Object.fromEntries(registeredProperties(postcss.parse(css)));
      const star = (name: string, initial: string) => `@property ${name} { syntax: "*"; inherits: false; initial-value: ${initial}; }`;
      expect(read(`${star('--a', '0s')}\n${star('--a', '200ms')}`)).toEqual({ '--a': { inherits: false, initial: '200ms' } });
      expect(read(`${star('--a', '200ms')}\n${star('--a', '0s')}`)).toEqual({ '--a': { inherits: false, initial: '0s' } });
      // a typed rule, before or after a universal one
      expect(read(`@property --a { syntax: "<time>"; inherits: false; initial-value: 0s; }\n${star('--a', '200ms')}`)).toEqual({ '--a': { undecided: true } });
      expect(read(`${star('--a', '200ms')}\n@property --a { syntax: "<time>"; inherits: false; initial-value: 0s; }`)).toEqual({ '--a': { undecided: true } });
      // an invalid rule is ignored, as CSS ignores it, typed or not
      expect(read('@property --a { syntax: "<time>"; initial-value: 0s; }\n@property --b { inherits: false; }')).toEqual({});
      // a typed syntax needs an initial-value: without one the rule is invalid and ignored, so a universal one stands (the
      // confirm review's X4)
      expect(read(`@property --a { syntax: "<time>"; inherits: false; }\n${star('--a', '200ms')}`)).toEqual({ '--a': { inherits: false, initial: '200ms' } });
      expect(read(`@property --a { syntax: "<time>"; initial-value: 0s; }\n${star('--a', '0s')}`)).toEqual({ '--a': { inherits: false, initial: '0s' } });
      // nested in a conditional group or a layer: honoured as its condition and layer say; inside a style rule: dropped
      expect(read(`@supports (display: grid) { ${star('--a', '0s')} }\n@media all { ${star('--b', '0s')} }\n@layer l { ${star('--c', '0s')} }`)).toEqual({ '--a': { undecided: true }, '--b': { undecided: true }, '--c': { undecided: true } });
      expect(read(`.x { ${star('--a', '0s')} }`)).toEqual({});
    });
  });

  // PR #16 round 10, rows 6 and 7 (Codex): var() references and custom property names are read as CSS tokens, and
  // substitution keeps each value's own tokens. Test inputs throughout.
  describe('round 10: slots read as CSS tokens', () => {
    const REGISTERED = [
      '@property --é { syntax: "*"; inherits: false; initial-value: 0s; }',
      '@property --dur { syntax: "*"; inherits: false; initial-value: 0s; }',
      '@property --t-dur { syntax: "<time>"; inherits: false; initial-value: 0s; }',
      '@property --n { syntax: "*"; inherits: false; initial-value: 1; }',
      '@property --m { syntax: "*"; inherits: false; initial-value: 1s; }',
    ];
    const CLASSES = [
      '[transition:all_var(--é)]',
      '[transition:all_var(--d\\75r)]',
      '[transition:all_var(--t-d\\75r)]',
      '[transition:all_var(--dur)] [--d\\75r:1s]',
      '[transition:all_var(--n)s]',
      '[transition:all_var(--m)]',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 10)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => {
        appendEntry(r, `/* test input */\n${REGISTERED.join('\n')}\n`);
        write(r, 'src/components/Tokens10.tsx', LINES.join('\n'));
      });
      const units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('Tokens10')).map((f) => [f.line, f.rule]);
    }, 120_000);
    const tsx = (classes: string) => found.filter(([l]) => l === LINES.indexOf(`    <button className="${classes}" />`) + 1).map(([, rule]) => rule);

    it("row 6: a slot's name is a CSS identifier, non-ASCII included and escapes decoded, matched to its registration", () => {
      // both unset, registered with initial-value 0s: no transition (each gave one)
      expect(tsx('[transition:all_var(--é)]')).toEqual([]);
      expect(tsx('[transition:all_var(--d\\75r)]')).toEqual([]);
      // a <time> registration decides nothing (row 4): skipped
      expect(tsx('[transition:all_var(--t-d\\75r)]')).toEqual([]);
      // two spellings of one name are one property: the class's 1s fills var(--dur)
      expect(tsx('[transition:all_var(--dur)] [--d\\75r:1s]')).toEqual(['web/transition-all']);
    });

    it('row 7: substitution keeps token boundaries: `var(--n)s` with `--n: 1` is `1` then `s`, no time, so skipped', () => {
      expect(tsx('[transition:all_var(--n)s]')).toEqual([]);
      expect(tsx('[transition:all_var(--m)]')).toEqual(['web/transition-all']);
    });
  });

  // PR #16 round 11, rows 2, 3, 5 and 6 (Codex xhigh on c41c338): keywords and descriptors decoded and folded, var() read
  // by its whole grammar, whitespace beside a substitution harmless. What Chromium 143 does with each was probed. Test
  // inputs throughout.
  describe('round 11: slots and registrations read whole', () => {
    const REGISTERED = [
      '@property --r11-i { syntax: "*"; inherits: f\\61lse; initial-value: 0s; }',
      '@property --r11-u { syntax: "*"; inherits: FALSE; initial-value: 0s; }',
      '@property --r11-x { syntax: "*"; inherits: false x; initial-value: 0s; }',
      '@property --r11-s { syntax: "\\2a"; inherits: false; initial-value: 1s; }',
      '@property --r11-d { syntax: "*"; inh\\65rits: false; initial-value: 0s; }',
    ];
    const CLASSES = [
      // row 2
      '[--x:1s] [transition:all_var(--x/**/foo)]',
      '[--x:1s] [transition:all_var(--x_foo)]',
      '[transition:all_var(1)]',
      '[--a:1s] [transition:all_var(--a,var(1))]',
      '[--x:1s] [transition:all_var(_--x_)]',
      '[--x:1s] [transition:all_var(--x)]',
      // row 3
      '[transition:all_var(--r11-i)]',
      '[transition:all_var(--r11-u)]',
      '[transition:all_var(--r11-x)]',
      '[transition:all_var(--r11-s)]',
      '[transition:all_var(--r11-d)]',
      // row 5
      '[--x:initial] [transition:all_var(--x,_1s)]',
      '[--x:initial] [transition:all_var(--x,1s)]',
      // row 6
      '[--x:\\69nitial] [transition:all_var(--x,1s)]',
      '[--x:INITIAL] [transition:all_var(--x,1s)]',
      '[--x:initial_x] [transition:all_var(--x,1s)]',
    ];
    const LINES = ['// test input: one case per line (PR #16 round 11)', 'export const R = () => (', '  <div>', ...CLASSES.map((c) => `    <button className="${c}" />`), '  </div>', ');', ''];
    let found: unknown[][];
    beforeAll(async () => {
      const root = copyOf((r) => {
        appendEntry(r, `/* test input */\n${REGISTERED.join('\n')}\n`);
        write(r, 'src/components/Tokens11.tsx', LINES.join('\n'));
      });
      const units = await runSource(await ctxOf(root));
      found = units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && (f.file ?? '').includes('Tokens11')).map((f) => [f.line, f.rule]);
    }, 120_000);
    const tsx = (classes: string) => found.filter(([l]) => l === LINES.indexOf(`    <button className="${classes}" />`) + 1).map(([, rule]) => rule);
    const ALL = ['web/transition-all'];

    it('row 2: a var() with any token after its name, or none, is malformed: its declaration decides nothing', () => {
      expect(tsx('[--x:1s] [transition:all_var(--x/**/foo)]')).toEqual([]); // it gave one: read as var(--x)
      // Tailwind keeps `_` in a var() name: `var(--x_foo)` is well formed, naming an unregistered slot, so non-zero
      expect(tsx('[--x:1s] [transition:all_var(--x_foo)]')).toEqual(ALL);
      expect(tsx('[transition:all_var(1)]')).toEqual([]);
      // a malformed one in a fallback: invalid even where the slot fills the reference and the fallback is never used
      expect(tsx('[--a:1s] [transition:all_var(--a,var(1))]')).toEqual([]);
      // and keeps `_` around one: `var(_--x_)` names no custom property, so it is malformed too (`var( --x )`, which a
      // class can't write, is read in css-tokens.test.ts and motion-check.test.ts)
      expect(tsx('[--x:1s] [transition:all_var(_--x_)]')).toEqual([]);
      expect(tsx('[--x:1s] [transition:all_var(--x)]')).toEqual(ALL);
    });

    it('row 3: @property descriptors are read on tokens, decoded and folded; one with anything else is invalid', () => {
      expect(tsx('[transition:all_var(--r11-i)]')).toEqual([]); // inherits: f\61lse is false, so 0s (it gave one)
      expect(tsx('[transition:all_var(--r11-u)]')).toEqual([]);
      expect(tsx('[transition:all_var(--r11-x)]')).toEqual(ALL); // `false x`: the rule is invalid, the slot unregistered
      expect(tsx('[transition:all_var(--r11-s)]')).toEqual(ALL); // syntax "\2a" is "*": honoured, 1s (it was skipped)
      expect(tsx('[transition:all_var(--r11-d)]')).toEqual([]); // an escaped descriptor name
    });

    it('row 5: whitespace beside a substitution joins harmlessly', () => {
      expect(tsx('[--x:initial] [transition:all_var(--x,_1s)]')).toEqual(ALL); // it gave none
      expect(tsx('[--x:initial] [transition:all_var(--x,1s)]')).toEqual(ALL);
    });

    it('row 6: a CSS-wide keyword is one identifier, decoded and folded', () => {
      expect(tsx('[--x:\\69nitial] [transition:all_var(--x,1s)]')).toEqual(ALL); // it gave none
      expect(tsx('[--x:INITIAL] [transition:all_var(--x,1s)]')).toEqual(ALL);
      expect(tsx('[--x:initial_x] [transition:all_var(--x,1s)]')).toEqual([]); // `initial x` is no keyword: no time
    });

    it("row 3: registeredProperties reads the prelude and each descriptor whole; a later valid descriptor stands", () => {
      const read = (css: string) => Object.fromEntries(registeredProperties(postcss.parse(css)));
      const honoured = (initial: string, inherits = false) => ({ inherits, initial });
      expect(read('@property --a { syntax: "*"; inherits: f\\61lse; initial-value: 0s; }')).toEqual({ '--a': honoured('0s') });
      expect(read('@property --a { syntax: "\\2a"; inherits: false; initial-value: 0s; }')).toEqual({ '--a': honoured('0s') });
      expect(read('@property --a { syntax: " * "; inherits: TRUE; initial-value: 0s; }')).toEqual({ '--a': honoured('0s', true) });
      expect(read('@property --d\\75r { syntax: "*"; inherits: false; initial-value: 0s; }')).toEqual({ '--dur': honoured('0s') });
      expect(read('@prop\\65rty --a { s\\79ntax: "*"; inherits: false; initial-value: 0s; }')).toEqual({ '--a': honoured('0s') });
      // invalid, so ignored: Chromium 143 drops each (probed)
      for (const rule of [
        '@property --a { syntax: "*"; inherits: false x; initial-value: 0s; }',
        '@property --a { syntax: *; inherits: false; initial-value: 0s; }',
        '@property --a { syntax: "*" "*"; inherits: false; initial-value: 0s; }',
        '@property --a { syntax: "*"; inherits: "false"; initial-value: 0s; }',
        '@property --a junk { syntax: "*"; inherits: false; initial-value: 0s; }',
      ]) expect(read(rule), rule).toEqual({});
      // an invalid descriptor is dropped, so an earlier valid one stands
      expect(read('@property --a { syntax: "*"; inherits: false; inherits: junk; initial-value: 0s; }')).toEqual({ '--a': honoured('0s') });
      // out of scope (the user's ruling, round 12): an important descriptor is malformed CSS, which stylelint's
      // at-rule-descriptor-value-no-unknown reports; pinned at today's reading, where postcss drops the flag and the last
      // initial-value stands (F4)
      expect(read('@property --a { syntax: "*"; inherits: false; initial-value: 1s; initial-value: 0s !important; }')).toEqual({ '--a': honoured('0s') });
      // a var() in an initial-value, its name escaped or folded: undecided
      expect(read('@property --a { syntax: "*"; inherits: false; initial-value: V\\61R(--b); }')).toEqual({ '--a': { undecided: true } });
      // the confirm review of 2f8c163's Z14: one in an at-rule inside a style rule is dropped, as Chromium 143 drops it
      // (probed by the review), so the name stays unregistered, never undecided
      expect(read('.a { @media (min-width: 1px) { @property --x { syntax: "*"; inherits: false; initial-value: 0s; } } }')).toEqual({});
      expect(read('.a { @supports (display: grid) { @media (min-width: 1px) { @property --x { syntax: "*"; inherits: false; initial-value: 0s; } } } }')).toEqual({});
      expect(read('@media (min-width: 1px) { @property --x { syntax: "*"; inherits: false; initial-value: 0s; } }')).toEqual({ '--x': { undecided: true } });
      // the confirm review's Y7: a var() initial-value is undecided, the safe side (an initial value is never substituted)
      expect(read('@property --a { syntax: "*"; inherits: false; initial-value: var(--b); }')).toEqual({ '--a': { undecided: true } });
    });
  });

  // PR #16 round 10, row 13 (the confirm review's 4): Tailwind's own slot registrations are read whatever classes the
  // build holds. Test inputs throughout.
  describe("round 10: Tailwind's own registrations, whatever the build holds", () => {
    // the fixture's own motion classes taken out, so the build holds no duration-* class of its own
    const bare = (r: string) => {
      write(r, 'src/components/Card.tsx', '// test input\nexport const Card = () => <p className="p-px" />;\n');
      write(r, 'src/components/Helpers.tsx', '// test input\nexport const Helpers = () => <p className="p-px" />;\n');
      write(r, 'src/components/P.tsx', '// test input\nexport const P = () => <p className="transition-all" />;\n');
    };
    const motionOfP = async (edit: (r: string) => void) => {
      const units = await runSource(await ctxOf(copyOf(edit)));
      return units.flatMap((u) => u.findings).filter((f) => MOTION.has(f.rule) && f.file === 'src/components/P.tsx').map((f) => f.rule);
    };

    it('row 13: a bare transition-all gives none, with or without a duration class elsewhere in the project', async () => {
      // --tw-duration is registered with inherits: false, unset, so its fallback, 0s (it gave one: unregistered, unknown)
      expect(await motionOfP(bare)).toEqual([]);
      expect(await motionOfP((r) => {
        bare(r);
        write(r, 'src/components/D.tsx', '// test input\nexport const D = () => <p className="duration-300" />;\n');
      })).toEqual([]);
    }, 180_000);

    // Out of scope (round 12, row 9): a repo's own `@property` for a `--tw-*` name, as redefining a built-in variant is.
    // Tailwind 4.3.3 keeps the first `@property` of a name in output order (probed by the confirm review of c41c338), so
    // where the repo writes it decides which one the reader sees. Pinned at both placements, so a change is a conscious one.
    it("out of scope: a repo's own --tw-duration registration, before and after Tailwind's import: the first in output order stands", async () => {
      const own = '@property --tw-duration { syntax: "*"; inherits: true; }\n';
      // after the import: Tailwind's own registration comes first in the output, so the slot reads inherits: false
      expect(await motionOfP((r) => {
        bare(r);
        appendEntry(r, own);
      })).toEqual([]);
      // before it: the repo's comes first, so the slot inherits, stays unknown, and the convention counts it non-zero
      expect(await motionOfP((r) => {
        bare(r);
        write(r, 'src/app/globals.css', `/* test input */\n${own}${read(r, 'src/app/globals.css')}`);
      })).toEqual(['web/transition-all']);
    }, 120_000);
  });
});

describe("when the Tailwind check can't run", () => {
  const unitsOf = async (root: string) => (await tailwind(root)).map((u) => [u.unit, u.outcome, u.detail]);

  it('reports a compile error on the entry, and no file units', async () => {
    const root = copyOf((r) => write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n/* test input */\n.x { @apply not-a-utility; }\n`));
    const out = await unitsOf(root);
    expect(out).toHaveLength(1);
    expect(out[0]![0]).toBe('web:source:tailwind');
    expect(out[0]![1]).toBe('error');
    expect(out[0]![2]).toMatch(/^Tailwind can't compile src\/app\/globals\.css: .*not-a-utility/);
  });

  it.each([
    ['@plugin "./plugin.js";', "Tailwind @plugin ./plugin.js runs JavaScript from the repo; izzy-ds doesn't run it"],
    ['@config "./tailwind.config.js";', "Tailwind @config ./tailwind.config.js runs JavaScript from the repo; izzy-ds doesn't run it"],
  ])('refuses repo JavaScript: %s', async (directive, message) => {
    const root = copyOf((r) => {
      // test inputs: a plugin and a config that would mark that they ran
      write(r, 'src/app/plugin.js', 'globalThis.__izzyPluginRan = true;\nexport default {};\n');
      write(r, 'src/app/tailwind.config.js', 'globalThis.__izzyPluginRan = true;\nexport default {};\n');
      write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css')}\n${directive}\n`);
    });
    const out = await unitsOf(root);
    expect(out).toEqual([['web:source:tailwind', 'error', `Tailwind can't compile src/app/globals.css: ${message}`]]);
    expect((globalThis as { __izzyPluginRan?: boolean }).__izzyPluginRan).toBeUndefined();
  });

  it('refuses a stylesheet import outside the repo', async () => {
    const root = copyOf((r) => {
      write(path.dirname(r), 'outside.css', '/* test input */\n.x { color: red; }\n');
      write(r, 'src/app/globals.css', `@import "../../../outside.css";\n${read(r, 'src/app/globals.css')}`);
    });
    const [[, outcome, detail]] = (await unitsOf(root)) as [string, string, string][];
    expect(outcome).toBe('error');
    expect(detail).toContain('import outside the repo refused');
  });

  it('stops an @import cycle that branches', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/a.css', '/* test input */\n@import "./b.css";\n@import "./b.css";\n');
      write(r, 'src/app/b.css', '/* test input */\n@import "./a.css";\n@import "./a.css";\n');
      write(r, 'src/app/globals.css', `@import "./a.css";\n${read(r, 'src/app/globals.css')}`);
    });
    const [[, outcome, detail]] = (await unitsOf(root)) as [string, string, string][];
    expect(outcome).toBe('error');
    expect(detail).toContain('more than 1000 stylesheet loads; an @import cycle?');
  });

  it('is not-run with several entries, and runs with tailwindEntry set', async () => {
    const two = (r: string) => write(r, 'src/app/other.css', '/* test input */\n@import "tailwindcss";\n');
    expect(await unitsOf(copyOf(two))).toEqual([[
      'web:source:tailwind', 'not-run',
      'several stylesheets import tailwindcss (src/app/globals.css, src/app/other.css); name the one your app loads in platforms.web.options.tailwindEntry',
    ]]);
    const chosen = copyOf((r) => {
      two(r);
      editJson(r, '.izzy-ds/config.json', (json) => {
        webOptions(json).tailwindEntry = 'src/app/globals.css';
      });
    });
    expect((await tailwind(chosen)).map((u) => u.unit)).toContain('web:source:tailwind:src/components/Card.tsx');
  });

  it('is not-run without an entry while package.json lists tailwindcss, and absent when it does not', async () => {
    const noEntry = (r: string) => rmSync(path.join(r, 'src/app/globals.css'));
    expect(await unitsOf(copyOf(noEntry))).toEqual([[
      'web:source:tailwind', 'not-run',
      'tailwindcss is in package.json but no source stylesheet imports it, so no Tailwind class was judged; add that stylesheet to platforms.web.source or name it in platforms.web.options.tailwindEntry',
    ]]);
    const unlisted = copyOf((r) => {
      noEntry(r);
      editJson(r, 'package.json', (json) => {
        delete json.devDependencies;
      });
    });
    expect(await unitsOf(unlisted)).toEqual([]);
  });

  it("is not-run when the entry doesn't load Tailwind's utilities", async () => {
    const root = copyOf((r) => write(r, 'src/app/globals.css', '/* test input */\n@import "tailwindcss/theme.css";\n'));
    const [[, outcome, detail]] = (await unitsOf(root)) as [string, string, string][];
    expect(outcome).toBe('not-run');
    expect(detail).toContain("src/app/globals.css doesn't load Tailwind's utilities");
  });

  it("reports tailwindcss missing when the entry imports it and it isn't installed", async () => {
    const root = copyOf(() => {}, false);
    expect(await unitsOf(root)).toEqual([['web:source:tailwind', 'error', "src/app/globals.css imports tailwindcss, which isn't installed in ."]]);
  });

  // test inputs: tailwindcss packages that aren't real, whose JS would mark that it ran
  const fakeTailwind = (version: string) => (r: string) => {
    write(r, 'node_modules/tailwindcss/package.json', JSON.stringify({ name: 'tailwindcss', version, exports: { '.': { style: './index.css', import: './dist/lib.mjs' } } }));
    write(r, 'node_modules/tailwindcss/index.css', '/* test input */\n');
    write(r, 'node_modules/tailwindcss/dist/lib.mjs', 'globalThis.__izzyTailwindRan = true;\nexport const notCompile = 1;\n');
  };

  it('refuses a tailwindcss outside the supported range without loading it', async () => {
    const root = copyOf(fakeTailwind('5.0.0'), false);
    expect(await unitsOf(root)).toEqual([['web:source:tailwind', 'error', "tailwindcss 5.0.0 is outside izzy-ds's supported range >=4.3.3 <5.0.0"]]);
    expect(await unitsOf(copyOf(fakeTailwind('4.3.2'), false))).toEqual([['web:source:tailwind', 'error', "tailwindcss 4.3.2 is outside izzy-ds's supported range >=4.3.3 <5.0.0"]]);
    expect((globalThis as { __izzyTailwindRan?: boolean }).__izzyTailwindRan).toBeUndefined();
  });

  it('gives an honest error when a 4.x in range has no compile API izzy-ds can use', async () => {
    const root = copyOf(fakeTailwind('4.99.0'), false);
    expect(await unitsOf(root)).toEqual([['web:source:tailwind', 'error', 'tailwindcss 4.99.0 has no compile() izzy-ds can use']]);
  });
});
