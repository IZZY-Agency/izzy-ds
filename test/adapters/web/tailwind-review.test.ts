// PR #14 Codex review, rows 2–9 (pr14-codex-fixes.md): the Tailwind check's fixes. Each case works on a copy of
// test/fixtures/web-tailwind (a test input, see its README.md), changed by test-input files; the copies link the kit's
// node_modules unless a case builds its own. The Tailwind compile runs in the compile child (row 2), so these tests
// need the built kit (`npm run build`).
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdapterContext } from '../../../src/core/adapter.js';
import { loadConfig } from '../../../src/core/config.js';
import { homeLayout } from '../../../src/core/layout.js';
import { packageRoot } from '../../../src/core/package-root.js';
import { loadRegistry } from '../../../src/core/registry.js';
import type { CheckScope } from '../../../src/core/seams.js';
import type { CheckUnitResult, Finding } from '../../../src/core/types.js';
import { checkFreshness } from '../../../src/build/freshness.js';
import { homeArtifactCheck } from '../../../src/lifecycle/home/artifact.js';
import { runBuild } from '../../../src/build/run-build.js';
import { webOptionsSchema, type WebOptions } from '../../../src/adapters/web/options.js';
import { runSource } from '../../../src/adapters/web/source/run-source.js';
import { generatedOf } from '../../../src/adapters/web/source/files.js';
import { tailwindUnits } from '../../../src/adapters/web/source/tailwind-judge.js';
import { guardedSource } from '../../../src/adapters/web/tool-guard.js';
import { tempDir } from '../../helpers/temp.js';
import { git, isolateGit } from '../../support/git.js';
import { limit } from '../../helpers/limits.js';
import { resolvedAdditions } from '../../../src/adapters/web/source/files.js';
import { formsAreOne } from '../../support/unicode.js';

const fixture = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-tailwind'));

async function ctxOf(root: string, scope: CheckScope = { all: true }): Promise<AdapterContext<WebOptions>> {
  const config = await loadConfig(root);
  const registry = await loadRegistry(path.join(root, homeLayout(config).registryRoot)); // a consumer's is the mounted home's
  return { root, config, options: webOptionsSchema.parse(config.platforms.web?.options ?? {}), registry, specs: [], tier: 'pr', scope };
}
const tailwind = async (root: string) => tailwindUnits(await ctxOf(root));
const source = async (root: string) => runSource(await ctxOf(root));

beforeAll(() => isolateGit());
afterAll(() => vi.unstubAllEnvs());

/**
 * A copy of the fixture in a git repository of its own (a build asks git about it), changed by `edit`. `modules`: link
 * the kit's node_modules whole ('kit'); a node_modules of its own holding a link to the kit's `tailwindcss` ('own'), or
 * to each of the kit's packages ('links', so stylelint runs too); or an empty one ('none'), for a test-input package.
 * Never write into a linked package: the write would go through the link into the kit's own install.
 */
function copyOf(edit: (root: string) => void, modules: 'kit' | 'own' | 'links' | 'none' = 'kit'): string {
  const root = path.join(realpathSync(tempDir('izzy-tailwind-review-')), 'project');
  cpSync(fixture, root, { recursive: true });
  git(root, 'init', '-q');
  if (modules === 'kit') symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  else {
    mkdirSync(path.join(root, 'node_modules'));
    if (modules === 'own') symlinkSync(path.join(packageRoot(), 'node_modules', 'tailwindcss'), path.join(root, 'node_modules', 'tailwindcss'), 'dir');
    if (modules === 'links') {
      for (const name of readdirSync(path.join(packageRoot(), 'node_modules'))) symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(root, 'node_modules', name));
    }
  }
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
const findingsOf = (units: CheckUnitResult[]) => units.flatMap((u) => u.findings);
const unitOf = (units: CheckUnitResult[], id: string) => units.find((u) => u.unit === id);
const errorOf = (units: CheckUnitResult[]) => unitOf(units, 'web:source:tailwind');
const appendEntry = (root: string, text: string) => write(root, 'src/app/globals.css', `${read(root, 'src/app/globals.css')}${text}`);
// The entry's line holding `needle`.
const lineOf = (root: string, file: string, needle: string) => read(root, file).split('\n').findIndex((l) => l.includes(needle)) + 1;

describe('row 2: a small @source input never exhausts the run', () => {
  it('refuses a brace expansion with a bound that is not a safe integer, naming the file and line, before compiling', async () => {
    const root = copyOf((r) => appendEntry(r, '/* test input */\n@source not inline("p-{9007199254740992..9007199254740994}");\n'));
    const start = Date.now();
    const units = await tailwind(root);
    expect(Date.now() - start).toBeLessThan(20_000);
    const line = lineOf(root, 'src/app/globals.css', '9007199254740992');
    expect(errorOf(units)).toMatchObject({ outcome: 'error' });
    expect(errorOf(units)!.detail).toContain(`src/app/globals.css:${line}: @source not inline(…) has a range bound that isn't a safe integer (9007199254740992)`);
  }, limit(30_000));

  it('refuses more than 10,000 classes from one directive, and a step of 0', async () => {
    const big = copyOf((r) => appendEntry(r, '/* test input */\n@source inline("p-{1..20000}");\n'));
    expect(errorOf(await tailwind(big))!.detail).toMatch(/src\/app\/globals\.css:\d+: @source inline\(…\) expands to 20000 classes, more than 10000/);
    const zero = copyOf((r) => appendEntry(r, '/* test input */\n@source inline("p-{1..4..0}");\n'));
    expect(errorOf(await tailwind(zero))!.detail).toMatch(/@source inline\(…\) has a range step of 0/);
  }, 60_000);

  it('refuses more than 50,000 classes across the entry', async () => {
    const lines = Array.from({ length: 6 }, (_, i) => `@source not inline("m${i}-{1..9000}");`).join('\n');
    const root = copyOf((r) => appendEntry(r, `/* test input */\n${lines}\n`));
    expect(errorOf(await tailwind(root))!.detail).toMatch(/@source not inline\(…\): the @source inline directives expand to 54001 classes in all, more than 50000/);
  }, limit(30_000));

  it('still compiles a legitimate p-{1..4}', async () => {
    const root = copyOf((r) => appendEntry(r, '/* test input */\n@source inline("p-{1..4}");\n'));
    const units = await tailwind(root);
    expect(errorOf(units)).toBeUndefined();
    expect(unitOf(units, 'web:source:tailwind:src/components/Card.tsx')?.outcome).toBe('fail');
  }, limit(30_000));

  it('kills a compile that never answers at the deadline, with an honest error', async () => {
    // test input: a tailwindcss in range whose compile busy-loops for 20 s
    const root = copyOf((r) => {
      write(r, 'node_modules/tailwindcss/package.json', JSON.stringify({ name: 'tailwindcss', version: '4.99.0', exports: { '.': { style: './index.css', import: './dist/lib.mjs' } } }));
      write(r, 'node_modules/tailwindcss/index.css', '/* test input */\n');
      write(r, 'node_modules/tailwindcss/dist/lib.mjs', 'export async function compile() { const end = Date.now() + 20000; while (Date.now() < end) {} return {}; }\n');
      editJson(r, '.izzy-ds/config.json', (json) => {
        webOptions(json).preprocessor = { timeoutSeconds: 1 };
      });
    }, 'none');
    const start = Date.now();
    const units = await tailwind(root);
    expect(Date.now() - start).toBeLessThan(10_000);
    expect(units).toEqual([{ unit: 'web:source:tailwind', scope: 'web', stage: 'source', outcome: 'error', findings: [], detail: "src/app/globals.css: Tailwind didn't finish in 1 s" }]);
  }, limit(30_000));
});

