// The web install steps (Plan 4 Task 15): what `izzy-ds init` (and adopt) plans for a web project in config.packageDir.
// Pure: it reads the project and the kit's templates, and never writes; Plan 3 applies the steps. In order:
//   1. the tools a check of this project drives, at compat.json versions: an edit of package.json pinning them as dev
//      dependencies, then the package manager's plain install, as the wire installs izzy-ds (wire/deps.ts). Never
//      izzy-ds itself: the wire pins it.
//   2. the kit files (kitWebFiles): the Playwright runner's two files at the repo root, the editor configs and the
//      Storybook decorator under packageDir.
//   3. the project's stylelint.config.mjs, which re-exports the kit's editor config (a collision if one exists).
//   4. the states route when there is no Storybook: Astro's route and index (a React/Vite app gets none).
//   5. the pseudo-locale catalogs for the config with step 6's patch, and Astro's locales extended behind IZZY_DS_PSEUDO.
//   6. set-platform-config for web: options (i18n catalogs, rendered) and galleries. When the options hold no rendered
//      options (nothing to render component states with), the step also reports the one unit that can't run (UncoveredUnit).
//   7. the web CI workflow (renderWebWorkflow).
import path from 'node:path';
import { stringify } from 'yaml';
import { loadCompat } from '../../core/compat.js';
import type { Config } from '../../core/config.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { InstallContext, InstallGap, PackageManager, PlanStep, UncoveredUnit } from '../../core/seams.js';
import { ACTION_PINS } from '../../lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../lifecycle/ci/workflow.js';
import { devDependencyPinsStep, installStep } from '../../lifecycle/wire/deps.js';
import { shellWord } from '../../lifecycle/shell.js';
import { kitWebFiles } from './kit-files.js';
import { decoratorRegistration } from './storybook-registration.js';
import { pseudoLocaleOf, webOptionsSchema, type CatalogSpec, type RenderedOptions } from './options.js';
import { findWebPackageDirs, kindsOf, MARKUP_EXT, readWebProject, type WebProject } from './project.js';
import { gapPlace, lookedElsewhere } from '../../check/gaps.js';
import { withHint } from '../../check/hints.js';
import { couldEndWith, walkRepo, type RepoGap } from '../../core/glob.js';
import { byCodePoint } from '../../core/order.js';
import { pseudoFiles } from './pseudo/catalogs.js';
import { RENDERED_SETUP_UNIT } from './rendered/run-rendered.js';
import { LOOPBACK } from './rendered/server.js';
import { binOf, requiredTools, ToolMissingError, ToolRefusedError } from './tools.js';
import { parseScript, type Node } from './source/templates/jsx.js';
import { packageRoot } from '../../core/package-root.js';

export const WEB_WORKFLOW_PATH = '.github/workflows/izzy-ds-web.yml';
const TIER = "${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}";

/** Which gallery a project gets: Storybook's, the Astro states route, the React/Vite states entry, or none. */
export type WebGalleryKind = { kind: 'storybook'; configDir: string } | { kind: 'astro' } | { kind: 'vite' } | { kind: 'none' };

/**
 * The project's gallery globs, joined onto packageDir. Each kind lists its per-component files with `<component>` and
 * its own machinery as shared globs (no placeholder), so editing the machinery re-renders every web component.
 */
export function webGalleries(g: WebGalleryKind, packageDir: string): string[] {
  const at = (p: string) => (packageDir === '.' ? p : path.posix.join(packageDir, p));
  switch (g.kind) {
    case 'storybook':
      return [at('src/**/<component>.stories.{ts,tsx,js,jsx}'), `${at(g.configDir)}/**`];
    case 'astro':
      return [at('src/izzy-ds/gallery/<component>.*'), at('src/pages/**/izzy-ds/states/**')];
    case 'vite': // no states route the rendered stage can read: nothing to list (the rendered not-run unit says so)
    case 'none':
      return [];
  }
}

