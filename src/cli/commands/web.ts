// `izzy-ds web update-screenshots [--tier <pr|nightly>]` (Plan 4 Task 16): records every screenshot of the web rendered
// stage's matrix, on linux (the pinned Playwright image), where screenshots compare. The files go to
// `.izzy-ds/web/screenshots/` at the repo root; the developer reviews and commits them.
import type { Command } from 'commander';
import { adapters as registered } from '../../adapters/index.js';
import { SCREENSHOTS_DIR } from '../../adapters/web/rendered/plan-file.js';
import { runRendered } from '../../adapters/web/rendered/run-rendered.js';
import type { Adapter, AdapterContext } from '../../core/adapter.js';
import { checkPackageDir } from '../../check/files.js';
import { prepareAdapters } from '../../check/prepare.js';
import { compareCompat } from '../../check/run.js';
import { stateCoverage } from '../../check/rendered.js';
import { loadCompat } from '../../core/compat.js';
import { ConfigError, loadConfig } from '../../core/config.js';
import { homeLayout } from '../../core/layout.js';
import { loadRegistry, RegistryError, type Registry } from '../../core/registry.js';
import { resolveInside } from '../../core/safe-fs.js';
import type { CheckUnitResult } from '../../core/types.js';
import { loadSpecs } from '../../spec/load.js';
import { cliCommand, printedTexts } from '../../lifecycle/package.js';
import { exitCodeTwo, line, plural, processIO } from '../command-io.js';

const SHOTS = SCREENSHOTS_DIR;
const STAGE_UNIT = /^web:rendered:(setup|specs|browser|build|server|gallery)$/;

/** `render` is the Playwright run; only a test replaces it. */
export async function updateScreenshotsCommand(o: {
  root: string;
  findRoot?: () => Promise<string>;
  tier: string;
  out: (s: string) => void;
  err: (s: string) => void;
  platform?: NodeJS.Platform;
  adapters?: readonly Adapter[];
  render?: (ctx: AdapterContext<never>, mode: { update: boolean }) => Promise<CheckUnitResult[]>;
}): Promise<0 | 2> {
  // what the terminal shows of a stored text: each izzy-ds command in cliCommand's form rewritten for the reader's folder
  // (printedTexts, as check, build and apply print them); identity until the config is loaded, as no text before it names one
  let text = (s: string): string => s;
  const fail = (message: string): 2 => {
    o.err(line(`izzy-ds web update-screenshots: ${text(message)}`));
    return 2;
  };
  if (o.tier !== 'pr' && o.tier !== 'nightly') return fail(`unknown tier ${o.tier}; expected pr or nightly`);
  if ((o.platform ?? process.platform) !== 'linux') return fail('screenshots are recorded on linux (the pinned image)');
  try {
    const root = o.findRoot === undefined ? o.root : await o.findRoot();
    const config = await loadConfig(root);
    await checkPackageDir(root, config.packageDir); // as check: a packageDir whose real path isn't its spelling
    text = await printedTexts(root, config.packageDir, undefined, o.root);
    const layout = homeLayout(config);
    let registry: Registry | null = null;
    try {
      registry = await loadRegistry(await resolveInside(root, layout.registryRoot));
    } catch (err) {
      if (err instanceof RegistryError || (err as NodeJS.ErrnoException | null)?.code !== 'ENOENT') throw err;
    }
    const loaded = await loadSpecs(root, layout.specs);
    if (loaded.problems.length > 0) {
      for (const p of loaded.problems) o.err(line(`izzy-ds web update-screenshots: ${p.file}: ${text(p.message)}`));
      return 2;
    }
    const { ready, errors } = prepareAdapters({
      root, cli: await cliCommand(root, config.packageDir), config, registry, specs: loaded.specs, tier: o.tier, scope: { all: true }, adapters: o.adapters ?? registered, platforms: ['web'],
    });
    for (const e of errors) o.err(line(`izzy-ds web update-screenshots: ${e.unit}: ${text(e.detail ?? e.outcome)}`));
    if (errors.length > 0) return 2;
    const web = ready.find((p) => p.platform === 'web');
    if (web === undefined) return fail('this project has no web platform in .izzy-ds/config.json');
    // check's gate before anything renders: the rendered tools installed are the ones compat.json pins (Codex review
    // of PR #29, F11), so a toolchain check refuses never records the baselines check compares against
    const gate = await compareCompat(web, root, loadCompat, ['rendered']);
    for (const e of gate.errors) o.err(line(`izzy-ds web update-screenshots: ${e.unit}: ${text(e.detail ?? e.outcome)}`));
    if (gate.errors.length > 0) return 2;
    const results = await (o.render ?? runRendered)(web.ctx as AdapterContext<never>, { update: true });

    const isShot = (u: CheckUnitResult) => u.unit.endsWith('#screenshot');
    const shots = results.filter((u) => isShot(u) && u.outcome === 'pass');
    // what stopped the stage (an error, or a stage-level unit that couldn't run) leaves no complete set of screenshots,
    // and so does any screenshot unit that didn't record its screenshot (F04: a page that never stabilised, a
    // screenshot that couldn't be written)
    const stopped = results.filter((u) => u.outcome === 'error' || (u.outcome === 'not-run' && STAGE_UNIT.test(u.unit)) || (isShot(u) && u.outcome !== 'pass'));
    // and so does a spec state the gallery gave no unit (issue #33): check's own coverage, for every web spec, as check
    // reconciles it after the rendered stage (a stage-level unit above already explains a gallery with nothing)
    const webSpecs = web.ctx.specs.filter((s) => s.platforms.includes('web')).map((s) => s.name);
    const broken = [...stopped, ...stateCoverage(web.ctx.specs, 'web', webSpecs, results)];
    const why = (u: CheckUnitResult) => [u.detail, ...u.findings.map((f) => f.message)].filter((s) => s !== undefined && s !== '').join('; ') || u.outcome;
    for (const u of broken) o.err(line(`izzy-ds web update-screenshots: ${u.unit}: ${text(why(u))}`));
    if (broken.length > 0) return 2;
    o.out(line(`izzy-ds web update-screenshots: recorded ${plural(shots.length, 'screenshot')} in ${SHOTS}`));
    return 0;
  } catch (err) {
    if (err instanceof ConfigError) return fail(err.message);
    return fail(err instanceof Error ? err.message : String(err));
  }
}

export function register(program: Command): void {
  const web = program.command('web').description('web platform commands');
  web
    .command('update-screenshots')
    .description('record the screenshots the web rendered stage compares (on linux: the pinned Playwright image)')
    .exitOverride(exitCodeTwo)
    .option('--tier <tier>', 'pr or nightly', 'pr')
    .action(async (opts: { tier: string }, command: Command) => {
      const io = processIO((command.optsWithGlobals() as { root?: string }).root);
      process.exitCode = await updateScreenshotsCommand({
        root: io.root, ...(io.findRoot === undefined ? {} : { findRoot: io.findRoot }), tier: opts.tier, out: io.out, err: io.err,
      });
    });
}