describe('row 3: an entry outside the source globs is checked with its closure', () => {
  it('lints the entry and the stylesheets it imports, and judges its @apply classes', async () => {
    const root = copyOf((r) => {
      write(r, 'styles/app.css', '/* test input */\n@import "tailwindcss";\n@import "../tokens-dist/css/tailwind.css";\n@import "./extra.css";\n.card {\n  @apply p-px;\n}\n');
      write(r, 'styles/extra.css', '/* test input */\n.extra {\n  padding: 13px;\n}\n');
      editJson(r, '.izzy-ds/config.json', (json) => {
        webOptions(json).tailwindEntry = 'styles/app.css';
      });
    });
    const units = await source(root);
    const apply = unitOf(units, 'web:source:tailwind:styles/app.css');
    expect(apply?.outcome).toBe('fail');
    expect(apply!.findings.map((f) => [f.line, f.snippet])).toEqual([[6, 'p-px']]);
    const extra = unitOf(units, 'web:source:stylelint:styles/extra.css');
    expect(extra?.outcome).toBe('fail');
    expect(extra!.findings.some((f) => f.rule === 'web/registry-only' && f.line === 3)).toBe(true);
    expect(unitOf(units, 'web:source:stylelint:styles/app.css')).toBeDefined();
  }, 60_000);
});

describe('row 4: an arbitrary value from @source inline() is reported', () => {
  it('gives @source inline("p-[13px]") exactly one finding', async () => {
    const root = copyOf((r) => appendEntry(r, '/* test input */\n@source inline("p-[13px]");\n'));
    const line = lineOf(root, 'src/app/globals.css', 'p-[13px]');
    const at = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/app/globals.css' && f.line === line);
    expect(at.map((f) => [f.rule, f.snippet])).toEqual([['web/tailwind-utility-value', 'p-[13px]']]);
    expect(at[0]!.message).toContain('compiles to "padding: 13px"');
  }, limit(30_000));
});

describe("row 5: Tailwind's feeds reach the source definitions", () => {
  it('fails a stylesheet that sets --tw-duration raw, when a transition utility reads it', async () => {
    const root = copyOf((r) => {
      write(r, 'src/styles/raw-slot.css', '/* test input */\n.card2 {\n  --tw-duration: 123ms;\n}\n');
      write(r, 'src/components/Fade.tsx', '// test input\nexport const Fade = () => <p className="transition-opacity" />;\n');
    });
    const units = await source(root);
    const sheet = unitOf(units, 'web:source:stylelint:src/styles/raw-slot.css');
    expect(sheet?.findings.map((f) => [f.rule, f.line])).toContainEqual(['web/no-raw-custom-property', 3]);
  }, 60_000);
});

describe('row 6: a conditional sibling never removes an active fallback', () => {
  it('judges the base easing unless the filler applies under the same conditions', async () => {
    const root = copyOf((r) => {
      // test input: an easing token that isn't the standard one, so Tailwind's default easing stays a raw fallback
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', emphasized: { $value: [0.3, 0, 0, 1] } };
      });
      write(r, 'src/components/Ease.tsx', [
        '// test input',
        "import { cn } from '../lib/cn';",
        'export const A = () => <p className="transition hover:ease-emphasized" />;',
        'export const B = () => <p className="transition ease-emphasized" />;',
        "export const C = ({ on }: { on: boolean }) => <p className={cn('transition', on && 'ease-emphasized')} />;",
        '',
      ].join('\n'));
    });
    await runBuild(root, await loadConfig(root));
    const ease = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Ease.tsx' && f.snippet === 'transition' && f.message.includes('transition-timing-function'));
    expect(ease.map((f) => f.line).sort()).toEqual([3, 5]);
  }, 60_000);
});

describe('row 7: what @source inline(…) generates feeds the slots', () => {
  it('fails @source inline("ring") on its raw --tw-ring-shadow, with no template using it', async () => {
    const root = copyOf((r) => {
      for (const f of ['Card.tsx', 'Helpers.tsx', 'Panel.vue']) write(r, `src/components/${f}`, '// test input: emptied\n');
      write(r, 'src/components/Panel.vue', '<!-- test input: emptied -->\n<template><p></p></template>\n');
      write(r, 'src/page.html', '<!-- test input: emptied -->\n<p>FAKE DATA — test input</p>\n');
      write(r, 'src/styles/button.module.css', '/* test input: emptied */\n');
      appendEntry(r, '/* test input */\n@source inline("ring");\n');
    });
    const line = lineOf(root, 'src/app/globals.css', 'inline("ring")');
    const ring = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/app/globals.css' && f.line === line && f.snippet === 'ring');
    expect(ring.length).toBe(1);
    expect(ring[0]!.message).toContain('compiles to "--tw-ring-shadow: ');
  }, limit(30_000));
});

describe("row 8: a package's own dependencies resolve from the package", () => {
  // test inputs: CSS packages that aren't real
  const pkg = (r: string, dir: string, name: string, version: string, css: string) => {
    write(r, `${dir}/package.json`, JSON.stringify({ name, version, style: 'index.css' }));
    write(r, `${dir}/index.css`, css);
  };

  it('under pnpm, finds a dependency that sits only beside the package in .pnpm', async () => {
    const root = copyOf((r) => {
      pkg(r, 'node_modules/.pnpm/csspkg@1.0.0/node_modules/csspkg', 'csspkg', '1.0.0', '/* test input */\n@import "depkg";\n');
      pkg(r, 'node_modules/.pnpm/csspkg@1.0.0/node_modules/depkg', 'depkg', '1.0.0', '/* test input */\n@utility dep-ok { padding: var(--fx-space-inline-md); }\n');
      symlinkSync(path.join(r, 'node_modules/.pnpm/csspkg@1.0.0/node_modules/csspkg'), path.join(r, 'node_modules/csspkg'), 'dir');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "csspkg";'));
      write(r, 'src/components/Dep.tsx', '// test input\nexport const D = () => <p className="dep-ok" />;\n');
    }, 'own');
    const units = await tailwind(root);
    expect(errorOf(units)).toBeUndefined();
    expect(unitOf(units, 'web:source:tailwind:src/components/Dep.tsx')).toMatchObject({ outcome: 'pass' });
  }, limit(30_000));

  it('under npm, takes the nested version of a dependency, not the hoisted one', async () => {
    const root = copyOf((r) => {
      pkg(r, 'node_modules/csspkg', 'csspkg', '1.0.0', '/* test input */\n@import "depkg";\n');
      pkg(r, 'node_modules/csspkg/node_modules/depkg', 'depkg', '2.0.0', '/* test input */\n@utility dep-ok { padding: var(--fx-space-inline-md); }\n');
      pkg(r, 'node_modules/depkg', 'depkg', '1.0.0', '/* test input */\n@utility dep-ok { padding: 13px; }\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "csspkg";'));
      write(r, 'src/components/Dep.tsx', '// test input\nexport const D = () => <p className="dep-ok" />;\n');
    }, 'own');
    const units = await tailwind(root);
    expect(errorOf(units)).toBeUndefined();
    expect(unitOf(units, 'web:source:tailwind:src/components/Dep.tsx')).toMatchObject({ outcome: 'pass' });
  }, limit(30_000));
});

