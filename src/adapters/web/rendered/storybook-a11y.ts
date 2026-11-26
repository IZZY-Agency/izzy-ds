// The Storybook path's accessibility pass (Plan 4 Task 13, spec §7.2): addon-a11y through addon-vitest, never Playwright
// axe. The kit runs Storybook's own Vitest plugin once per rendering (a generated config at the repo root), maps each
// failed story test to the story's component unit, and reports every override that would hide a violation, because under
// `todo` and `off` addon-a11y gives CI no output (Storybook docs, "Automate with CI").
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe, removeFileSafe, resolveInside, sha256, toRepoPath, writeFileSafe } from '../../../core/safe-fs.js';
import type { Finding, RenderConfig } from '../../../core/types.js';
import { renderedUnitId } from '../../../check/units.js';
import type { WebOptions } from '../options.js';
import { terminateGroup } from '../process-guard.js';
import { lineOf, lineStarts } from '../source/lines.js';
import type { Suppression } from '../source/suppressions.js';
import { isNode, parseScript, type Node, type ScriptComment } from '../source/templates/jsx.js';
import { binOf, resolveFromProject } from '../tools.js';
import type { GalleryEntry } from './gallery.js';
import { viewportFor } from './matrix.js';
import { ANSI, spawnRunner, tail } from './spawn-runner.js';

// ---- parsing ----

// A story or preview file: TSX first (stories are mostly TSX), TS for what only TS reads (`<T>x` casts).
function parseAny(text: string): { program: Node; comments: ScriptComment[] } {
  try {
    return parseScript(text, 'tsx');
  } catch (err) {
    try {
      return parseScript(text, 'ts');
    } catch {
      throw err;
    }
  }
}

// `x as T`, `x satisfies T`, `x!` and `(x)` are the node inside.
function unwrap(n: Node | null | undefined): Node | null {
  let cur: Node | null | undefined = n;
  while (cur && (cur.type === 'TSAsExpression' || cur.type === 'TSSatisfiesExpression' || cur.type === 'TSNonNullExpression' || cur.type === 'ParenthesizedExpression' || cur.type === 'TSTypeAssertion')) {
    cur = cur.expression as Node;
  }
  return cur ?? null;
}

const keyName = (p: Node): string | null => {
  if (p.type !== 'Property' || p.computed === true) return null;
  const k = p.key as Node;
  if (k.type === 'Identifier') return k.name as string;
  if (k.type === 'Literal' && typeof k.value === 'string') return k.value;
  return null;
};

function propsOf(obj: Node | null): Node[] {
  return obj !== null && obj.type === 'ObjectExpression' ? (obj.properties as Node[]).filter((p) => p.type === 'Property') : [];
}
const propOf = (obj: Node | null, name: string): Node | null => propsOf(obj).find((p) => keyName(p) === name) ?? null;
const valueOf = (p: Node | null): Node | null => (p === null ? null : unwrap(p.value as Node));

/** A string literal or a template literal without substitutions. */
function stringOf(n: Node | null): string | null {
  if (n === null) return null;
  if (n.type === 'Literal' && typeof n.value === 'string') return n.value;
  if (n.type === 'TemplateLiteral' && (n.expressions as Node[]).length === 0) return (n.quasis as Node[])[0]?.value?.cooked ?? null;
  return null;
}
const isTrue = (n: Node | null): boolean => n !== null && n.type === 'Literal' && n.value === true;
const isFalse = (n: Node | null): boolean => n !== null && n.type === 'Literal' && n.value === false;

/** Every node below `n`, `n` first. */
function* nodes(n: unknown): Generator<Node> {
  if (Array.isArray(n)) {
    for (const x of n) yield* nodes(x);
  } else if (isNode(n)) {
    yield n;
    for (const [k, v] of Object.entries(n)) if (k !== 'parent' && typeof v === 'object' && v !== null) yield* nodes(v);
  }
}