// The framework CLIs the rendered commands run with node (cwd = packageDir), so no shell and no .bin shim is involved:
// each package's `bin` entry, from wherever the project resolves the package (packageDir's node_modules, or a
// workspace root's when it is hoisted: issue #31). Before the package is installed, the path it gets in packageDir.
// astro 7.4.2: { astro: './bin/astro.mjs' }; storybook 10.6.4: { storybook: './dist/bin/dispatcher.js' }.
const CLIS = {
  astro: { pkg: 'astro', bin: 'astro', local: 'node_modules/astro/bin/astro.mjs' },
  storybook: { pkg: 'storybook', bin: 'storybook', local: 'node_modules/storybook/dist/bin/dispatcher.js' },
} as const;
const ASTRO_PORT = 4329;

async function cliOf(project: WebProject, cli: (typeof CLIS)[keyof typeof CLIS]): Promise<string[]> {
  let file: string;
  try {
    // binOf, the one bin rule: its package's own bin field, its real path inside the package, under the project's bound
    // (PR #47 review W14); a refused bin is the install's error, never recorded
    file = await binOf(project.dir, cli.pkg, cli.bin, project.root);
  } catch (err) {
    if (err instanceof ToolMissingError && !(err instanceof ToolRefusedError)) return ['node', cli.local]; // not installed yet
    throw err;
  }
  return ['node', path.relative(project.dir, file).split(path.sep).join('/')];
}

async function renderedFor(g: WebGalleryKind, project: WebProject): Promise<RenderedOptions | null> {
  if (g.kind === 'astro') {
    const astro = await cliOf(project, CLIS.astro);
    return {
      build: [...astro, 'build'],
      // one address for both (LOOPBACK, never localhost: the server and Node's client can resolve it apart)
      serve: [...astro, 'preview', '--host', LOOPBACK, '--port', String(ASTRO_PORT)],
      baseUrl: `http://${LOOPBACK}:${ASTRO_PORT}`,
      startTimeoutMs: 120000,
      gallery: {
        kind: 'states-route',
        index: '/izzy-ds/states/index.json',
        page: '/{locale}/izzy-ds/states/{component}/{state}/?brand={brand}&theme={appearance}&dir={direction}',
      },
      routes: [],
    };
  }
  if (g.kind === 'storybook') {
    return {
      build: [...(await cliOf(project, CLIS.storybook)), 'build', '--test'],
      serve: null,
      baseUrl: null,
      startTimeoutMs: 120000,
      gallery: { kind: 'storybook', configDir: g.configDir, staticDir: 'storybook-static' },
      routes: [],
    };
  }
  // A React/Vite app without Storybook gets no states files and no rendered options: the rendered stage needs a JSON
  // states index that a Vite build can't serve. Its source checks run; the rendered ones need Storybook or the
  // developer's own platforms.web.options.rendered (web:rendered:setup says so).
  return null;
}

/**
 * What setup is told when a web app has nothing to render component states with: no Storybook, no states route and no
 * rendered options of its own. The rendered stage then has one not-run unit, and setup gives the platform a gap for it
 * instead of leaving a check blocked: `init` sets it up at baseline, `adopt` keeps observe, and `adopt --baseline`
 * keeps the gap (issue #97 finding 4). The reason, stored in the config, names the command that set the project up.
 */
function nothingToRender(ctx: Pick<InstallContext, 'mode' | 'config'>): UncoveredUnit {
  const cannot = 'no Storybook and no platforms.web.options.rendered, so this app has nothing to render component states with; the rendered checks cannot run. ';
  const raise =
    'run the check subcommand over the whole repository and plan the raise with the adopt subcommand ' +
    '(--level web=strict --reason "<who>: <why>"); applying that plan removes this gap and sets platforms.web.level to "strict"';
  const setUp = ctx.config.role === 'consumer' ? '--home' : '--import';
  return {
    unit: RENDERED_SETUP_UNIT,
    reason:
      ctx.mode === 'init'
        ? `${cannot}init set web up at baseline for it. The way up: add Storybook (or write your own platforms.web.options.rendered), run the init subcommand again ` +
          `with --scaffold and the flags you gave it, apply its plan, then ${raise}`
        : `${cannot}adopt set web up with this gap, which its baseline keeps. The way up: add Storybook (or write your own platforms.web.options.rendered), ` +
          `run the adopt subcommand again with ${setUp} and the flags you gave it, apply its plan, then, once web is at level baseline, ${raise}`,
    note:
      'Rendered checks are not covered. This app has no Storybook and no platforms.web.options.rendered, so it has nothing to render component states with. ' +
      "The source checks run (stylelint, impeccable and, where the project has it, ESLint); nothing is rendered in a browser: no axe, no screenshots, no pseudo-locale pass. " +
      'To cover the rendered checks, add Storybook (install it in this package, with its .storybook folder), or write platforms.web.options.rendered in .izzy-ds/config.json ' +
      'yourself (a build, a server and a gallery of component states). Setting the project up again then writes ' +
      "Storybook's rendered options and the izzy-ds Storybook decorator, and installs the tools the rendered checks drive.",
      // setup adds the sentences that name init --scaffold, the check and the raise, with the launcher the reader has (reviews 1 B12, 2 C08)
  };
}