describe('row 9: helper calls in Vue and Svelte script blocks', () => {
  it('judges clsx("p-px") in a Vue <script setup> and a Svelte <script>, on the script line', async () => {
    const root = copyOf((r) => {
      write(r, 'src/components/Script.vue', [
        '<!-- test input -->',
        '<script setup lang="ts">',
        "import clsx from 'clsx';",
        'const c = clsx("p-px");',
        '</script>',
        '<template><p :class="c"></p></template>',
        '',
      ].join('\n'));
      write(r, 'src/components/Script.svelte', [
        '<!-- test input -->',
        '<script lang="ts">',
        "  import clsx from 'clsx';",
        '  const c = clsx("p-px");',
        '</script>',
        '<p class={c}></p>',
        '',
      ].join('\n'));
    });
    const findings: Finding[] = findingsOf(await tailwind(root));
    for (const file of ['src/components/Script.vue', 'src/components/Script.svelte']) {
      expect(findings.filter((f) => f.file === file).map((f) => [f.line, f.snippet]), file).toEqual([[4, 'p-px']]);
    }
  }, limit(30_000));
});

// W1 guide replay (w1-guide-report.md, Info and N1): how a finding reads.
describe('the message of a compiled declaration', () => {
  it('names the declared value as Tailwind emitted it beside the raw part that failed, and never puts "." before a hint', async () => {
    const units = await tailwind(copyOf(() => {}));
    const findings = findingsOf(units).filter((f) => f.rule === 'web/tailwind-utility-value');
    const [round] = findings.filter((f) => f.file === 'src/components/Card.tsx' && f.line === 7 && f.snippet === 'rounded-full');
    expect(round!.message).toContain('compiles to "border-radius: calc(infinity * 1px)": Raw value "1px" (part of "calc(infinity * 1px)") in "border-radius"');
    const [p] = findings.filter((f) => f.file === 'src/components/Card.tsx' && f.line === 7 && f.snippet === 'p-px');
    expect(p!.message).toContain('compiles to "padding: 1px": Raw value "1px" in "padding"'); // the whole value: no "part of"
    const [transition] = findings.filter((f) => f.snippet === 'transition');
    expect(transition!.message).toMatch(/a var\(\) fallback must be a token too; Tailwind's transition utilities fall back/);
    for (const f of findings) expect(f.message, f.message).not.toContain('.;');
  }, limit(30_000));
});

// PR #14 Codex re-review (0c2273a..84e0ff3), three P2s.
describe('re-review 1: coverage comes from the files the loader resolved', () => {
  it('lints and judges a stylesheet the entry imports through a package.json "#" import', async () => {
    const root = copyOf((r) => {
      editJson(r, 'package.json', (json) => {
        json.imports = { '#hidden': './styles/hidden.css' };
      });
      write(r, 'styles/hidden.css', '/* test input */\n.hidden-box {\n  padding: 13px;\n}\n.hidden-apply {\n  @apply p-px;\n}\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "#hidden";'));
    });
    const units = await source(root);
    const lint = unitOf(units, 'web:source:stylelint:styles/hidden.css');
    expect(lint?.findings.some((f) => f.rule === 'web/registry-only' && f.line === 3)).toBe(true);
    const tw = unitOf(units, 'web:source:tailwind:styles/hidden.css');
    expect(tw?.findings.map((f) => [f.rule, f.line, f.snippet])).toEqual([['web/tailwind-utility-value', 6, 'p-px']]);
  }, 60_000);
});

describe('re-review 2: a replacement drops a fallback only where it applies', () => {
  it('keeps the default easing of transition beside a utility that sets --tw-ease only inside a media query', async () => {
    const root = copyOf((r) => {
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', emphasized: { $value: [0.3, 0, 0, 1] } };
      });
      appendEntry(r, '/* test input */\n@utility calm-ease {\n  @media (prefers-reduced-motion: no-preference) {\n    --tw-ease: var(--fx-motion-easing-emphasized);\n    transition-timing-function: var(--fx-motion-easing-emphasized);\n  }\n}\n');
      write(r, 'src/components/Calm.tsx', [
        '// test input',
        'export const A = () => <p className="transition calm-ease" />;',
        'export const B = () => <p className="transition ease-emphasized" />;',
        '',
      ].join('\n'));
    });
    await runBuild(root, await loadConfig(root));
    const ease = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Calm.tsx' && f.snippet === 'transition' && f.message.includes('transition-timing-function'));
    expect(ease.map((f) => f.line)).toEqual([2]);
  }, 60_000);
});

describe('re-review 3: a refusal in the compile child keeps its tool', () => {
  it("reports an installed plugin that imports a repo module under the plugin's compat unit", async () => {
    const root = copyOf((r) => {
      // test inputs: a Tailwind plugin package that imports a repo file outside node_modules
      write(r, 'node_modules/tw-plugin-x/package.json', JSON.stringify({ name: 'tw-plugin-x', version: '1.0.0', type: 'module', exports: './index.js' }));
      write(r, 'node_modules/tw-plugin-x/index.js', "import '../../src/lib/committed.js';\nexport default function plugin() {}\n");
      write(r, 'src/lib/committed.js', '// test input\nexport const committed = 1;\n');
      appendEntry(r, '/* test input */\n@plugin "tw-plugin-x";\n');
    }, 'own');
    const units = await guardedSource(root, async () => runSource(await ctxOf(root)));
    const compat = unitOf(units, 'web:compat:tw-plugin-x');
    expect(compat?.outcome).toBe('error');
    expect(compat!.detail).toContain("izzy-ds doesn't load src/lib/committed.js (imported by tw-plugin-x) for tw-plugin-x");
  }, 60_000);
});

