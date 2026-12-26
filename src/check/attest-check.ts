// The attestation freshness check (spec §7.6): every non-draft spec that lists a platform this repo builds needs a review
// record whose context digest is the current one. The context never depends on --platform or --core-only: the check
// prepares every built adapter and reads the full graph, as `izzy-ds attest` does, so a narrowed run judges the same
// record the same way. Under a narrowed run this is the only call an unselected adapter gets: its read-only dependencies().
//
// Each finding's snippet is the current context digest, so a baselined finding becomes new once the context changes.
// What a pass means: someone recorded that the reviews ran over exactly this context (attest.ts says what a record
// proves and what it does not).
import { adapters } from '../adapters/index.js';
import type { Adapter } from '../core/adapter.js';
import type { CoreCheck, Spec } from '../core/seams.js';
import { tokenResolvers, type TokenResolver } from '../core/token-resolvers.js';
import type { CheckUnitResult, Finding } from '../core/types.js';
import { cliCommand } from '../lifecycle/package.js';
import {
  AttestationError, auditsFor, changedInputs, computeContext, parseAttestation, reviewPath, unreadContext, unverifiedClosures, validateCommands, type Attestation,
  type AttestationContext,
} from './attest.js';
import { createDigester } from './digest.js';
import { getGraph } from './graph.js';
import { withHint } from './hints.js';
import { readReviewFile, ReviewFileError, reviewReadProblem } from './review-file.js';
import { builtPlatforms, PLATFORM_ORDER, prepareAdapters, selectionOf } from './prepare.js';

export interface AttestationCheckDeps {
  adapters: () => readonly Adapter[];
  resolvers: () => readonly TokenResolver[];
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const SHOWN_CHANGES = 5;

function errorUnit(detail: string): CheckUnitResult {
  return { unit: 'core:attestations', scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail };
}

export function createAttestationCheck(deps: AttestationCheckDeps): CoreCheck {
  return {
    name: 'attestations',
    stage: 'spec',
    async run(ctx) {
      const { root, config, registry } = ctx;
      const built = builtPlatforms(config);
      const byName = new Map<string, Spec>();
      for (const s of ctx.specs) if (!byName.has(s.name)) byName.set(s.name, s);
      const needing = [...byName.values()]
        .filter((s) => s.status !== 'draft' && s.platforms.some((p) => built.includes(p)))
        .sort((a, b) => compare(a.name, b.name));
      if (needing.length === 0) return [];

      const resolvers = deps.resolvers();
      if (resolvers.length !== 1) return [errorUnit('no token resolver registered')];

      // Every built platform, whatever the run selected (only the host is the run's): the context attest records.
      // A preparation error leaves its platform unresolved; on a platform that resolves closures that makes the
      // context unknown, which unverifiedClosures reports per spec (review round 1, A03), even under --core-only, where
      // runCheck prepared nothing.
      const cli = await cliCommand(root, config.packageDir);
      const prepared = prepareAdapters({
        root, cli, config, registry, specs: ctx.specs, tier: ctx.tier, scope: ctx.scope, adapters: deps.adapters(), host: selectionOf(ctx).host, readOnly: ctx.readOnly,
      });
      const graph = await getGraph({ root, config, specs: ctx.specs, prepared: prepared.ready });
      // attest exits 2 on these: a context computed without a closure would differ from the one it records
      if (graph.errors.length > 0) {
        return [errorUnit(`dependency graph errors: ${graph.errors.map((e) => `${e.unit}: ${e.detail ?? e.outcome}`).join('; ')}`)];
      }
      const resolved = await resolvers[0]!(root, config);
      const digester = createDigester(root);

      const units: CheckUnitResult[] = [];
      for (const spec of needing) {
        const unit = `core:attestation:${spec.name}`;
        const platforms = PLATFORM_ORDER.filter((p) => built.includes(p) && spec.platforms.includes(p));
        const cannot = (why: string): CheckUnitResult => ({ unit, scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: `${why}; the reviewed context can't be computed` });
        const unverified = unverifiedClosures(graph, platforms, prepared);
        if (unverified.length > 0) {
          units.push(cannot(unverified.join('; ')));
          continue;
        }
        const unread = [...new Set(unreadContext(graph, spec, platforms))];
        if (unread.length > 0) {
          units.push({ unit, scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: `the reviewed context can't be computed: ${unread.join('; ')}` });
          continue;
        }
        let context: AttestationContext;
        try {
          context = await computeContext({ root, config, spec, specs: ctx.specs, graph, resolved, digester });
        } catch (err) {
          if (!(err instanceof ReviewFileError)) throw err;
          units.push(cannot(err.message));
          continue;
        }
        const file = reviewPath(spec);
        // the command that records a review, in cliCommand's form (stored; the terminal prints it through printedTexts)
        const audits = auditsFor(platforms);
        const attest = `run ${cli} attest ${spec.name} --impeccable <x.y.z> --commands ${['harden', ...audits, 'unslop', 'polish', ...audits].join(' ')} --p0 0 --p1 0`;
        const hint = (message: string) => withHint(message, `review again, then ${attest}`);
        const finding = (rule: string, message: string): Finding => ({ rule, scope: 'core', stage: 'spec', file, symbol: spec.name, snippet: context.digest, message });

        let found: Finding | null = null;
        let text: string | null = null;
        const read = await readReviewFile(root, file);
        if (read.kind === 'missing') found = finding('core/attestation-missing', `no review attestation; run the review sequence, then ${attest}`);
        else if (read.kind !== 'ok') found = finding('core/attestation-invalid', hint(`${file} is invalid at (file): ${reviewReadProblem(file, read)}`));
        else {
          try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes);
          } catch {
            found = finding('core/attestation-invalid', hint(`${file} is invalid at (file): not UTF-8 text`));
          }
        }
        if (text !== null) {
          let record: Attestation | null = null;
          try {
            record = parseAttestation(text);
            if (record.spec !== spec.name) throw new AttestationError('spec', `is ${JSON.stringify(record.spec)}, not ${JSON.stringify(spec.name)}`);
            validateCommands(record.commands, platforms);
            if (record.findings.p0 > 0) throw new AttestationError('findings.p0', 'P0 findings were left after the reviews');
            if (record.findings.p1 > 0) throw new AttestationError('findings.p1', 'P1 findings were left after the reviews');
          } catch (err) {
            if (!(err instanceof AttestationError)) throw err;
            record = null;
            found = finding('core/attestation-invalid', hint(`${file} is invalid at ${err.field}: ${err.message.slice(err.field.length + 2)}`));
          }
          if (record !== null && record.context.digest !== context.digest) {
            const changed = changedInputs(record.context, context);
            const more = changed.length > SHOWN_CHANGES ? `, +${changed.length - SHOWN_CHANGES} more` : '';
            // a record from before a digest-format change can differ only in its digest: say so rather than list nothing
            const listed = changed.length > 0 ? `${changed.slice(0, SHOWN_CHANGES).join(', ')}${more}` : 'the context digest';
            found = finding('core/attestation-stale', hint(`context changed: ${listed}`));
          }
        }
        units.push(found === null
          ? { unit, scope: 'core', stage: 'spec', outcome: 'pass', findings: [] }
          : { unit, scope: 'core', stage: 'spec', outcome: 'fail', findings: [found] });
      }
      return units;
    },
  };
}

/** The registered item: the registries are read only when it runs. */
export const attestationCheck: CoreCheck = createAttestationCheck({ adapters: () => adapters, resolvers: () => tokenResolvers });