async function readMaybe(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw e;
  }
}

async function galleryKind(root: string, packageDir: string, project: WebProject): Promise<WebGalleryKind> {
  if (project.storybook !== null) return { kind: 'storybook', configDir: '.storybook' };
  if (project.frameworks.includes('astro')) return { kind: 'astro' };
  if (project.frameworks.includes('react')) {
    const pkg = JSON.parse((await readMaybe(root, path.posix.join(packageDir, 'package.json'))) ?? '{}') as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    if (Object.hasOwn(pkg.dependencies ?? {}, 'vite') || Object.hasOwn(pkg.devDependencies ?? {}, 'vite')) return { kind: 'vite' };
  }
  return { kind: 'none' };
}

const ASTRO_CONFIGS = ['astro.config.mjs', 'astro.config.js', 'astro.config.ts', 'astro.config.mts', 'astro.config.cjs', 'astro.config.cts'];

// What astro.config's default export says about i18n.locales, read by structure (oxc), never by searching the text: an
// integration's own `locales` option or a comment is not Astro's (PR #29 review F08).
type AstroLocales =
  | { kind: 'no-i18n' } // the config object has no i18n property and no spread that could carry one
  | { kind: 'found'; prop: Node; value: Node } // the i18n.locales property and its value
  | { kind: 'unknown' }; // anything izzy-ds can't read safely: the file stays as it is

const unwrapExpr = (n: Node | null | undefined): Node | null => {
  let x = n ?? null;
  while (x !== null && (x.type === 'TSSatisfiesExpression' || x.type === 'TSAsExpression' || x.type === 'ParenthesizedExpression' || x.type === 'TSNonNullExpression')) x = x.expression as Node;
  return x;
};
const keyName = (p: Node): string | null =>
  p.computed === true ? null : p.key?.type === 'Identifier' ? (p.key.name as string) : p.key?.type === 'Literal' && typeof p.key.value === 'string' ? (p.key.value as string) : null;

/** The property `name` of an object literal: absent, the one plain property of that name, or unknown (a spread, a repeat, a method). */
function propertyOf(obj: Node, name: string): Node | 'absent' | 'unknown' {
  const props = obj.properties as Node[];
  const named = props.filter((p) => p.type === 'Property' && keyName(p) === name);
  if (named.length > 1 || props.some((p) => p.type !== 'Property' || (p.computed === true && keyName(p) === null))) return 'unknown';
  if (named.length === 0) return 'absent';
  const p = named[0]!;
  return p.kind === 'init' && p.method !== true ? p : 'unknown';
}

