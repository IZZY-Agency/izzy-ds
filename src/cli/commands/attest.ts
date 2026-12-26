// `izzy-ds attest <spec>` (spec §7.6): records that the review sequence ran over a component's current context. It
// writes only `.izzy-ds/reviews/<kebab>.json`. Exit codes: 0 written, 1 P0/P1 findings left (nothing written), 2 a
// usage, config, registry, spec, adapter or graph error. The record is a claim by whoever runs this, not proof that the
// review ran (src/check/attest.ts says what it does prove).
import type { Command } from 'commander';
import { adapters as registeredAdapters } from '../../adapters/index.js';
import { AttestationError, computeContext, reviewPath, serializeAttestation, unreadContext, unverifiedClosures, validateCommands, type Attestation } from '../../check/attest.js';
import { canonicalJson, createDigester } from '../../check/digest.js';
import { exceptionsOf, judgeValidity } from '../../check/rendered-exceptions.js';
import { getGraph } from '../../check/graph.js';
import { withHint } from '../../check/hints.js';
import { builtPlatforms, prepareAdapters } from '../../check/prepare.js';
import { ReviewFileError, writeReviewFile } from '../../check/review-file.js';
import type { Adapter } from '../../core/adapter.js';
import { ConfigError, FILE_FIELD, loadConfig } from '../../core/config.js';
import { homeLayout } from '../../core/layout.js';
import { loadRegistry, RegistryError, type Registry } from '../../core/registry.js';
import { readBytesSafe, resolveInside, sha256 } from '../../core/safe-fs.js';
import type { Spec } from '../../core/seams.js';
import { tokenResolvers, type TokenResolver } from '../../core/token-resolvers.js';
import { escapeControls } from '../../check/format.js';
import { cliCommand, printedTexts } from '../../lifecycle/package.js';
import { loadSpecs } from '../../spec/load.js';
import { kebabName, parseSpec } from '../../spec/parse.js';
import { exitCodeTwo, line, processIO, type CommandIO } from '../command-io.js';

export interface AttestDeps {
  adapters: readonly Adapter[];
  resolvers: readonly TokenResolver[];
}
export interface AttestCliOptions {
  impeccable: string;
  commands: string[];
  p0: string;
  p1: string;
}

class AttestUsageError extends Error {}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const flat = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, ' ');

function countOf(flag: string, v: string): number {
  if (!/^\d+$/.test(v)) throw new AttestUsageError(`${flag} takes a whole number 0 or more, not ${JSON.stringify(v)}`);
  return Number(v);
}