// The objects a story or preview sets as `parameters`: `parameters: { … }`, `X.parameters = { … }`, and (a preview)
// `export const parameters = { … }`.
function* parametersObjects(root: Node): Generator<Node> {
  for (const n of nodes(root)) {
    let v: Node | null = null;
    if (n.type === 'Property' && keyName(n) === 'parameters') v = valueOf(n);
    else if (n.type === 'AssignmentExpression' && n.left?.type === 'MemberExpression' && n.left.computed !== true && n.left.property?.name === 'parameters') v = unwrap(n.right as Node);
    else if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier' && n.id.name === 'parameters') v = unwrap(n.init as Node);
    if (v !== null && v.type === 'ObjectExpression') yield v;
  }
}

// ---- story overrides ----

/** A `Suppression` that also names the story export it covers, the override's own line and its source text. */
export interface StoryOverride extends Suppression {
  exportName?: string; // absent for a meta-level override: it covers every story of the file
  line: number; // the override's line
  text: string; // the override as written, e.g. `test: 'todo'`
}

const REASON = /^\s*izzy-ds:[ \t]*(.*?)\s*$/;

/**
 * The overrides that would hide an addon-a11y violation, in source order: `a11y.test` `'todo'` or `'off'`,
 * `a11y.disable: true` and a `config.rules` entry with `enabled: false` (one override per rule), each under `parameters`.
 * One in a story's `export` covers that story (from/to are its export's lines); one anywhere else (the default-export
 * meta, a `Story.parameters = …` assignment) covers the whole file. The reason is spec §7.5's form for tools without
 * their own reason syntax: a `// izzy-ds: <reason>` comment on the override's line, or alone on the line above.
 * Throws for text that isn't TSX or TS.
 */