// PR #14 Codex review, round 3 (pr14-codex-fixes-3.md), rows 3, 4 and 6.
describe('PR #16 round 4: a package variant gives no source motion finding', () => {
  // test input: a CSS package that defines hocus with a hover branch and a focus branch
  const hocusKit = (r: string) => {
    write(r, 'node_modules/hocus-kit/package.json', JSON.stringify({ name: 'hocus-kit', version: '1.0.0', style: 'index.css' }));
    write(r, 'node_modules/hocus-kit/index.css', '/* test input */\n@custom-variant hocus {\n  &:hover {\n    @slot;\n  }\n  &:focus {\n    @slot;\n  }\n}\n');
  };
  const withEntry = (r: string, text: string) =>
    write(r, 'src/app/globals.css', `${read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "hocus-kit";')}\n/* test input */\n${text}`);
  const MOTION = new Set(['web/transition-all', 'web/animated-layout-property', 'web/hover-scale']);
  const motionOf = (units: CheckUnitResult[]) => findingsOf(units).filter((f) => MOTION.has(f.rule)).map((f) => [f.file, f.line, f.snippet]);

  // the variant is defined in a second place (a package): the rendered stage hovers the element (web/hover-scale)
  it('neither a declaration under it, an @apply under it, a utility that uses it nor a class with it', async () => {
    const root = copyOf((r) => {
      hocusKit(r);
      withEntry(r, '.c {\n  @variant hocus {\n    .a {\n      scale: 1.05;\n    }\n    @apply scale-105;\n  }\n}\n@utility lift {\n  @variant hocus {\n    scale: 1.05;\n  }\n}\n');
      write(r, 'src/components/Btn.tsx', '// test input\nexport const B = () => <p className="lift hocus:scale-105" />;\n');
    }, 'links');
    const units = await source(root);
    expect(errorOf(units)).toBeUndefined();
    expect(motionOf(units)).toEqual([]);
  }, limit(30_000));
});

describe("PR #16 round 5, row 9: the sibling check compares a declaration's conditions one by one, never by their text", () => {
  // test input: a package whose two utilities sit under attribute selectors holding the display separator ` » `
  it('reports the fallback a sibling under a different condition leaves unfilled', async () => {
    const root = copyOf((r) => {
      // test input: an easing token, so the filler's slot value is a proven one (as in row 6 above)
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', emphasized: { $value: [0.3, 0, 0, 1] } };
      });
      write(r, 'node_modules/sep-kit/package.json', JSON.stringify({ name: 'sep-kit', version: '1.0.0', style: 'index.css' }));
      write(r, 'node_modules/sep-kit/index.css', '/* test input */\n@utility filler {\n  &[data-key="a » b » c » d"] {\n    --tw-ease: var(--fx-motion-easing-emphasized);\n  }\n}\n@utility consumer {\n  &[data-key="a » c » b » d"] {\n    transition-timing-function: var(--tw-ease, ease);\n  }\n}\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "sep-kit";'));
      write(r, 'src/components/Sep.tsx', '// test input\nexport const S = () => <i className="filler consumer" data-key="a » c » b » d" />;\n');
    }, 'links');
    await runBuild(root, await loadConfig(root));
    const units = await source(root);
    expect(errorOf(units)).toBeUndefined();
    const found = findingsOf(units).filter((f) => f.file === 'src/components/Sep.tsx' && f.rule === 'web/tailwind-utility-value');
    expect(found.map((f) => [f.snippet, f.message.includes('Raw fallback "ease"')])).toEqual([['consumer', true]]);
  }, limit(30_000));
});

describe('PR #16 round 6, row 5: a repeated class attribute never shares a sibling group', () => {
  // test input: a package whose filler fills the slot its consumer reads; HTML keeps only the first class attribute
  it('reports the fallback for the consumer alone, and for one whose filler sits in a repeated attribute: 1, 0 and 1', async () => {
    const root = copyOf((r) => {
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', emphasized: { $value: [0.3, 0, 0, 1] } };
      });
      write(r, 'node_modules/dup-kit/package.json', JSON.stringify({ name: 'dup-kit', version: '1.0.0', style: 'index.css' }));
      write(r, 'node_modules/dup-kit/index.css', '/* test input */\n@utility consumer {\n  transition-timing-function: var(--tw-ease, ease);\n}\n@utility filler {\n  --tw-ease: var(--fx-motion-easing-emphasized);\n}\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "dup-kit";'));
      write(r, 'src/pages/one.html', '<i class="consumer">test input</i>\n');
      write(r, 'src/pages/both.html', '<i class="consumer filler">test input</i>\n');
      write(r, 'src/pages/repeated.html', '<i class="consumer" class="filler">test input</i>\n');
    }, 'links');
    await runBuild(root, await loadConfig(root));
    const units = await source(root);
    expect(errorOf(units)).toBeUndefined();
    const count = (file: string) => findingsOf(units).filter((f) => f.file === file && f.rule === 'web/tailwind-utility-value').length;
    expect([count('src/pages/one.html'), count('src/pages/both.html'), count('src/pages/repeated.html')]).toEqual([1, 0, 1]);
  }, limit(30_000));
});

describe('round 3, row 3: only the files scanned this run leave the build unjudged', () => {
  it('judges a loaded stylesheet that is not CSS by name, at that file', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/raw.txt', '/* test input */\n.badge {\n  padding: 13px;\n}\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "./raw.txt";'));
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge" />;\n');
    });
    const units = await source(root);
    const raw = unitOf(units, 'web:source:tailwind:src/app/raw.txt');
    expect(raw?.outcome).toBe('fail');
    expect(raw!.findings.map((f) => [f.rule, f.line])).toEqual([['web/registry-only', 3]]);
    expect(findingsOf(units).filter((f) => f.file === 'src/components/Badge.tsx' && f.snippet === 'badge')).toEqual([]);
  }, 60_000);

  it('judges an imported stylesheet that the config marks generated but the kit did not write', async () => {
    const root = copyOf((r) => {
      editJson(r, '.izzy-ds/config.json', (json) => {
        (json.platforms as { web: { generated: string[] } }).web.generated = ['tokens-dist/**', 'src/vendor/**'];
      });
      write(r, 'src/vendor/legacy.css', '/* test input */\n.legacy {\n  padding: 13px;\n}\n');
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "../vendor/legacy.css";'));
    });
    const units = await source(root);
    expect(unitOf(units, 'web:source:tailwind:src/vendor/legacy.css')?.findings.map((f) => [f.rule, f.line])).toEqual([['web/registry-only', 3]]);
  }, 60_000);

  it("keeps the kit's own outputs exempt: an imported tokens.css raises nothing", async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', '@import "../../tokens-dist/css/tailwind.css";\n@import "../../tokens-dist/css/tokens.css";'));
    });
    const units = await source(root);
    expect(units.filter((u) => u.unit.includes('tokens-dist/css/'))).toEqual([]);
    expect(errorOf(units)).toBeUndefined();
  }, 60_000);
});