// As check reads it: a registry that isn't there is null (prepareAdapters reports it); one that can't be parsed throws.
async function readRegistry(root: string, registryRoot: string): Promise<Registry | null> {
  try {
    return await loadRegistry(await resolveInside(root, registryRoot));
  } catch (err) {
    if (!(err instanceof RegistryError) && (err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw err;
  }
}

export async function attestCommand(specName: string, opts: AttestCliOptions, io: CommandIO, deps: Partial<AttestDeps> = {}): Promise<0 | 1 | 2> {
  // Until the config is read no message names an izzy-ds command; after, each stored one (cliCommand's form: a
  // registry detail, an adapter's error) is printed through the reader seam for a shell in io.root, as check does.
  let text = (s: string): string => s;
  const fail = (message: string): 2 => {
    io.err(`${text(escapeControls(flat(`izzy-ds attest: ${message}`)))}\n`);
    return 2;
  };
  try {
    // every flag first, before anything is read
    const p0 = countOf('--p0', opts.p0);
    const p1 = countOf('--p1', opts.p1);
    if (!/^\d+\.\d+\.\d+$/.test(opts.impeccable)) throw new AttestUsageError(`--impeccable takes the exact version x.y.z, not ${JSON.stringify(opts.impeccable)}`);

    const root = io.findRoot === undefined ? io.root : await io.findRoot();
    const config = await loadConfig(root);
    text = await printedTexts(root, config.packageDir, undefined, io.root);
    const layout = homeLayout(config);
    const registry = await readRegistry(root, layout.registryRoot);
    const loaded = await loadSpecs(root, layout.specs);
    const spec = loaded.specs.find((s) => s.name === specName) ?? loaded.specs.find((s) => kebabName(s.name) === specName);
    if (!spec) {
      // a spec that fails to parse isn't loaded: say why, so "no spec" isn't the whole story
      const shown = loaded.problems.slice(0, 3).map((p) => `${p.file}${p.line === undefined ? '' : `:${p.line}`} at ${p.field}: ${p.message}`);
      const more = loaded.problems.length > 3 ? `, +${loaded.problems.length - 3} more` : '';
      const unknown = `no spec named ${specName} under ${layout.specs}`;
      return fail(shown.length > 0 ? withHint(unknown, `specs not loaded: ${shown.join('; ')}${more}`) : unknown);
    }
    const built = builtPlatforms(config);
    const platforms = built.filter((p) => spec.platforms.includes(p));
    if (platforms.length === 0) return fail(`${spec.name} lists no platform this repo builds, so it has no review to record`);
    const commands = validateCommands(opts.commands, platforms);

    if (p0 + p1 > 0) {
      io.err(line('fix P0/P1 findings and re-run the reviews before attesting'));
      return 1;
    }
    const resolvers = deps.resolvers ?? tokenResolvers;
    if (resolvers.length !== 1) return fail('no token resolver registered');

    // the full graph, as the attestation check builds it: every built platform, whatever a check run selects
    const { ready, errors } = prepareAdapters({
      root, cli: await cliCommand(root, config.packageDir), config, registry, specs: loaded.specs, tier: 'pr', scope: { all: true },
      adapters: deps.adapters ?? registeredAdapters,
    });
    if (errors.length > 0) return fail(errors.map((e) => `${e.unit}: ${e.detail ?? e.outcome}`).join('; '));
    const graph = await getGraph({ root, config, specs: loaded.specs, prepared: ready });
    // a context computed without a closure would differ from the one check computes once the adapter works
    if (graph.errors.length > 0) return fail(`dependency graph errors: ${graph.errors.map((e) => `${e.unit}: ${e.detail ?? e.outcome}`).join('; ')}`);
    // a platform that resolves import closures but left this one unresolved: the reviewed files are unknown (A02)
    const unverified = unverifiedClosures(graph, platforms, { ready, errors });
    if (unverified.length > 0) return fail(`${unverified.join('; ')}; the reviewed context can't be computed`);
    const unread = [...new Set(unreadContext(graph, spec, platforms))];
    if (unread.length > 0) return fail(`the reviewed context can't be computed: ${unread.join('; ')}`);

    const resolved = await resolvers[0]!(root, config);
    const context = await computeContext({ root, config, spec, specs: loaded.specs, graph, resolved, digester: createDigester(root) });
    // The record covers the spec bytes it digested, and attest prints what those bytes say (review finding 14 of #160):
    // read them once more, and write only when they are the digested bytes and parse to the spec everything else was
    // computed from. An edit that lands while attest runs is refused, never recorded under the old exceptions' names.
    const bytes = await readBytesSafe(root, spec.file);
    let attested: Spec | null = null;
    if (sha256(bytes) === context.files[spec.file]) {
      try {
        const reread = parseSpec(Buffer.from(bytes).toString('utf8'), spec.file);
        if (canonicalJson(reread) === canonicalJson(spec)) attested = reread;
      } catch {
        attested = null; // no longer a valid spec: it changed
      }
    }
    if (attested === null) return fail(`${spec.file} changed while attest ran; run it again`);
    const date = io.today();
    // each rendered exception with the standing check gives it on the same day (rendered-exceptions.ts judgeValidity):
    // the adapters' rule verdicts, the review-by date against the record's date, and the evidence
    const rules = new Map(ready.map((pa) => [pa.platform, pa.adapter.renderedExceptionRules]));
    const validity = await judgeValidity({ root, exceptions: exceptionsOf([attested], platforms), today: date, rules });

    const record: Attestation = { version: 1, spec: spec.name, date, impeccable: opts.impeccable, commands, findings: { p0, p1 }, context };
    const file = reviewPath(spec);
    await writeReviewFile(root, file, serializeAttestation(record));
    io.out(line(`wrote ${file} (context ${context.digest})`));
    // What this attestation covers includes the spec's rendered exceptions (issue #160): name each, so none passes
    // into "reviewed" unseen. The record's digest always covers the spec, so editing one makes the record stale.
    for (const [x, { standing, detail }] of validity.standings) {
      const e = x.exception;
      const configs = e.configurations === 'all' ? 'all' : e.configurations.join(' ');
      const what = `${e.platform} ${e.rule} at ${e.states.join(', ')} (${configs}): ${e.reason}`;
      const head = standing === 'in-force' ? 'rendered exception in force' : `rendered exception ${standing === 'not-ready' ? 'not judged' : standing} (${detail})`;
      io.out(line(escapeControls(`${head}: ${what}`)));
    }
    return 0;
  } catch (err) {
    if (err instanceof ConfigError) {
      if (err.field === FILE_FIELD) return fail(err.message);
      const prefix = `${err.field}: `;
      return fail(`config error at ${err.field}: ${err.message.startsWith(prefix) ? err.message.slice(prefix.length) : err.message}`);
    }
    if (err instanceof AttestUsageError || err instanceof RegistryError || err instanceof AttestationError || err instanceof ReviewFileError) return fail(err.message);
    return fail(messageOf(err));
  }
}

export function register(program: Command): void {
  program
    .command('attest')
    .description('record that the review sequence ran over a component\'s current context (.izzy-ds/reviews/<spec>.json)')
    .argument('<spec>', 'the spec name (Button) or its kebab name (button)')
    .requiredOption('--impeccable <x.y.z>', 'the impeccable version the reviews ran with')
    .requiredOption('--commands <list...>', 'the review sequence run, in order: harden, the audits, unslop, polish, the audits again')
    .requiredOption('--p0 <n>', 'P0 findings left after the last audit')
    .requiredOption('--p1 <n>', 'P1 findings left after the last audit')
    .exitOverride(exitCodeTwo)
    .action(async (spec: string, opts: AttestCliOptions, command: Command) => {
      process.exitCode = await attestCommand(spec, opts, processIO((command.optsWithGlobals() as { root?: string }).root));
    });
}