export function storyA11yOverrides(text: string): StoryOverride[] {
  const { program, comments } = parseAny(text);
  const starts = lineStarts(text);
  const fileLines = starts.length;
  const lineAt = (offset: number) => lineOf(starts, offset);

  const reasons = new Map<number, { reason: string; alone: boolean }>();
  for (const c of comments) {
    if (c.type !== 'Line') continue;
    const m = REASON.exec(c.value);
    if (m === null || m[1] === '') continue;
    const line = lineAt(c.start);
    reasons.set(line, { reason: m[1]!, alone: text.slice(starts[line - 1]!, c.start).trim() === '' });
  }
  const reasonFor = (line: number): string | undefined => {
    const same = reasons.get(line);
    if (same !== undefined) return same.reason;
    const above = reasons.get(line - 1);
    return above?.alone === true ? above.reason : undefined;
  };

  const out: StoryOverride[] = [];
  const add = (statement: Node, exportName: string | undefined, marker: string, rules: '*' | string[], at: Node) => {
    const line = lineAt(at.start);
    const reason = reasonFor(line);
    const span = exportName === undefined ? { from: 1, to: fileLines } : { from: lineAt(statement.start), to: lineAt(Math.max(statement.start, statement.end - 1)) };
    out.push({ marker, rules, ...span, ...(exportName === undefined ? {} : { exportName }), line, text: text.slice(at.start, at.end), ...(reason === undefined ? {} : { reason }) });
  };

  for (const statement of program.body as Node[]) {
    const decl = statement.type === 'ExportNamedDeclaration' ? (statement.declaration as Node | null) : null;
    const exportName = decl?.type === 'VariableDeclaration' ? ((decl.declarations as Node[])[0]?.id as Node | undefined)?.name as string | undefined
      : decl?.type === 'FunctionDeclaration' ? (decl.id as Node | null)?.name as string | undefined : undefined;
    for (const parameters of parametersObjects(statement)) {
      const a11y = valueOf(propOf(parameters, 'a11y'));
      if (a11y === null || a11y.type !== 'ObjectExpression') continue;
      const test = propOf(a11y, 'test');
      const mode = stringOf(valueOf(test));
      if (test !== null && (mode === 'todo' || mode === 'off')) add(statement, exportName, `storybook a11y.test ${mode}`, '*', test);
      const disable = propOf(a11y, 'disable');
      if (disable !== null && isTrue(valueOf(disable))) add(statement, exportName, 'storybook a11y.disable', '*', disable);
      const rules = valueOf(propOf(valueOf(propOf(a11y, 'config')), 'rules'));
      if (rules?.type === 'ArrayExpression') {
        for (const el of rules.elements as (Node | null)[]) {
          const rule = unwrap(el);
          const id = stringOf(valueOf(propOf(rule, 'id')));
          if (rule !== null && id !== null && isFalse(valueOf(propOf(rule, 'enabled')))) {
            add(statement, exportName, `storybook a11y rule ${id} disabled`, [id], rule);
          }
        }
      }
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/**
 * Whether `.storybook/preview.*` sets `parameters.a11y.test = 'error'`, so addon-a11y violations fail the Vitest run: the
 * project-wide parameters, with `a11y.disable` not true. Text that doesn't parse is not enforcing anything.
 */
export function projectA11yEnforced(previewText: string): boolean {
  let program: Node;
  try {
    program = parseAny(previewText).program;
  } catch {
    return false;
  }
  for (const parameters of parametersObjects(program)) {
    const a11y = valueOf(propOf(parameters, 'a11y'));
    if (a11y === null || a11y.type !== 'ObjectExpression') continue;
    if (stringOf(valueOf(propOf(a11y, 'test'))) === 'error' && !isTrue(valueOf(propOf(a11y, 'disable')))) return true;
  }
  return false;
}

// ---- the generated Vitest config ----

export interface StorybookVitestInput {
  root: string; // absolute <root>/<packageDir>: the config's `root`
  configDir: string; // absolute
  project: string;
  config: RenderConfig;
  viewport: { width: number; height: number };
  modules: { storybookTest: string; playwright: string }; // absolute paths from resolveFromProject(<packageDir>, …)
  // The project's own Vite config (absolute), when it has one: the project extends it, as Storybook's Vitest recipe has it
  // extend the app's, so the framework plugin the project adds (React's, with the dependencies it pre-bundles) applies.
  viteConfig?: string;
}

/**
 * The Vitest config of one rendering: a plain `export default` (no `defineConfig`, so nothing to resolve by name) with one
 * browser-mode project that runs Storybook's stories as tests in Playwright's Chromium, the four globals pinned
 * (`initialGlobals`). The config sits at the repo root, where no tool is installed, so it imports the plugin and the
 * provider by the absolute paths in `modules`.
 */
export function storybookVitestConfig(input: StorybookVitestInput): string {
  const q = (s: string) => JSON.stringify(s);
  const { config, viewport } = input;
  return [
    '// generated by izzy-ds (the rendered stage); rewritten on every run',
    `import { storybookTest } from ${q(input.modules.storybookTest)};`,
    `import { playwright } from ${q(input.modules.playwright)};`,
    '',
    'export default {',
    `  root: ${q(input.root)},`,
    '  test: {',
    '    projects: [',
    '      {',
    ...(input.viteConfig === undefined ? [] : [`        extends: ${q(input.viteConfig)},`]),
    '        plugins: [',
    '          storybookTest({',
    `            configDir: ${q(input.configDir)},`,
    `            initialGlobals: { izzyBrand: ${q(config.brand)}, izzyTheme: ${q(config.appearance)}, izzyDir: ${q(config.direction)}, locale: ${q(config.locale)} },`,
    '          }),',
    '        ],',
    '        test: {',
    `          name: ${q(input.project)},`,
    `          browser: { enabled: true, headless: true, provider: playwright(), instances: [{ browser: 'chromium', viewport: { width: ${viewport.width}, height: ${viewport.height} } }] },`,
    '        },',
    '      },',
    '    ],',
    '  },',
    '};',
    '',
  ].join('\n');
}

// ---- Vitest's report ----

/** A story of Storybook's `index.json`: where it is written and what Vitest calls it. */
export interface StoryIndexEntry {
  id: string;
  name: string;
  importPath: string; // './src/components/Button.stories.tsx', relative to the package directory
  exportName?: string;
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** The stories of a Storybook v5 `index.json`. */
export function storyIndex(index: unknown): StoryIndexEntry[] {
  if (!isObject(index) || index.v !== 5 || !isObject(index.entries)) throw new Error('Storybook index.json: expected { v: 5, entries }');
  const out: StoryIndexEntry[] = [];
  for (const e of Object.values(index.entries)) {
    if (!isObject(e) || e.type !== 'story') continue;
    if (typeof e.id !== 'string' || typeof e.name !== 'string' || typeof e.importPath !== 'string') {
      throw new Error(`Storybook index.json: a story entry has no id, name and importPath: ${JSON.stringify(e)}`);
    }
    out.push({ id: e.id, name: e.name, importPath: e.importPath, ...(typeof e.exportName === 'string' ? { exportName: e.exportName } : {}) });
  }
  return out;
}

// addon-a11y's failure message lists each violation as a quoted line, `"<axe help> (<rule id>)"`.
const VIOLATION = /^"(.+ \([a-z0-9-]+\))"$/;

/**
 * What a failed story test reports, one line each: every violation addon-a11y names (`Elements must meet minimum color
 * contrast ratio thresholds (color-contrast)`), so two violations in one story stay two findings; and, for a failure that
 * names none (the story threw), the first line of its first failure message.
 */
export function failureLines(failureMessages: string[]): string[] {
  const lines = failureMessages.flatMap((m) => m.replace(ANSI, '').split('\n').map((l) => l.trim()).filter((l) => l !== ''));
  const violations = [...new Set(lines.flatMap((l) => VIOLATION.exec(l)?.[1] ?? []))];
  if (violations.length > 0) return violations;
  const first = lines[0];
  return [first ?? 'the story test failed'];
}

/**
 * The stories Vitest's JSON report says failed, with `failureLines` of each, and the ids of every story it has a result for.
 * A story is the one named by the result's `meta.storyId`, else by the file's import path and the test's title. Throws for
 * a report it can't trust: not a Vitest JSON report, a file that failed to load (no test ran in it), or a failed test that
 * names no story of the index.
 */
export function failedStories(report: unknown, index: StoryIndexEntry[], dir: string): { failed: Map<string, string[]>; ran: Set<string> } {
  if (!isObject(report) || !Array.isArray(report.testResults)) throw new Error("not a Vitest JSON report (no 'testResults')");
  const byId = new Map(index.map((e) => [e.id, e]));
  const byPath = new Map(index.map((e) => [`${path.resolve(dir, e.importPath)}\0${e.name}`, e]));
  const failed = new Map<string, string[]>();
  const ran = new Set<string>();
  for (const file of report.testResults as unknown[]) {
    if (!isObject(file)) continue;
    const name = typeof file.name === 'string' ? file.name : '(unnamed file)';
    const assertions = Array.isArray(file.assertionResults) ? (file.assertionResults as unknown[]) : [];
    if (file.status === 'failed' && assertions.length === 0) {
      throw new Error(`${name} failed before any story test ran: ${typeof file.message === 'string' && file.message !== '' ? file.message.replace(ANSI, '').split('\n')[0] : 'no message'}`);
    }
    for (const a of assertions) {
      if (!isObject(a)) continue;
      const meta = isObject(a.meta) ? a.meta : {};
      const story = (typeof meta.storyId === 'string' ? byId.get(meta.storyId) : undefined) ??
        (typeof a.title === 'string' ? byPath.get(`${name}\0${a.title}`) : undefined);
      if (story === undefined) {
        if (a.status === 'failed') throw new Error(`Vitest reports a failed test ${JSON.stringify(a.title)} in ${name} that is no story of Storybook's index.json`);
        continue;
      }
      ran.add(story.id);
      if (a.status === 'failed') failed.set(story.id, failureLines(Array.isArray(a.failureMessages) ? (a.failureMessages as string[]) : []));
    }
  }
  return { failed, ran };
}

// ---- the run ----

const RUN_TIMEOUT_MS = 600_000; // one rendering's Vitest run
const RUN_GRACE_MS = 10_000; // Vitest closes its browser on SIGTERM; SIGKILL after this
const VITE_CONFIGS = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs', 'vite.config.cts', 'vite.config.cjs'];

const safePart = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'x';
/** A file-name-safe key for one rendering, unique through the hash of its five parts. */
function configKey(c: RenderConfig): string {
  const parts = [c.brand, c.appearance, c.direction, c.textSize, c.locale];
  return `${parts.map(safePart).join('-')}-${sha256(parts.join('\0')).slice('sha256:'.length, 'sha256:'.length + 8)}`;
}
// An absolute path as an `import` specifier: the path itself on POSIX, a file URL where a drive letter would not parse.
const specifier = (abs: string) => (path.sep === '/' ? abs : pathToFileURL(abs).href);
const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function existingFile(dir: string, names: string[]): Promise<string | null> {
  for (const name of names) {
    try {
      await readTextSafe(dir, name);
      return name;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
  }
  return null;
}

const PREVIEWS = ['preview.tsx', 'preview.ts', 'preview.jsx', 'preview.js', 'preview.mts', 'preview.mjs', 'preview.cts', 'preview.cjs'];

/**
 * Whether the project's `.storybook/preview.*` sets `parameters.a11y.test = 'error'` (`projectA11yEnforced`), with the
 * file it read. With none, addon-a11y violations never reach CI, and the Vitest run is skipped (spec §7.2).
 */
export async function previewEnforcesA11y(packageDir: string, configDir: string): Promise<{ enforced: boolean; file: string | null }> {
  const found = await existingFile(packageDir, PREVIEWS.map((n) => `${configDir}/${n}`));
  if (found === null) return { enforced: false, file: null };
  return { enforced: projectA11yEnforced(await readTextSafe(packageDir, found)), file: found };
}

/**
 * Runs Storybook's Vitest plugin once per rendering and reports, keyed by component unit id, the findings of each story it
 * covers: `web/storybook-a11y` for each violation of a story whose test failed, and `web/storybook-a11y-override` for each
 * override in its story file (the one place a `todo` or `off` leaves a trace, since addon-a11y gives CI no output then).
 * An id maps to an empty list for a story that ran clean. Throws (the caller's `web:rendered:storybook-a11y` error unit)
 * for what the run can't answer: a missing tool, a Vitest run that fails to start, times out or writes no report.
 */
export async function runStorybookA11y(
  ctx: AdapterContext<WebOptions>, configs: RenderConfig[], entries: GalleryEntry[],
): Promise<Map<string, Finding[]>> {
  const gallery = ctx.options.rendered?.gallery;
  if (gallery === undefined || gallery.kind !== 'storybook') throw new Error('the Storybook accessibility run needs a storybook gallery');
  const dir = await resolveInside(ctx.root, ctx.config.packageDir);
  const configDir = await resolveInside(dir, gallery.configDir);
  const index = storyIndex(JSON.parse(await readTextSafe(dir, `${gallery.staticDir}/index.json`)) as unknown);
  const byId = new Map(index.map((e) => [e.id, e]));
  const stories = entries.flatMap((entry) => {
    if (entry.storyId === undefined) return [];
    const story = byId.get(entry.storyId);
    if (story === undefined) throw new Error(`Storybook's index.json has no story ${entry.storyId}`);
    return [{ entry, story }];
  });
  const out = new Map<string, Finding[]>();
  if (stories.length === 0 || configs.length === 0) return out;

  const modules = {
    storybookTest: specifier(resolveFromProject(dir, '@storybook/addon-vitest/vitest-plugin')),
    playwright: specifier(resolveFromProject(dir, '@vitest/browser-playwright')),
  };
  const vitest = await binOf(dir, 'vitest');
  const viteConfig = await existingFile(dir, VITE_CONFIGS);
  const viteConfigPath = viteConfig === null ? undefined : await resolveInside(dir, viteConfig);
  const fileOf = (story: StoryIndexEntry) => toRepoPath(ctx.root, path.resolve(dir, story.importPath));

  // each story file's overrides, read once
  const overrides = new Map<string, StoryOverride[]>();
  for (const story of new Set(stories.map((s) => s.story.importPath))) {
    // Storybook writes './src/…'; the safe reader takes no '.' segment
    overrides.set(story, storyA11yOverrides(await readTextSafe(dir, path.posix.normalize(story))));
  }

  for (const config of configs) {
    const key = configKey(config);
    const configFile = `.izzy-ds/cache/web/vitest.${key}.config.mjs`;
    const reportFile = `.izzy-ds/cache/web/vitest.${key}.json`;
    await removeFileSafe(ctx.root, reportFile); // never a stale report for this run
    await writeFileSafe(ctx.root, configFile, storybookVitestConfig({
      root: dir, configDir, project: `izzy-ds-${key}`, config, viewport: viewportFor(config), modules,
      ...(viteConfigPath === undefined ? {} : { viteConfig: viteConfigPath }),
    }));
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const ran = await spawnRunner(
      [process.execPath, vitest, 'run', '--config', path.join(ctx.root, configFile), '--reporter=json', `--outputFile=${path.join(ctx.root, reportFile)}`],
      dir,
      { STORYBOOK_DISABLE_TELEMETRY: '1' },
      RUN_GRACE_MS,
      (child) => {
        timer = setTimeout(() => {
          timedOut = true;
          void terminateGroup(child, RUN_GRACE_MS);
        }, RUN_TIMEOUT_MS);
      },
    ).finally(() => clearTimeout(timer));
    const why = `Storybook's Vitest run (${renderedUnitId('web', 'x', 'y', config).slice('web:rendered:x/y@'.length)})`;
    if (timedOut) throw new Error(`${why} didn't finish in ${RUN_TIMEOUT_MS / 1000} s`);
    if (ran.code !== 0 && ran.code !== 1) {
      throw new Error(`${why} exited with ${ran.code ?? 'a signal'}${tail(ran.stderr || ran.stdout, 8) === '' ? '' : `: ${tail(ran.stderr || ran.stdout, 8)}`}`);
    }
    let report: unknown;
    try {
      report = JSON.parse(await readTextSafe(ctx.root, reportFile));
    } catch (err) {
      throw new Error(`${why} wrote no readable report${tail(ran.stderr || ran.stdout, 6) === '' ? '' : `: ${tail(ran.stderr || ran.stdout, 6)}`} (${errorText(err)})`, { cause: err });
    }
    let result: ReturnType<typeof failedStories>;
    try {
      result = failedStories(report, index, dir);
    } catch (err) {
      throw new Error(`${why}: ${errorText(err)}`, { cause: err });
    }

    for (const { entry, story } of stories) {
      if (!result.ran.has(story.id)) throw new Error(`${why} has no result for story ${story.id}`);
      const render = (check?: string): NonNullable<Finding['render']> => ({ component: entry.component, state: entry.state, config, ...(check === undefined ? {} : { check }) });
      const findings: Finding[] = [];
      for (const line of result.failed.get(story.id) ?? []) {
        findings.push({
          rule: 'web/storybook-a11y', scope: 'web', stage: 'rendered', file: fileOf(story), snippet: line, render: render(),
          message: `addon-a11y reports a violation in this story, with parameters.a11y.test set to 'error': ${line}`,
        });
      }
      for (const o of overrides.get(story.importPath) ?? []) {
        if (o.exportName !== undefined && o.exportName !== story.exportName) continue;
        findings.push({
          rule: 'web/storybook-a11y-override', scope: 'web', stage: 'rendered', file: fileOf(story), line: o.line, snippet: o.text, render: render(),
          message: `${o.marker}: this override keeps addon-a11y's violations out of CI, so it needs a reason (a \`// izzy-ds: <reason>\` comment on this line or the line above)`,
          suppression: { marker: o.marker, ...(o.reason === undefined ? {} : { reason: o.reason }) },
        });
      }
      out.set(renderedUnitId('web', entry.component, entry.state, config), findings);
    }
  }
  return out;
}