describe('round 3, row 4: a reset or unproven value never replaces a fallback', () => {
  it('keeps the default easing beside ease-initial, and drops it beside a registry easing', async () => {
    const root = copyOf((r) => {
      editJson(r, 'tokens/foundation/scale.tokens.json', (json) => {
        (json.motion as Record<string, unknown>).easing = { $type: 'cubicBezier', emphasized: { $value: [0.3, 0, 0, 1] } };
      });
      write(r, 'src/components/Init.tsx', [
        '// test input',
        'export const A = () => <p className="transition ease-initial" />;',
        'export const B = () => <p className="transition ease-(--fx-motion-easing-emphasized)" />;',
        '',
      ].join('\n'));
    });
    await runBuild(root, await loadConfig(root));
    const ease = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Init.tsx' && f.snippet === 'transition' && f.message.includes('transition-timing-function'));
    expect(ease.map((f) => f.line)).toEqual([2]);
  }, 60_000);
});

describe('round 3, row 6: one refusal protocol for the whole compile child', () => {
  it("reports a Sass stub that imports a repo module under web:compat:sass", async () => {
    const root = copyOf((r) => {
      // every kit package but the compilers, linked; a test-input sass in range that imports a repo file
      for (const name of readdirSync(path.join(packageRoot(), 'node_modules'))) {
        if (name === 'sass' || name === 'sass-embedded' || name === '.bin') continue;
        symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(r, 'node_modules', name), 'dir');
      }
      write(r, 'node_modules/sass/package.json', JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './sass.js' }));
      write(r, 'node_modules/sass/sass.js', "import '../../src/lib/committed.js';\nexport async function compileStringAsync() { return { css: '', loadedUrls: [] }; }\n");
      write(r, 'src/lib/committed.js', '// test input\nexport const committed = 1;\n');
      write(r, 'src/styles/a.scss', '/* test input */\n.a {\n  padding: var(--fx-space-inline-md);\n}\n');
    }, 'none');
    const units = await guardedSource(root, async () => runSource(await ctxOf(root)));
    const compat = unitOf(units, 'web:compat:sass');
    expect(compat?.outcome).toBe('error');
    expect(compat!.detail).toContain("izzy-ds doesn't load src/lib/committed.js (imported by sass) for sass");
  }, 60_000);
});

// PR #14 Codex review, round 4 (pr14-codex-fixes-4.md), rows 3–6.
const importIntoEntry = (r: string, spec: string) =>
  write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('@import "../../tokens-dist/css/tailwind.css";', `@import "../../tokens-dist/css/tailwind.css";\n@import "${spec}";`));
const linesOf = (units: CheckUnitResult[], id: string) => unitOf(units, id)?.findings.map((f) => [f.rule, f.line]);

describe('round 4, row 3: a repo file is judged in any context', () => {
  it('judges a rule inside @layer base, and one inside @keyframes, in an unscanned repo file', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/raw.txt', '/* test input */\n@layer base {\n  .badge {\n    padding: 13px;\n  }\n}\n@keyframes pulse-x {\n  to {\n    padding: 14px;\n  }\n}\n');
      importIntoEntry(r, './raw.txt');
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge" />;\n');
    });
    const units = await source(root);
    expect(linesOf(units, 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-only', 4], ['web/registry-only', 9]]);
    // Tailwind's own preflight (layer base, from the package) raises nothing
    expect(units.filter((u) => u.unit.includes('node_modules'))).toEqual([]);
  }, 60_000);

  it('judges keyframes a repo file defines in @theme, which Tailwind writes only for a class that uses them', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/raw.txt', '/* test input */\n@theme {\n  --animate-wiggle: wiggle;\n  @keyframes wiggle {\n    to {\n      padding: 13px;\n    }\n  }\n}\n');
      importIntoEntry(r, './raw.txt');
      write(r, 'src/components/Wiggle.tsx', '// test input\nexport const W = () => <p className="animate-wiggle" />;\n');
    });
    const units = await source(root);
    expect(linesOf(units, 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-only', 6]]);
    // Tailwind's own keyframes (animate-spin, from the package) raise nothing
    expect(units.filter((u) => u.unit.includes('node_modules'))).toEqual([]);
  }, 60_000);
});

// issues #277 and #296: the disk lists a file in one Unicode form, the config or the changed path holds the other
describe.runIf(formsAreOne()).each([['ge\u0301ne\u0301re\u0301', 'g\u00e9n\u00e9r\u00e9'], ['g\u00e9n\u00e9r\u00e9', 'ge\u0301ne\u0301re\u0301']])('a stylesheet Tailwind loads, listed as %j and named %j', (disk, typed) => {
  const RAW = '/* test input */\n@layer base {\n  .badge {\n    padding: 13px;\n  }\n}\n';
  const rootWith = (ext: string) =>
    copyOf((r) => {
      write(r, `src/app/${disk}.${ext}`, RAW);
      importIntoEntry(r, `./${disk}.${ext}`);
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge" />;\n');
    });
  it('is judged by an edit that names it', async () => {
    const units = runSource(await ctxOf(rootWith('txt'), { all: false, files: [`src/app/${typed}.txt`], components: [] }));
    expect(linesOf(await units, `web:source:tailwind:src/app/${disk}.txt`)).toEqual([['web/registry-only', 4]]);
  }, 60_000);
  it('is not scanned as one of the source set where `generated` names it', async () => {
    const generated = { globs: [`src/app/${typed}.css`], files: new Set<string>(), tokenDefinitions: new Set<string>() };
    const whole = { css: [], markup: [], scripts: [], unsupported: [], gaps: [], links: [] };
    const root = rootWith('css');
    expect(resolvedAdditions({ root }, generated, whole, [`src/app/${disk}.css`])).toEqual([]);
    expect(resolvedAdditions({ root }, { ...generated, globs: [] }, whole, [`src/app/${disk}.css`])).toEqual([`src/app/${disk}.css`]);
  });
});

describe('round 4, row 4: an escaped reset is still a reset', () => {
  it('keeps the default easing beside a utility that sets --tw-ease to an escaped initial', async () => {
    const root = copyOf((r) => {
      appendEntry(r, '/* test input */\n@utility ease-reset {\n  --tw-ease: \\69nitial;\n}\n');
      write(r, 'src/components/Reset.tsx', '// test input\nexport const R = () => <p className="transition ease-reset" />;\n');
    });
    const ease = findingsOf(await tailwind(root)).filter((f) => f.file === 'src/components/Reset.tsx' && f.snippet === 'transition' && f.message.includes('transition-timing-function'));
    expect(ease.map((f) => f.line)).toEqual([2]);
  }, limit(30_000));
});