function astroLocalesOf(text: string, name: string): AstroLocales {
  let program: Node;
  try {
    const ts = /\.[cm]?ts$/.test(name);
    program = parseScript(text, ts ? 'ts' : 'js', /\.c[jt]s$/.test(name) ? 'commonjs' : 'module').program;
  } catch {
    return { kind: 'unknown' };
  }
  const body = program.body as Node[];
  // a top-level `const x = …`, the one place an identifier the config names is resolved
  const constInit = (id: string): Node | null => {
    for (const s of body) {
      if (s.type !== 'VariableDeclaration' || s.kind !== 'const') continue;
      for (const d of s.declarations as Node[]) if (d.id?.type === 'Identifier' && d.id.name === id) return d.init as Node | null;
    }
    return null;
  };
  const objectOf = (n: Node | null | undefined): Node | null => {
    let x = unwrapExpr(n);
    if (x?.type === 'Identifier') x = unwrapExpr(constInit(x.name as string));
    if (x?.type === 'CallExpression' && (x.arguments as Node[]).length === 1) x = unwrapExpr((x.arguments as Node[])[0]); // defineConfig({ … })
    if (x?.type === 'Identifier') x = unwrapExpr(constInit(x.name as string));
    return x?.type === 'ObjectExpression' ? x : null;
  };
  let exported: Node | null = null;
  for (const s of body) {
    if (s.type === 'ExportDefaultDeclaration') exported = s.declaration as Node;
    const e = s.type === 'ExpressionStatement' ? (s.expression as Node) : null;
    if (e?.type === 'AssignmentExpression' && e.left?.type === 'MemberExpression' && e.left.object?.name === 'module' && e.left.property?.name === 'exports') exported = e.right as Node;
  }
  const config = objectOf(exported);
  if (config === null) return { kind: 'unknown' };
  const i18n = propertyOf(config, 'i18n');
  if (i18n === 'absent') return { kind: 'no-i18n' };
  if (i18n === 'unknown') return { kind: 'unknown' };
  const i18nObject = objectOf(i18n.value as Node);
  if (i18nObject === null || unwrapExpr(i18n.value as Node)?.type === 'CallExpression') return { kind: 'unknown' };
  const locales = propertyOf(i18nObject, 'locales');
  if (locales === 'absent' || locales === 'unknown') return { kind: 'unknown' };
  return { kind: 'found', prop: locales, value: locales.value as Node };
}

// A literal locales entry: a string, or an object of literals ({ path, codes: [...] }), with no spread, hole, identifier
// or call anywhere, so izzy-ds can see every locale it lists.
function isLiteralTree(n: Node | null): boolean {
  const x = unwrapExpr(n);
  if (x === null) return false;
  if (x.type === 'Literal') return typeof x.value === 'string';
  if (x.type === 'TemplateLiteral') return (x.expressions as Node[]).length === 0;
  if (x.type === 'ArrayExpression') return (x.elements as (Node | null)[]).every((e) => e !== null && e.type !== 'SpreadElement' && isLiteralTree(e));
  if (x.type === 'ObjectExpression') return (x.properties as Node[]).every((p) => p.type === 'Property' && p.kind === 'init' && p.method !== true && p.shorthand !== true && keyName(p) !== null && isLiteralTree(p.value as Node));
  return false;
}
// Every string a literal tree holds (a locale code, a path, a code in `codes`).
function literalStrings(n: Node): string[] {
  const x = unwrapExpr(n)!;
  if (x.type === 'Literal') return [x.value as string];
  if (x.type === 'TemplateLiteral') return [((x.quasis as Node[])[0]!.value as { cooked: string }).cooked];
  if (x.type === 'ArrayExpression') return (x.elements as Node[]).flatMap(literalStrings);
  return (x.properties as Node[]).flatMap((p) => literalStrings(p.value as Node));
}

/**
 * The pseudo-locale in astro.config's i18n.locales, behind IZZY_DS_PSEUDO=1 (the rendered stage sets it for its build):
 * an integrate step on the property only when its value is a literal array (the entry appended); nothing when the
 * config has no i18n block (the states route then uses the scaffold's locales), when the property already adds it (a
 * re-run) or the literal already lists it. Any other value (a shorthand property, an identifier, a call, an array with a
 * spread or a non-literal element) may already add the pseudo-locale where it is built, so the file is left as it is
 * and the developer gets the exact change to make, with its line (example finding: an imported `locales` that adds
 * en-XA itself was spread and given en-XA again). So is a property izzy-ds can't find or edit safely.
 */
