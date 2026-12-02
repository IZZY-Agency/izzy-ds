// The web install steps (Plan 4 Task 15): what `izzy-ds init` (and adopt) plans for a web project in config.packageDir.
// Pure: it reads the project and the kit's templates, and never writes; Plan 3 applies the steps. In order:
//   1. the exact-version dev install of the tools a check of this project drives (compat.json versions), in the
//      package-manager form Plan 3's run allowlist accepts (PM_COMMANDS). Never izzy-ds itself: Plan 3 installs it.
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
import type { InstallContext, PackageManager, PlanStep, UncoveredUnit } from '../../core/seams.js';
import { ACTION_PINS } from '../../lifecycle/ci/pins.js';
import { ciInstallSteps } from '../../lifecycle/ci/workflow.js';
import { PM_COMMANDS } from '../../lifecycle/plan/run.js';
import { shellWord } from '../../lifecycle/shell.js';
import { kitWebFiles } from './kit-files.js';
import { pseudoLocaleOf, webOptionsSchema, type CatalogSpec, type RenderedOptions } from './options.js';
import { fileKinds, readWebProject, type WebProject } from './project.js';
import { pseudoFiles } from './pseudo/catalogs.js';
import { RENDERED_SETUP_UNIT } from './rendered/run-rendered.js';
import { LOOPBACK } from './rendered/server.js';
import { requiredTools } from './tools.js';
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

// Astro's CLI as its package.json `bin` field names it (astro 7.4.2: { astro: './bin/astro.mjs' }), run with node, so
// no shell and no .bin shim is involved; cwd is packageDir.
const ASTRO = ['node', 'node_modules/astro/bin/astro.mjs'];
const ASTRO_PORT = 4329;
// Storybook's CLI as its `bin` field names it (storybook 10.6.4: ./dist/bin/dispatcher.js), as test/fixtures/web-react.
const STORYBOOK = ['node', 'node_modules/storybook/dist/bin/dispatcher.js'];