describe("round 4, row 5: the exemption comes from the config's generators, for token definitions only", () => {
  it('gives a forged registry entry no exemption', async () => {
    const root = copyOf((r) => {
      editJson(r, 'tokens-dist/registry.json', (json) => {
        (json.generated as { web: string[] }).web.push('src/app/raw.txt');
      });
      write(r, 'src/app/raw.txt', '/* test input */\n.badge {\n  padding: 13px;\n}\n');
      importIntoEntry(r, './raw.txt');
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge" />;\n');
    });
    expect(linesOf(await source(root), 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-only', 3]]);
  }, 60_000);

  it('judges a rule appended to the real tokens.css, and still exempts its token definitions', async () => {
    const root = copyOf((r) => {
      const tokens = read(r, 'tokens-dist/css/tokens.css');
      write(r, 'tokens-dist/css/tokens.css', `${tokens}.badge2 {\n  padding: 13px;\n}\n`);
      importIntoEntry(r, '../../tokens-dist/css/tokens.css');
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge2" />;\n');
    });
    const line = read(root, 'tokens-dist/css/tokens.css').split('\n').findIndex((l) => l.includes('padding: 13px')) + 1;
    expect(linesOf(await source(root), 'web:source:tailwind:tokens-dist/css/tokens.css')).toEqual([['web/registry-only', line]]);
  }, 60_000);
});

describe('round 4, row 6: routing is kept apart from display text', () => {
  it('routes a refusal whose file name holds a tab to web:compat:sass, the name escaped', async () => {
    const root = copyOf((r) => {
      for (const name of readdirSync(path.join(packageRoot(), 'node_modules'))) {
        if (name === 'sass' || name === 'sass-embedded' || name === '.bin') continue;
        symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(r, 'node_modules', name), 'dir');
      }
      // test inputs: a sass in range that imports a repo file whose name holds a tab (percent-encoded: a URL parser
      // strips a raw tab from a specifier)
      write(r, 'node_modules/sass/package.json', JSON.stringify({ name: 'sass', version: '1.106.1', type: 'module', exports: './sass.js' }));
      write(r, 'node_modules/sass/sass.js', "import '../../src/lib/com%09mitted.js';\nexport async function compileStringAsync() { return { css: '', loadedUrls: [] }; }\n");
      write(r, 'src/lib/com\tmitted.js', '// test input\nexport const committed = 1;\n');
      write(r, 'src/styles/a.scss', '/* test input */\n.a {\n  padding: var(--fx-space-inline-md);\n}\n');
    }, 'none');
    const units = await guardedSource(root, async () => runSource(await ctxOf(root)));
    const compat = unitOf(units, 'web:compat:sass');
    expect(compat?.outcome).toBe('error');
    expect(compat!.detail).toContain('src/lib/com\\tmitted.js');
    expect(compat!.detail).not.toMatch(/\t/);
  }, 60_000);
});

// PR #14 fixes 5, row 2: one source for the kit's own web CSS, for both roles (webGeneratedCss), and never
// registry.json: it decides what the stylelint scan skips (generatedOf) as well as the Tailwind judge's exemption.
const HOME_CSS = '.izzy-ds/home/tokens-dist/css';
/**
 * The fixture as a consumer (design §9.4): the home's files mounted under .izzy-ds/home as `izzy-ds sync` writes them,
 * no outputs, and only the kit's names marking generated files (no `generated` globs). The pin is a test input.
 */
function consumerOf(edit: (root: string) => void = () => {}): string {
  return copyOf((r) => {
    mkdirSync(path.join(r, '.izzy-ds/home'));
    for (const f of ['tokens-dist', 'tokens', 'specs', 'DESIGN.md', '.impeccable']) renameSync(path.join(r, f), path.join(r, '.izzy-ds/home', f));
    editJson(r, '.izzy-ds/config.json', (json) => {
      json.role = 'consumer';
      json.outputs = [];
      delete json.outputOptions;
      json.home = { url: 'https://example.com/home.git', ref: 'main', commit: 'a'.repeat(40), digest: `sha256:${'b'.repeat(64)}` };
      (json.platforms as { web: { generated: string[] } }).web.generated = [];
    });
    write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace('"../../tokens-dist/css/tailwind.css"', `"../../${HOME_CSS}/tailwind.css"`));
    edit(r);
  });
}

describe("fixes 5, row 2: the kit's own web CSS comes from the config, for both roles", () => {
  it('lints a stylesheet a forged registry entry names, and reports its raw value', async () => {
    const root = copyOf((r) => {
      editJson(r, 'tokens-dist/registry.json', (json) => {
        (json.generated as { web: string[] }).web.push('src/app/raw.css');
      });
      write(r, 'src/app/raw.css', '/* test input */\n.badge {\n  padding: 13px;\n}\n');
    });
    const raw = unitOf(await source(root), 'web:source:stylelint:src/app/raw.css');
    expect(raw?.outcome).toBe('fail');
    expect(raw!.findings.map((f) => f.line)).toContain(3);
  }, 60_000);

  it("names the home's output files: tokens.css, tailwind.css when on, aliases.css when the project names aliases", async () => {
    const root = copyOf(() => {});
    const generated = await generatedOf(await ctxOf(root));
    expect([...generated.files].sort()).toEqual(['tokens-dist/css/aliases.css', 'tokens-dist/css/tailwind.css', 'tokens-dist/css/tokens.css']);
    expect(generated.globs).toEqual(['tokens-dist/**']);
  });

  // round 5 row 1: a consumer's mounted files are scanned, only their token definitions exempt, until Plan 3's
  // artifact digest check verifies them
  it('names the same kit files under the mounted home in a consumer, exempting only their token definitions', async () => {
    const root = consumerOf();
    const generated = await generatedOf(await ctxOf(root));
    expect([...generated.files]).toEqual([]);
    expect([...generated.tokenDefinitions].sort()).toEqual([`${HOME_CSS}/aliases.css`, `${HOME_CSS}/tailwind.css`, `${HOME_CSS}/tokens.css`]);
  });

  it("scans the mounted home's output in a consumer, where no token definition is reported as redeclared", async () => {
    const root = consumerOf((r) => {
      editJson(r, '.izzy-ds/config.json', (json) => {
        (json.platforms as { web: { source: string[] } }).web.source = ['src/**/*', `${HOME_CSS}/**`];
      });
    });
    const units = await source(root);
    for (const f of ['aliases.css', 'tailwind.css', 'tokens.css']) expect(unitOf(units, `web:source:stylelint:${HOME_CSS}/${f}`)).toMatchObject({ outcome: 'pass' });
    expect(findingsOf(units).filter((f) => f.message.includes('do not redeclare'))).toEqual([]);
  }, 60_000);

  it("raises no Tailwind finding for the token definitions of the mounted home's tokens.css that a consumer imports", async () => {
    const root = consumerOf((r) => {
      const entry = `@import "../../${HOME_CSS}/tailwind.css";`;
      write(r, 'src/app/globals.css', read(r, 'src/app/globals.css').replace(entry, `${entry}\n@import "../../${HOME_CSS}/tokens.css";`));
    });
    expect(read(root, 'src/app/globals.css')).toContain(`@import "../../${HOME_CSS}/tokens.css";`);
    const units = await tailwind(root);
    expect(errorOf(units)).toBeUndefined();
    expect(units.filter((u) => u.unit.includes('.izzy-ds/home'))).toEqual([]);
    expect(unitOf(units, 'web:source:tailwind:src/components/Tokens.tsx')).toMatchObject({ outcome: 'pass' });
  }, 60_000);
});