async function astroLocalesStep(root: string, packageDir: string, pseudo: string): Promise<{ step: PlanStep } | { next: string } | null> {
  if (!/^[A-Za-z0-9-]+$/.test(pseudo)) return null;
  const addition = `...(process.env.IZZY_DS_PSEUDO === '1' ? ['${pseudo}'] : [])`;
  const loads = `The rendered stage builds with IZZY_DS_PSEUDO=1 and loads its pages under /${pseudo}/.`;
  for (const name of ASTRO_CONFIGS) {
    const rel = packageDir === '.' ? name : path.posix.join(packageDir, name);
    const before = await readMaybe(root, rel);
    if (before === null) continue;
    const manual = {
      next:
        `Add the pseudo-locale ${pseudo} to i18n.locales in ${rel} when IZZY_DS_PSEUDO is '1' (izzy-ds could not find that property safely to edit it): ` +
        `for a literal array, append ${addition}. ${loads}`,
    };
    const found = astroLocalesOf(before, name);
    if (found.kind === 'no-i18n') return null;
    if (found.kind === 'unknown') return manual;
    const { prop, value } = found;
    const valueText = before.slice(value.start, value.end);
    if (valueText.includes('IZZY_DS_PSEUDO')) return null; // a re-run
    const array = unwrapExpr(value);
    if (array?.type === 'ArrayExpression' && (array.elements as (Node | null)[]).some((e) => e === null)) return manual; // a hole: appending after it would move it
    if (prop.shorthand === true || array?.type !== 'ArrayExpression' || !isLiteralTree(array)) {
      const line = before.slice(0, prop.start).split('\n').length;
      const shown = valueText.includes('\n') || valueText.length > 80 ? 'its current value' : valueText;
      const change =
        array?.type === 'ArrayExpression' && prop.shorthand !== true
          ? `append ${addition} to that array, or add ${pseudo} where its other values are built`
          : `write the property as \`locales: [...${shown === valueText ? valueText : '<its current value>'}, ${addition}]\`, or add ${pseudo} where that value is built`;
      return {
        next:
          `In ${rel}, line ${line}: i18n.locales is ${shown}, not a literal array, so izzy-ds left it as it is (it can't tell whether that value already lists ${pseudo}). ` +
          `If it doesn't, ${change}, behind the same IZZY_DS_PSEUDO check; if it already does, change nothing, since adding it again lists ${pseudo} twice. ${loads}`,
      };
    }
    if (literalStrings(array).includes(pseudo)) return null; // the project lists it already
    const elements = array.elements as Node[];
    const at = elements.length === 0 ? array.start + 1 : elements.at(-1)!.end;
    const after = before.slice(0, at) + (elements.length === 0 ? '' : ', ') + addition + before.slice(at);
    return { step: { kind: 'integrate', path: rel, before, after, description: `Add the pseudo-locale ${pseudo} to i18n.locales in ${rel} when IZZY_DS_PSEUDO=1 (the rendered stage's build)` } };
  }
  return null;
}