function renderedFor(g: WebGalleryKind): RenderedOptions | null {
  if (g.kind === 'astro') {
    return {
      build: [...ASTRO, 'build'],
      // one address for both (LOOPBACK, never localhost: the server and Node's client can resolve it apart)
      serve: [...ASTRO, 'preview', '--host', LOOPBACK, '--port', String(ASTRO_PORT)],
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
      build: [...STORYBOOK, 'build', '--test'],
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
 * What `init` tells setup when a web app has nothing to render component states with: no Storybook, no states route
 * and no rendered options of its own. The rendered stage then has one not-run unit, and setup sets the platform up at
 * the level that can meet it (baseline, this unit as a gap) instead of leaving a first `check` blocked.
 */
function nothingToRender(): UncoveredUnit {
  return {
    unit: RENDERED_SETUP_UNIT,
    reason:
      'no Storybook and no platforms.web.options.rendered, so this app has nothing to render component states with; the rendered checks cannot run. ' +
      'init set web up at baseline for it: once Storybook or your own rendered options exist, remove this gap and set platforms.web.level to "strict"',
    note:
      'Rendered checks are not covered. This app has no Storybook and no platforms.web.options.rendered, so it has nothing to render component states with. ' +
      "The source checks run (stylelint, impeccable and, where the project has it, ESLint); nothing is rendered in a browser: no axe, no screenshots, no pseudo-locale pass. " +
      'To cover the rendered checks, add Storybook, or write platforms.web.options.rendered in .izzy-ds/config.json (a build, a server and a gallery of component states); ' +
      'then remove this gap from platforms.web.gaps and set platforms.web.level to "strict".',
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

/**
 * The integrate step that appends the pseudo-locale to astro.config's literal `i18n.locales` array, behind
 * IZZY_DS_PSEUDO=1 (the rendered stage sets it for its build). Null when there is no literal array to extend, or when
 * the config already names IZZY_DS_PSEUDO (a re-run).
 */
async function astroLocalesStep(root: string, packageDir: string, pseudo: string): Promise<PlanStep | null> {
  if (!/^[A-Za-z0-9-]+$/.test(pseudo)) return null;
  for (const name of ASTRO_CONFIGS) {
    const rel = packageDir === '.' ? name : path.posix.join(packageDir, name);
    const before = await readMaybe(root, rel);
    if (before === null) continue;
    if (before.includes('IZZY_DS_PSEUDO')) return null;
    const i18n = /\bi18n\s*:\s*\{/.exec(before);
    if (i18n === null) return null;
    const locales = /\blocales\s*:\s*\[([^[\]]*)\]/.exec(before.slice(i18n.index));
    if (locales === null) return null;
    const inner = locales[1]!;
    const close = i18n.index + locales.index + locales[0].length - 1; // the array's `]`
    const addition = `...(process.env.IZZY_DS_PSEUDO === '1' ? ['${pseudo}'] : [])`;
    const trimmed = inner.trimEnd();
    const cut = close - (inner.length - trimmed.length);
    const glue = trimmed.trim() === '' ? '' : trimmed.endsWith(',') ? ' ' : ', ';
    const after = before.slice(0, cut) + glue + addition + before.slice(cut);
    return { kind: 'integrate', path: rel, before, after, description: `Add the pseudo-locale ${pseudo} to i18n.locales in ${rel} when IZZY_DS_PSEUDO=1 (the rendered stage's build)` };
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
  const gallery = await galleryKind(root, packageDir, project);
  const rendered = renderedFor(gallery);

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
  // 1. the tools, at compat.json versions
  const kinds = await fileKinds(root, web?.source ?? []);
  const tools = requiredTools(project, {
    markup: kinds.markup.length > 0,
    scss: kinds.css.some((f) => f.endsWith('.scss')),
    less: kinds.css.some((f) => f.endsWith('.less')),
    rendered: parsed.rendered !== null,
    storybook: parsed.rendered?.gallery.kind === 'storybook',
  });
  const specs = tools.map((name) => {
    const version = compat.tools[name];
    if (version === undefined) throw new Error(`compat.json has no version for ${name}`);
    return `${name}@${version}`;
  });
  const c = PM_COMMANDS[ctx.packageManager];
  steps.push({
    kind: 'run',
    command: [c.addDevExact[0]!, ...(packageDir === '.' ? [] : [c.dirFlag, packageDir]), ...c.addDevExact.slice(1), ...specs],
    description: `Install the tools izzy-ds drives for this web project, at the versions it supports: ${specs.join(', ')}`,
  });

  // 2. the kit files; 3. the project's stylelint config
  for (const f of kitWebFiles(project, packageDir)) steps.push({ kind: 'create', path: f.path, contents: f.contents, owner: 'kit' });
  steps.push({ kind: 'create', path: at('stylelint.config.mjs'), contents: "export { default } from './izzy-ds.stylelint.config.mjs';\n", owner: 'project' });

  // 4. the states route
  if (gallery.kind === 'astro') {
    steps.push({ kind: 'create', path: at('src/pages/[locale]/izzy-ds/states/[component]/[state].astro'), contents: await template('astro/states-page.astro'), owner: 'kit' });
    steps.push({ kind: 'create', path: at('src/pages/izzy-ds/states/index.json.ts'), contents: await template('astro/states-index.ts'), owner: 'kit' });
  }

  // 5. the pseudo-locale
  for (const f of await pseudoFiles(root, withPatch)) {
    // pseudoFiles writes JSON text (JSON.stringify), so contents is always a string here
    const contents = typeof f.contents === 'string' ? f.contents : new TextDecoder('utf-8', { fatal: true }).decode(f.contents);
    steps.push({ kind: 'create', path: f.path, contents, owner: 'generated' });
  }
  if (gallery.kind === 'astro' && parsed.i18n.catalogs.length > 0) {
    const integrate = await astroLocalesStep(root, packageDir, pseudoLocaleOf(parsed, config));
    if (integrate !== null) steps.push(integrate);
  }

  // 6. the config patch; 7. the web CI job
  steps.push({ kind: 'set-platform-config', platform: 'web', patch, ...(parsed.rendered === null ? { uncovered: [nothingToRender()] } : {}) });
  const image = compat.tools['playwright-image'];
  if (image === undefined) throw new Error('compat.json has no playwright-image');
  steps.push({ kind: 'create', path: WEB_WORKFLOW_PATH, contents: renderWebWorkflow(ctx.packageManager, packageDir, image), owner: 'kit' });

  for (const s of steps) if ('path' in s && !isRepoPath(s.path)) throw new Error(`web install path ${s.path} is not repo-relative POSIX`);
  return steps;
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