// PR #14 Codex review, round 5 (pr14-codex-fixes-5.md), rows 1–4: Codex's repros.
describe("round 5, row 1: a consumer's mounted files are scanned until a check verifies their bytes", () => {
  it('reports a raw value written into a mounted aliases.css (a consumer without Tailwind, no generated globs)', async () => {
    const root = consumerOf((r) => {
      editJson(r, '.izzy-ds/config.json', (json) => {
        (json.platforms as { web: { source: string[] } }).web.source = ['src/**/*', `${HOME_CSS}/**`];
      });
      write(r, 'src/app/globals.css', '/* test input: no Tailwind */\n.page {\n  margin: 0;\n}\n');
      editJson(r, 'package.json', (json) => {
        for (const field of ['dependencies', 'devDependencies']) delete (json[field] as Record<string, string> | undefined)?.tailwindcss;
      });
      write(r, `${HOME_CSS}/aliases.css`, '/* test input */\n.badge {\n  padding: 13px;\n}\n');
    });
    const units = await source(root);
    expect(units.filter((u) => u.unit.startsWith('web:source:tailwind'))).toEqual([]);
    const aliases = unitOf(units, `web:source:stylelint:${HOME_CSS}/aliases.css`);
    expect(aliases?.outcome).toBe('fail');
    expect(aliases!.findings.map((f) => f.line)).toContain(3);
  }, 60_000);

  it("keeps the home's whole-file skip: its own output in the source globs gets no unit", async () => {
    const root = copyOf((r) => {
      editJson(r, '.izzy-ds/config.json', (json) => {
        const web = (json.platforms as { web: { source: string[]; generated: string[] } }).web;
        web.source = ['src/**/*', 'tokens-dist/css/**'];
        web.generated = [];
      });
      write(r, 'tokens-dist/css/tokens.css', `${read(r, 'tokens-dist/css/tokens.css')}.badge {\n  padding: 13px;\n}\n`);
    });
    const units = await source(root);
    expect(units.filter((u) => u.unit.startsWith('web:source:stylelint:tokens-dist/'))).toEqual([]);
  }, 60_000);

  it("raises nothing for a mounted tokens.css a consumer's SCSS loads into its compiled CSS", async () => {
    const root = consumerOf((r) => {
      write(r, 'src/styles/brand.scss', `/* test input */\n@use "../../${HOME_CSS}/tokens";\n.brand {\n  padding: var(--fx-space-inline-md);\n}\n`);
    });
    const units = await source(root);
    expect(unitOf(units, 'web:source:stylelint:src/styles/brand.scss')).toMatchObject({ outcome: 'pass' });
    expect(findingsOf(units).filter((f) => f.message.includes('do not redeclare'))).toEqual([]);
  }, 60_000);
});