/** The web install steps for `ctx.config.packageDir` (see the header). Reads, never writes. */
export async function webInstallSteps(ctx: InstallContext): Promise<PlanStep[]> {
  const { root, config } = ctx;
  const packageDir = config.packageDir;
  const at = (p: string) => (packageDir === '.' ? p : path.posix.join(packageDir, p));
  const web = config.platforms.web;
  const compat = await loadCompat();
  const project = await readWebProject(root, packageDir);
  // PR #29 review F13: the package classified here and the ones detection found (findWebPackageDirs, which put web in
  // the plan) must agree. A packageDir with no web framework while an app is elsewhere is refused, never installed as a
  // source-only app with a rendered gap.
  // So is the default packageDir where that search found none and could not look everywhere (issue #253). One that was named
  // is taken, and what could not be looked in is said.
  let unsearched: RepoGap[] = [];
  if (project.frameworks.length === 0) {
    const { dirs, gaps } = await findWebPackageDirs(root);
    unsearched = gaps;
    const apps = dirs.filter((d) => d !== packageDir);
    if (apps.length > 0) {
      throw new Error(
        `packageDir ${JSON.stringify(packageDir)} has no web framework in its package.json, but ${apps.join(', ')} ${apps.length === 1 ? 'has' : 'have'} one${lookedElsewhere(gaps)}; ` +
          `run init with --package-dir ${apps[0]} (on a re-run, set packageDir in .izzy-ds/config.json), so the tools and izzy-ds install where the app is`,
      );
    }
    if (gaps.length > 0 && ctx.packageDirDefaulted === true) {
      throw new Error(
        withHint(`packageDir "." has no web framework in its package.json, no other package with one was found${lookedElsewhere(gaps)}`,
          "then run this again, or name the app's folder with --package-dir (--package-dir . for the one in the repository root)"),
      );
    }
  }
  const gallery = await galleryKind(root, packageDir, project);
  const rendered = await renderedFor(gallery, project);

  // 6 first: the patch's options, which the pseudo-locale files read. A re-run keeps what the config already says.
  const existing = (web?.options ?? {}) as Record<string, unknown>;
  const current = webOptionsSchema.parse(existing);
  const catalogs: CatalogSpec[] = [];
  if (current.i18n.catalogs.length === 0 && (await readMaybe(root, at(`src/i18n/${config.sourceLocale}.json`))) !== null) {
    catalogs.push({ path: 'src/i18n/{locale}.json', keep: [] });
  }
  const options: Record<string, unknown> = {
    ...existing,
    ...(catalogs.length > 0 ? { i18n: { ...((existing.i18n as object | undefined) ?? {}), catalogs } } : {}),
    ...(current.rendered === null && rendered !== null ? { rendered } : {}),
  };
  const galleries = [...new Set([...(web?.galleries ?? []), ...webGalleries(gallery, packageDir)])];
  const patch = { options, galleries };
  const withPatch: Config = { ...config, platforms: { ...config.platforms, web: { ...(web ?? emptyWeb()), ...patch } } };
  const parsed = webOptionsSchema.parse(options);

  const steps: PlanStep[] = [];
  // 2. the kit files; 3. the project's stylelint config
  for (const f of kitWebFiles(project, packageDir)) steps.push({ kind: 'create', path: f.path, contents: f.contents, owner: 'kit' });
  steps.push({ kind: 'create', path: at('stylelint.config.mjs'), contents: "export { default } from './izzy-ds.stylelint.config.mjs';\n", owner: 'project' });

  // 4. the states route
  if (gallery.kind === 'astro') {
    steps.push({ kind: 'create', path: at('src/pages/[locale]/izzy-ds/states/[component]/[state].astro'), contents: statesPage(await template('astro/states-page.astro'), config.locales, pseudoLocaleOf(parsed, config)), owner: 'kit' });
    steps.push({ kind: 'create', path: at('src/pages/izzy-ds/states/index.json.ts'), contents: await template('astro/states-index.ts'), owner: 'kit' });
  }

  // 5. the pseudo-locale
  for (const f of await pseudoFiles(root, withPatch)) {
    // pseudoFiles writes JSON text (JSON.stringify), so contents is always a string here
    const contents = typeof f.contents === 'string' ? f.contents : new TextDecoder('utf-8', { fatal: true }).decode(f.contents);
    steps.push({ kind: 'create', path: f.path, contents, owner: 'generated' });
  }
  // 1. the tools, at compat.json versions, first in the plan
  // Chosen for the project as the plan leaves it (issue #31): the files on disk under the source globs, and the ones
  // this plan creates there (steps 2-5, and the plan's other steps in ctx.plannedFiles), so a first states page is
  // markup the tools must lint.
  const sourceGlobs = web?.source ?? [];
  const planned = [...steps.flatMap((s) => (s.kind === 'create' ? [s.path] : [])), ...ctx.plannedFiles.keys()];
  // One walk for each kind of file that needs a tool of its own: it finds the kind, or its gaps say that one may be missing
  // (issue #121), so both come from the same look at the disk.
  const look = async (exts: Iterable<string>, takes: (file: string) => boolean): Promise<{ has: boolean; unread: RepoGap[] }> => {
    const globs = sourceGlobs.filter((g) => [...exts].some((ext) => couldEndWith(g, ext)));
    const { files, gaps } = await walkRepo(root, globs, [], { keep: takes });
    const has = files.length > 0 || planned.some((f) => takes(f) && globs.some((g) => path.posix.matchesGlob(f, g)));
    return { has, unread: has ? [] : gaps };
  };
  const css = (ext: string) => (file: string) => file.endsWith(ext) && kindsOf([file]).css.length > 0;
  const [markup, scss, less] = await Promise.all([
    look(MARKUP_EXT, (file) => kindsOf([file]).markup.length > 0),
    look(['.scss'], css('.scss')),
    look(['.less'], css('.less')),
  ]);
  const tools = requiredTools(project, {
    markup: markup.has,
    scss: scss.has,
    less: less.has,
    rendered: parsed.rendered !== null,
    storybook: parsed.rendered?.gallery.kind === 'storybook',
  });
  const pins = tools.map((name): [string, string] => {
    const version = compat.tools[name];
    if (version === undefined) throw new Error(`compat.json has no version for ${name}`);
    return [name, version];
  });
  // PR #29 review F01, F14: the wire's model (src/lifecycle/wire/deps.ts), not a package-manager command that edits the
  // manifest unplanned: a planned edit of package.json pinning the tools (in the plan's base, its diff and the
  // rollback's copies), then the plain install, which rewrites only the lockfile the plan names and needs no
  // workspace-root flag (`yarn add` at a Yarn Classic workspace root exits 1 without -W).
  const manifest = at('package.json');
  const pkgJson = ctx.plannedFiles.get(manifest) ?? (await readMaybe(root, manifest));
  if (pkgJson === null || pkgJson === undefined) throw new Error(`${manifest} is missing; the web tools install as pinned dev dependencies, so create it first`);
  const pinStep = devDependencyPinsStep(pkgJson, pins, packageDir);
  if (!('kind' in pinStep)) throw new Error(pinStep.reason);
  steps.unshift(pinStep, { ...installStep(ctx.packageManager, packageDir), description: `Install the tools izzy-ds drives for this web project, at the versions it supports: ${pins.map(([n, v]) => `${n}@${v}`).join(', ')}` });

  const unpinned = [...new Map([markup, scss, less].flatMap((k) => k.unread).map((g) => [g.path, g])).values()].sort((a, b) => byCodePoint(a.path, b.path));
  const tookPackageDir = (place: string) => `izzy-ds could not look for a web app ${place} and took packageDir ${JSON.stringify(packageDir)}, which has no web framework in its package.json`;
  const unread: InstallGap[] = [
    ...unsearched.map((gap) => ({
      gap,
      so: tookPackageDir(gapPlace(gap)),
      soOfSeveral: tookPackageDir(gapPlace(gap, true)),
      if: { there: 'the app', then: 'set packageDir to its folder (init --package-dir, or .izzy-ds/config.json on a re-run)' },
    })),
    ...unpinned.map((gap) => ({ gap, so: 'a tool that izzy-ds needs to check it may not be pinned', tells: 'the next check names any tool that is missing' })),
  ];
  const next: string[] = [];
  if (gallery.kind === 'storybook' && !(await previewImportsDecorator(root, at(gallery.configDir)))) next.push(registrationNext(at(gallery.configDir)));
  if (gallery.kind === 'astro' && parsed.i18n.catalogs.length > 0) {
    const locales = await astroLocalesStep(root, packageDir, pseudoLocaleOf(parsed, config));
    if (locales !== null && 'step' in locales) steps.push(locales.step);
    else if (locales !== null) next.push(locales.next);
  }

  // 6. the config patch; 7. the web CI job
  steps.push({ kind: 'set-platform-config', platform: 'web', patch, ...(parsed.rendered === null ? { uncovered: [nothingToRender(ctx)] } : {}), ...(unread.length > 0 ? { unread } : {}), ...(next.length > 0 ? { next } : {}) });
  const image = compat.tools['playwright-image'];
  if (image === undefined) throw new Error('compat.json has no playwright-image');
  steps.push({ kind: 'create', path: WEB_WORKFLOW_PATH, contents: renderWebWorkflow(ctx.packageManager, packageDir, image), owner: 'kit' });

  for (const s of steps) if ('path' in s && !isRepoPath(s.path)) throw new Error(`web install path ${s.path} is not repo-relative POSIX`);
  return steps;
}