describe('round 5, row 2: trust is decided per declaration, from its own origin', () => {
  it('reports a token a repo file redeclares in @theme static, which Tailwind merges into its own :root rule', async () => {
    const root = copyOf((r) => {
      write(r, 'src/app/raw.txt', '/* test input */\n@theme static {\n  --fx-color-text-default: #f00;\n}\n');
      importIntoEntry(r, './raw.txt');
    });
    const units = await source(root);
    expect(linesOf(units, 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-redeclared', 3]]);
    // Tailwind's own theme and preflight raise nothing
    expect(units.filter((u) => u.unit.includes('node_modules'))).toEqual([]);
  }, 60_000);
});

describe("round 5, row 3: a file git tracks under node_modules isn't a package", () => {
  // test inputs: a stylesheet under node_modules/rogue, imported relatively from the entry
  const rogue = (track: boolean) =>
    copyOf((r) => {
      write(r, 'node_modules/rogue/raw.txt', '/* test input */\n@layer base {\n  .badge {\n    padding: 13px;\n  }\n}\n');
      if (track) execFileSync('git', ['add', '-f', 'node_modules/rogue/raw.txt'], { cwd: r, stdio: 'ignore' });
      importIntoEntry(r, '../../node_modules/rogue/raw.txt');
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge" />;\n');
    }, 'own');

  it('judges a committed stylesheet under node_modules in any context', async () => {
    const units = await tailwind(rogue(true));
    expect(linesOf(units, 'web:source:tailwind:node_modules/rogue/raw.txt')).toEqual([['web/registry-only', 4]]);
  }, 60_000);

  it('scans a committed stylesheet under node_modules that is CSS by name, with the files the loader resolved', async () => {
    const root = copyOf((r) => {
      // the kit's packages, each linked, so stylelint and the rest load while node_modules/rogue is the repo's own
      for (const name of readdirSync(path.join(packageRoot(), 'node_modules'))) {
        if (name === 'tailwindcss' || name === '.bin') continue;
        symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(r, 'node_modules', name), 'dir');
      }
      write(r, 'node_modules/rogue/raw.css', '/* test input */\n.badge {\n  padding: 13px;\n}\n');
      execFileSync('git', ['add', '-f', 'node_modules/rogue/raw.css'], { cwd: r, stdio: 'ignore' });
      importIntoEntry(r, '../../node_modules/rogue/raw.css');
    }, 'own');
    const raw = unitOf(await source(root), 'web:source:stylelint:node_modules/rogue/raw.css');
    expect(raw?.outcome).toBe('fail');
    expect(raw!.findings.map((f) => f.line)).toContain(3);
  }, 60_000);

  it('leaves the same stylesheet alone when it is installed, not committed', async () => {
    const units = await tailwind(rogue(false));
    expect(errorOf(units)).toBeUndefined();
    expect(units.filter((u) => u.unit.includes('node_modules'))).toEqual([]);
  }, 60_000);
});

describe('round 5, row 4: an @property initial-value is a definition of its name', () => {
  const withRaw = (text: string, extra: (r: string) => void = () => {}) =>
    copyOf((r) => {
      write(r, 'src/app/raw.txt', text);
      importIntoEntry(r, './raw.txt');
      extra(r);
    });

  it('reports a token registered again in an @property nested in @layer base', async () => {
    const root = withRaw('/* test input */\n@layer base {\n  @property --fx-color-text-default {\n    syntax: "<color>";\n    inherits: false;\n    initial-value: #f00;\n  }\n}\n');
    expect(linesOf(await source(root), 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-redeclared', 6]]);
  }, 60_000);

  it('reports a token registered again in a top-level @property, once', async () => {
    const root = withRaw('/* test input */\n@property --fx-color-text-default {\n  syntax: "<color>";\n  inherits: false;\n  initial-value: #f00;\n}\n');
    expect(linesOf(await source(root), 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/registry-redeclared', 5]]);
  }, 60_000);

  it('reports a raw initial-value of a name that feeds a constrained property', async () => {
    const root = withRaw('/* test input */\n@layer base {\n  @property --pad-x {\n    syntax: "<length>";\n    inherits: false;\n    initial-value: 13px;\n  }\n}\n', (r) =>
      write(r, 'src/styles/pad.css', '/* test input */\n.pad {\n  padding: var(--pad-x);\n}\n'),
    );
    expect(linesOf(await source(root), 'web:source:tailwind:src/app/raw.txt')).toEqual([['web/no-raw-custom-property', 6]]);
  }, 60_000);
});

// PR #14 Codex review, round 6 (pr14-codex-fixes-6.md), rows 1–3.
// A consumer whose mounted home has no artifact (these fixtures mount a hand-made home): the home-artifact check (Plan 3
// Task 8) fails it closed, in a unit of its own that freshness no longer carries.
const homeUnits = async (root: string) =>
  homeArtifactCheck.run({ root, config: await loadConfig(root), registry: null, specs: [], tier: 'pr', scope: { all: true } });
const HOME_UNVERIFIED = { unit: 'core:freshness:home-artifact', scope: 'core', stage: 'freshness', outcome: 'error', findings: [] };
// test input: a forged alias, `padding`, on the first token of a mounted (consumer) or committed (home) registry
const forgeAlias = (r: string, registry: string) =>
  editJson(r, registry, (json) => {
    (json.tokens as { aliases: string[] }[])[0]!.aliases.push('padding');
  });
const scanMounted = (r: string) =>
  editJson(r, '.izzy-ds/config.json', (json) => {
    (json.platforms as { web: { source: string[] } }).web.source = ['src/**/*', `${HOME_CSS}/**`];
  });

describe("round 6, row 1: a consumer's freshness fails closed, and only a custom property is a token definition", () => {
  it('reports a raw value in mounted aliases.css whose property a forged registry alias names, and the run has the error unit', async () => {
    const root = consumerOf((r) => {
      scanMounted(r);
      forgeAlias(r, '.izzy-ds/home/tokens-dist/registry.json');
      write(r, `${HOME_CSS}/aliases.css`, '/* test input */\n.badge {\n  padding: 13px;\n}\n');
    });
    const aliases = unitOf(await source(root), `web:source:stylelint:${HOME_CSS}/aliases.css`);
    expect(aliases?.outcome).toBe('fail');
    expect(aliases!.findings.map((f) => f.line)).toContain(3);
    expect(await homeUnits(root)).toMatchObject([HOME_UNVERIFIED]);
  }, 60_000);

  it('reports the same declaration in the compiled CSS of a consumer stylesheet that loads it', async () => {
    const root = consumerOf((r) => {
      forgeAlias(r, '.izzy-ds/home/tokens-dist/registry.json');
      write(r, `${HOME_CSS}/aliases.css`, '/* test input */\n.badge {\n  padding: 13px;\n}\n');
      write(r, 'src/styles/brand.scss', `/* test input */\n@use "../../${HOME_CSS}/aliases";\n`);
    });
    const brand = unitOf(await source(root), 'web:source:stylelint:src/styles/brand.scss');
    expect(brand?.outcome).toBe('fail');
    expect(brand!.findings.some((f) => f.line === 2 && f.message.includes(`from ${HOME_CSS}/aliases.css`))).toBe(true);
  }, 60_000);

  it('gives a consumer with a clean mounted home exactly one error unit from freshness', async () => {
    const root = consumerOf();
    const units = [...(await checkFreshness(root, await loadConfig(root))), ...(await homeUnits(root))];
    expect(units.filter((u) => u.outcome !== 'pass')).toMatchObject([HOME_UNVERIFIED]);
    // the other stages still run and report
    expect(unitOf(await source(root), 'web:source:tailwind:src/components/Card.tsx')?.outcome).toBe('fail');
  }, 60_000);

  it('gives a home no such unit', async () => {
    const root = copyOf(() => {});
    expect(await homeUnits(root)).toEqual([]);
  }, 60_000);

  it("judges a home's kit output in the Tailwind check whatever a forged alias names", async () => {
    const root = copyOf((r) => {
      forgeAlias(r, 'tokens-dist/registry.json');
      write(r, 'tokens-dist/css/tokens.css', `${read(r, 'tokens-dist/css/tokens.css')}.badge2 {\n  padding: 13px;\n}\n`);
      importIntoEntry(r, '../../tokens-dist/css/tokens.css');
      write(r, 'src/components/Badge.tsx', '// test input\nexport const B = () => <p className="badge2" />;\n');
    });
    const line = read(root, 'tokens-dist/css/tokens.css').split('\n').findIndex((l) => l.includes('padding: 13px')) + 1;
    expect(linesOf(await source(root), 'web:source:tailwind:tokens-dist/css/tokens.css')).toEqual([['web/registry-only', line]]);
  }, 60_000);
});

describe('round 6, row 2: only the theme variables the generator writes count as token definitions', () => {
  it('gives a forged themes.json key no exemption', async () => {
    const root = consumerOf((r) => {
      scanMounted(r);
      editJson(r, `${HOME_CSS}/themes.json`, (json) => {
        (json.tailwind as Record<string, string>)['--rogue-color'] = 'nonexistent';
      });
      write(r, `${HOME_CSS}/aliases.css`, '/* test input */\n:root {\n  --rogue-color: #f00;\n}\n');
    });
    const aliases = unitOf(await source(root), `web:source:stylelint:${HOME_CSS}/aliases.css`);
    expect(aliases?.outcome).toBe('fail');
    expect(aliases!.findings.map((f) => [f.rule, f.line])).toContainEqual(['web/no-raw-custom-property', 3]);
  }, 60_000);
});

describe('round 6, row 3: the compiled lint reads a tracked stylesheet under node_modules', () => {
  // test inputs: a SCSS file under node_modules/vendor that git tracks, imported from the Tailwind entry
  const vendor = (text: string) =>
    copyOf((r) => {
      for (const name of readdirSync(path.join(packageRoot(), 'node_modules'))) {
        if (name === 'tailwindcss' || name === '.bin') continue;
        symlinkSync(path.join(packageRoot(), 'node_modules', name), path.join(r, 'node_modules', name), 'dir');
      }
      write(r, 'node_modules/vendor/safe.scss', text);
      execFileSync('git', ['add', '-f', 'node_modules/vendor/safe.scss'], { cwd: r, stdio: 'ignore' });
      importIntoEntry(r, '../../node_modules/vendor/safe.scss');
    }, 'own');

  it('passes a clean tracked safe.scss', async () => {
    const root = vendor('/* test input */\n.safe {\n  padding: var(--fx-space-inline-md);\n}\n');
    const safe = unitOf(await source(root), 'web:source:stylelint:node_modules/vendor/safe.scss');
    expect({ outcome: safe?.outcome, detail: safe?.detail }).toEqual({ outcome: 'pass', detail: undefined });
  }, 60_000);

  it('fails the same file holding a raw padding, on its own line', async () => {
    const root = vendor('/* test input */\n.safe {\n  padding: 13px;\n}\n');
    const safe = unitOf(await source(root), 'web:source:stylelint:node_modules/vendor/safe.scss');
    expect(safe?.outcome).toBe('fail');
    expect(safe!.findings.map((f) => f.line)).toContain(3);
  }, 60_000);
});