const PREVIEWS = ['preview.ts', 'preview.tsx', 'preview.js', 'preview.jsx', 'preview.mts', 'preview.mjs'];
// an import of the kit's decorator, './izzy-ds.decorator' with or without its extension
const DECORATOR_IMPORT = /\bfrom\s*['"]\.\/izzy-ds\.decorator(?:\.tsx|\.jsx?)?['"]/;

/**
 * Whether the project's Storybook preview imports the kit's decorator (F06). init copies the decorator but never edits a
 * preview: it is the project's own code, in any of Storybook's shapes (an object, definePreview, a re-export), so the
 * registration is the developer's next step. A preview that imports it but leaves it out of `decorators` is caught when
 * the stories render: the rendered suite never checks a page that isn't in its unit's configuration.
 */
async function previewImportsDecorator(root: string, configDir: string): Promise<boolean> {
  for (const name of PREVIEWS) {
    const text = await readMaybe(root, path.posix.join(configDir, name));
    if (text !== null) return DECORATOR_IMPORT.test(text);
  }
  return false;
}
const registrationNext = (configDir: string) =>
  `In Storybook, ${decoratorRegistration(configDir)}. Until it is registered, the rendered checks report each story's unit as an error: ` +
  "a story Storybook didn't put in the brand, appearance, direction and language a unit asks for is never checked under that unit's name.";

/** The states route with the scaffold's locales and pseudo-locale filled in: the ones it uses when Astro has no i18n block (F07). */
function statesPage(text: string, locales: string[], pseudo: string): string {
  const LOCALES = '/* izzy-ds:locales */ []';
  const PSEUDO = "/* izzy-ds:pseudo */ ''";
  if (text.split(LOCALES).length !== 2 || text.split(PSEUDO).length !== 2) throw new Error('templates/web/astro/states-page.astro has lost its izzy-ds:locales or izzy-ds:pseudo line');
  return text
    .replace(LOCALES, () => `/* izzy-ds:locales */ ${JSON.stringify(locales.filter((l) => l !== pseudo))}`)
    .replace(PSEUDO, () => `/* izzy-ds:pseudo */ ${JSON.stringify(pseudo)}`);
}

const emptyWeb = () => ({ level: 'strict' as const, gaps: [], source: [], generated: [], components: [], galleries: [], translations: [], globalStyles: [] });
const template = (name: string) => readTextSafe(packageRoot(), `templates/web/${name}`);

/**
 * The web CI workflow: `izzy-ds check --platform web` in the pinned Playwright image, on pull requests (tier pr) and on
 * main and the schedule (tier nightly), after Plan 3's install steps for the project's own package manager.
 */
export function renderWebWorkflow(pm: PackageManager, packageDir: string, playwrightImage: string): string {
  const install = ciInstallSteps(pm, packageDir); // checks packageDir as the core workflow does
  const cli = shellWord(packageDir === '.' ? './node_modules/.bin/izzy-ds' : `${packageDir}/node_modules/.bin/izzy-ds`);
  const workflow = {
    name: 'izzy-ds-web',
    on: { pull_request: null, push: { branches: ['main'] }, schedule: [{ cron: '41 3 * * *' }] },
    permissions: { contents: 'read' },
    concurrency: { group: 'izzy-ds-web-${{ github.ref }}', 'cancel-in-progress': true },
    jobs: {
      web: {
        'runs-on': 'ubuntu-24.04',
        container: playwrightImage,
        'timeout-minutes': 30,
        steps: [
          { uses: ACTION_PINS.checkout.uses, with: { 'persist-credentials': false } },
          ...install,
          // the container's user doesn't own the checkout, so git refuses it as of dubious ownership, and the web tool
          // check, which asks git what the repo tracks, refuses every tool: GitHub's standard step for container jobs
          { run: 'git config --global --add safe.directory "$GITHUB_WORKSPACE"' },
          { run: `${cli} check --platform web --tier ${TIER}` },
        ],
      },
    },
  };
  let text = stringify(workflow, { lineWidth: 0 });
  for (const pin of Object.values(ACTION_PINS)) text = text.replaceAll(`uses: ${pin.uses}\n`, `uses: ${pin.uses} # ${pin.tag}\n`);
  return text;
}
