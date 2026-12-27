// The attestation freshness check (Plan 2 Task 14; spec §7.6). Every repo, spec, record, token value and stub here is a
// labelled test input.
import { chmod, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { attestationCheck, createAttestationCheck } from '../../src/check/attest-check.js';
import { computeContext, reviewPath, serializeAttestation, type Attestation } from '../../src/check/attest.js';
import { fingerprintAll } from '../../src/check/baseline.js';
import { coreChecks } from '../../src/check/core-checks.js';
import { REVIEW_MAX_BYTES } from '../../src/check/review-file.js';
import { createDigester } from '../../src/check/digest.js';
import { getGraph } from '../../src/check/graph.js';
import { prepareAdapters, type SelectedCoreCheckContext } from '../../src/check/prepare.js';
import type { Config } from '../../src/core/config.js';
import type { ResolvedSet, Spec } from '../../src/core/seams.js';
import type { TokenResolver } from '../../src/core/token-resolvers.js';
import type { CheckUnitResult, Platform } from '../../src/core/types.js';
import { kitVersion, printedTexts } from '../../src/lifecycle/package.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { makeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubAdapter, type StubInit } from '../support/stub-adapter.js';
import { limit } from '../helpers/limits.js';

// test inputs
const WEB = {
  level: 'baseline',
  source: ['src/**/*.{ts,tsx,css}'],
  generated: ['src/generated/**'],
  components: ['src/components/*.tsx'],
  galleries: ['src/components/<component>.stories.tsx'],
  translations: ['src/locales/*.json'],
};
const IOS = { level: 'baseline', source: ['Sources/**/*.swift'], generated: [], components: ['Sources/DesignSystem/*.swift'], galleries: [], translations: [] };
const BUTTON = testSpec({
  name: 'Button', tokens: { web: ['color.action.primary'] }, implementations: { web: 'src/components/Button.tsx' }, file: 'specs/components/button.md',
});
const WEB_IOS_BUTTON = testSpec({
  ...BUTTON, platforms: ['web', 'ios'], implementations: { web: 'src/components/Button.tsx', ios: 'Sources/DesignSystem/Button.swift' },
});
const FILES: Record<string, string> = {
  'specs/components/button.md': 'button spec\n',
  'specs/foundations/color.md': 'colour foundations\n',
  'PRODUCT.md': 'product\n',
  'DESIGN.md': 'design\n',
  'src/components/Button.tsx': 'button\n',
  'src/components/Icon.tsx': 'icon\n',
  'src/components/Button.stories.tsx': 'stories\n',
  'src/locales/en.json': '{}\n',
  'src/locales/fr.json': '{}\n',
  'Sources/DesignSystem/Button.swift': 'swift\n',
};
const WEB_DEPS = { 'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/locales/en.json'] };
const SET: ResolvedSet = {
  brands: ['izzy'],
  appearances: ['light', 'dark'],
  defaultPermutation: { brand: 'izzy', appearance: 'light' },
  permutations: (['light', 'dark'] as const).map((appearance) => ({
    input: { brand: 'izzy', appearance },
    tokens: new Map([['color.action.primary', { name: 'color.action.primary', type: 'color' as const, tier: 'semantic' as const, value: appearance === 'light' ? '#0055ff' : '#88aaff' }]]),
  })),
};
const resolver: TokenResolver = async () => SET;
const CLI = `npx izzy-ds@${kitVersion()}`; // cliCommand's form in a repo with no local install
const webConfig = (): Config => testConfig({ platforms: { web: WEB }, outputs: ['web'] });
const webIosConfig = (): Config => testConfig({ platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'] });

interface Setup {
  config?: () => Config;
  specs?: Spec[];
  web?: StubInit;
  ios?: StubInit;
  platforms?: Platform[];
  resolvers?: TokenResolver[];
}
function stubs(s: Setup): StubAdapter[] {
  return [stubAdapter('web', s.web ?? { dependencies: WEB_DEPS }), stubAdapter('ios', s.ios ?? { dependencies: null })];
}

// The context `izzy-ds attest` records: every built platform, a fresh graph
async function recordFresh(root: string, s: Setup = {}, over: Partial<Attestation> = {}): Promise<Attestation> {
  const config = (s.config ?? webConfig)();
  const specs = s.specs ?? [BUTTON];
  const { ready } = prepareAdapters({ root, cli: CLI, config, registry: testRegistry(['color.action.primary']), specs, tier: 'pr', scope: { all: true }, adapters: stubs(s) });
  const graph = await getGraph({ root, config, specs, prepared: ready });
  const spec = specs[0]!;
  const context = await computeContext({ root, config, spec, specs, graph, resolved: SET, digester: createDigester(root) });
  const platforms = spec.platforms.filter((p) => config.platforms[p] !== undefined);
  const audits = [...(platforms.includes('web') ? ['audit' as const] : []), ...(platforms.some((p) => p !== 'web') ? ['audit.native' as const] : [])];
  const record: Attestation = {
    version: 1, spec: spec.name, date: '2026-10-26', impeccable: '4.7.0', commands: ['harden', ...audits, 'unslop', 'polish', ...audits], findings: { p0: 0, p1: 0 }, context, ...over,
  };
  await writeRepoFile(root, reviewPath(spec), serializeAttestation(record));
  return record;
}

async function runCheckOf(root: string, s: Setup = {}) {
  const config = (s.config ?? webConfig)();
  const adapters = stubs(s);
  const check = createAttestationCheck({ adapters: () => adapters, resolvers: () => s.resolvers ?? [resolver] });
  const ctx: SelectedCoreCheckContext = {
    root, config, registry: testRegistry(['color.action.primary']), specs: s.specs ?? [BUTTON], tier: 'pr', scope: { all: true },
    selection: { platforms: s.platforms ?? Object.keys(config.platforms) as Platform[], host: process.platform },
  };
  const units = await check.run(ctx);
  return { units, adapters, unit: (id: string): CheckUnitResult | undefined => units.find((u) => u.unit === id) };
}

describe('attestation check', () => {
  it('issue #172: the adapters it prepares are told when the run writes nothing', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root);
    for (const readOnly of [true, undefined] as const) {
      const seen: unknown[] = [];
      const web = stubAdapter('web', { dependencies: WEB_DEPS });
      const dependencies = web.dependencies.bind(web);
      web.dependencies = (ctx, ...rest) => {
        seen.push(ctx.readOnly);
        return dependencies(ctx, ...rest);
      };
      const config = webConfig();
      await createAttestationCheck({ adapters: () => [web], resolvers: () => [resolver] }).run({
        root, config, registry: testRegistry(['color.action.primary']), specs: [BUTTON], tier: 'pr', scope: { all: true }, ...(readOnly ? { readOnly } : {}),
      });
      expect(seen.length).toBeGreaterThan(0);
      expect(new Set(seen)).toEqual(new Set([readOnly]));
    }
  });

  // review 1 of #255, finding 8: the reviewed context holds no translation, and only the galleries of its own component
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a folder that cannot be listed refuses a review only where the reviewed context could reach it', async () => {
    const root = await makeRepo({ ...FILES, 'locales/locked/de.json': '{}\n', 'src/stories/Button/a.tsx': 'a\n', 'src/stories/Card/a.tsx': 'a\n' });
    const config = (): Config => testConfig({
      platforms: { web: { ...WEB, translations: ['locales/**/*.json', 'src/locales/*.json'], galleries: ['src/stories/<component>/**'] } }, outputs: ['web'],
    });
    await recordFresh(root, { config });
    const lockedRun = async (dir: string) => {
      await chmod(path.join(root, dir), 0o000);
      try {
        return (await runCheckOf(root, { config })).units;
      } finally {
        await chmod(path.join(root, dir), 0o755);
      }
    };
    expect((await lockedRun('locales/locked')).map((u) => [u.unit, u.outcome])).toEqual([['core:attestation:Button', 'pass']]);
    expect((await lockedRun('src/stories/Card')).map((u) => [u.unit, u.outcome])).toEqual([['core:attestation:Button', 'pass']]);
    for (const dir of ['src/stories/Button', 'src/stories']) {
      expect(await lockedRun(dir), dir).toEqual([{
        unit: 'core:attestation:Button', scope: 'core', stage: 'spec', outcome: 'error', findings: [],
        detail: expect.stringMatching(new RegExp(`^the reviewed context can't be computed: ${dir} can't be listed \\(EACCES\\), .*, then check again$`)),
      }]);
    }
  });

  // review 2 of #255, finding 3: the context leaves out what a generated or translation glob matches, so a gap where every
  // gallery file would be left out hides nothing from it
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a gap whose every gallery file the context leaves out refuses no review', async () => {
    const root = await makeRepo({ ...FILES, 'src/stories/Button/locked/en.json': '{}\n' });
    const run = async (galleries: string[], translations: string[], odd?: string) => {
      const config = (): Config => testConfig({ platforms: { web: { ...WEB, galleries, translations } }, outputs: ['web'] });
      await recordFresh(root, { config });
      const at = path.join(root, odd ?? 'src/stories/Button/locked');
      await (odd === undefined ? chmod(at, 0o000) : writeFile(at, '{}\n'));
      try {
        return (await runCheckOf(root, { config })).units.map((u) => [u.unit, u.outcome]);
      } finally {
        await (odd === undefined ? chmod(at, 0o755) : rm(at));
      }
    };
    const own = 'src/stories/Button/**/*.json';
    const galleries = ['src/stories/<component>/**/*.json'];
    expect(await run(galleries, [own])).toEqual([['core:attestation:Button', 'pass']]);
    // one glob that no exclusion repeats, and an exclusion that only holds the glob: a file of the context may be there
    expect(await run([...galleries, 'src/stories/<component>/**/*.tsx'], [own])).toEqual([['core:attestation:Button', 'error']]);
    expect(await run(galleries, ['src/stories/Button/**'])).toEqual([['core:attestation:Button', 'error']]);
    // a file's own name is judged as the context judges a file
    const odd = 'src/stories/Button/b\\c.json';
    expect(await run(galleries, ['src/stories/**/*.json'], odd)).toEqual([['core:attestation:Button', 'pass']]);
    expect(await run(galleries, ['src/locales/*.json'], odd)).toEqual([['core:attestation:Button', 'error']]);
  });

  it('a fresh attestation passes', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root);
    const { units } = await runCheckOf(root);
    expect(units).toEqual([{ unit: 'core:attestation:Button', scope: 'core', stage: 'spec', outcome: 'pass', findings: [] }]);
  });

  it('missing → core/attestation-missing on the review file, with the context digest as snippet and the attest command', async () => {
    const root = await makeRepo(FILES);
    const { context } = await recordFresh(root);
    await rm(path.join(root, '.izzy-ds/reviews/button.json'));
    const { unit } = await runCheckOf(root);
    const u = unit('core:attestation:Button')!;
    expect(u.outcome).toBe('fail');
    expect(u.findings).toHaveLength(1);
    const f = u.findings[0]!;
    expect(f).toMatchObject({ rule: 'core/attestation-missing', scope: 'core', stage: 'spec', file: '.izzy-ds/reviews/button.json', symbol: 'Button', snippet: context.digest });
    expect(f.message).toContain(`run ${CLI} attest Button `);
  });

  it('stale after Button.tsx changes, naming the input and the attest command', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root);
    await writeRepoFile(root, 'src/components/Button.tsx', 'button v2\n');
    const f = (await runCheckOf(root)).unit('core:attestation:Button')!.findings[0]!;
    expect(f.rule).toBe('core/attestation-stale');
    expect(f.message).toContain('context changed: file:src/components/Button.tsx');
    expect(f.message).toContain(`run ${CLI} attest Button `);
    // the terminal prints it through the reader seam: the stored prefix becomes the pinned form naming this root
    const printed = (await printedTexts(root, '.', undefined, root))(f.message);
    expect(printed).not.toContain(`run ${CLI} attest`);
    expect(printed).toMatch(/run npx --prefix=\/ izzy-ds@[^ ]+ --root .+ attest Button --impeccable/);
  });

  it('editing a translation file, in the closure or not, leaves the attestation fresh', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root);
    await writeRepoFile(root, 'src/locales/fr.json', '{"a":"b"}\n');
    await writeRepoFile(root, 'src/locales/en.json', '{"a":"c"}\n');
    expect((await runCheckOf(root)).unit('core:attestation:Button')!.outcome).toBe('pass');
  });

  it('--platform ios or --core-only on a web+ios repo: the context is still the full one', async () => {
    const root = await makeRepo(FILES);
    const s: Setup = { config: webIosConfig, specs: [WEB_IOS_BUTTON] };
    await recordFresh(root, s);
    for (const platforms of [['ios'], []] as Platform[][]) {
      expect((await runCheckOf(root, { ...s, platforms })).unit('core:attestation:Button')!.outcome, platforms.join()).toBe('pass');
    }
  });

  it('--core-only on a web+ios repo: each adapter gets dependencies() and nothing else, and an iOS closure edit makes the record stale (A12)', async () => {
    const root = await makeRepo({ ...FILES, 'Sources/DesignSystem/Theme.swift': 'theme\n' });
    const s: Setup = { config: webIosConfig, specs: [WEB_IOS_BUTTON], ios: { dependencies: { 'Sources/DesignSystem/Button.swift': ['Sources/DesignSystem/Theme.swift'] } } };
    await recordFresh(root, s);
    const fresh = await runCheckOf(root, { ...s, platforms: [] });
    expect(fresh.unit('core:attestation:Button')!.outcome).toBe('pass');
    for (const a of fresh.adapters) {
      const methods = a.calls.map((c) => c.method);
      expect(methods.length, a.platform).toBeGreaterThan(0);
      expect(new Set(methods), a.platform).toEqual(new Set(['dependencies']));
    }
    await writeRepoFile(root, 'Sources/DesignSystem/Theme.swift', 'theme v2\n');
    const stale = (await runCheckOf(root, { ...s, platforms: [] })).unit('core:attestation:Button')!.findings[0]!;
    expect(stale.rule).toBe('core/attestation-stale');
    expect(stale.message).toContain('file:Sources/DesignSystem/Theme.swift');
  });

  it('seven changed inputs → the first five, then +2 more', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root);
    for (const f of ['specs/components/button.md', 'specs/foundations/color.md', 'PRODUCT.md', 'DESIGN.md', 'src/components/Button.tsx', 'src/components/Icon.tsx', 'src/components/Button.stories.tsx']) {
      await writeRepoFile(root, f, 'changed\n');
    }
    const message = (await runCheckOf(root)).unit('core:attestation:Button')!.findings[0]!.message;
    expect(message).toMatch(/^context changed: (file:[^,]+, ){5}\+2 more; /);
  }, limit(30_000)); // many repos and graph builds: seconds under a loaded runner

  it('a missing-attestation finding keeps its baseline id while the context is unchanged, and gets a new one after Button.tsx changes', async () => {
    const root = await makeRepo(FILES);
    const id = async () => {
      const f = (await runCheckOf(root)).unit('core:attestation:Button')!.findings[0]!;
      return fingerprintAll([f]).get(f)!.id;
    };
    const first = await id();
    expect(await id()).toBe(first);
    await writeRepoFile(root, 'src/components/Button.tsx', 'button v2\n');
    expect(await id()).not.toBe(first);
  });

  it('draft specs, and specs listing only platforms built elsewhere, need no attestation', async () => {
    const root = await makeRepo(FILES);
    const draft = { ...BUTTON, status: 'draft' as const };
    const iosOnly = testSpec({ name: 'Toggle', platforms: ['ios'], file: 'specs/components/toggle.md' });
    expect((await runCheckOf(root, { specs: [draft, iosOnly] })).units).toEqual([]);
  });

  it('invalid records → core/attestation-invalid naming the field', async () => {
    const cases: [string, (r: Attestation) => string, string][] = [
      ['bad JSON', () => '{nope', '(root)'],
      ['an unknown key', (r) => JSON.stringify({ ...r, extra: 1 }), 'extra'],
      ['p1 1', (r) => serializeAttestation({ ...r, findings: { p0: 0, p1: 1 } }), 'findings.p1'],
      ['wrong command order', (r) => serializeAttestation({ ...r, commands: ['harden', 'unslop', 'audit', 'polish', 'audit'] }), 'commands'],
      ["spec 'Card' in button.json", (r) => serializeAttestation({ ...r, spec: 'Card' }), 'spec'],
    ];
    for (const [label, text, field] of cases) {
      const root = await makeRepo(FILES);
      const record = await recordFresh(root);
      await writeRepoFile(root, '.izzy-ds/reviews/button.json', text(record));
      const u = (await runCheckOf(root)).unit('core:attestation:Button')!;
      expect(u.findings[0]?.rule, label).toBe('core/attestation-invalid');
      expect(u.findings[0]!.message, label).toContain(` ${field}: `);
      expect(u.findings[0]!.message, label).toContain(`run ${CLI} attest Button `);
    }
  }, limit(30_000)); // many repos and graph builds: seconds under a loaded runner

  it('no resolver → one error unit core:attestations', async () => {
    const root = await makeRepo(FILES);
    const { units } = await runCheckOf(root, { resolvers: [] });
    expect(units).toEqual([{ unit: 'core:attestations', scope: 'core', stage: 'spec', outcome: 'error', findings: [], detail: 'no token resolver registered' }]);
  });

  it('web dependencies() throwing → one error unit core:attestations naming web:dependencies, also under --platform ios', async () => {
    const root = await makeRepo(FILES);
    for (const s of [{ config: webConfig, specs: [BUTTON] }, { config: webIosConfig, specs: [WEB_IOS_BUTTON], platforms: ['ios'] as Platform[] }]) {
      const { units } = await runCheckOf(root, { ...s, web: { dependencies: new Error('tsc exploded') } });
      expect(units).toHaveLength(1);
      expect(units[0]).toMatchObject({ unit: 'core:attestations', scope: 'core', stage: 'spec', outcome: 'error' });
      expect(units[0]!.detail).toBe('dependency graph errors: web:dependencies: tsc exploded');
    }
  });

  it('is registered in coreChecks as attestations, at the spec stage', () => {
    expect(coreChecks).toContain(attestationCheck);
    expect(attestationCheck.name).toBe('attestations');
    expect(attestationCheck.stage).toBe('spec');
  });
});

// Review round 1. Test inputs as above.
describe('attestation check, review round 1', () => {
  const findingOf = async (root: string, s: Setup = {}) => (await runCheckOf(root, s)).unit('core:attestation:Button')!;

  it('a record reached through a symlinked reviews folder is refused, not read (A01)', async () => {
    const root = await makeRepo({ ...FILES, '.izzy-ds/config.json': '{}' });
    const record = await recordFresh(root);
    await rm(path.join(root, '.izzy-ds/reviews'), { recursive: true });
    await writeRepoFile(root, 'docs/reviews/button.json', serializeAttestation(record));
    await symlink(path.join(root, 'docs/reviews'), path.join(root, '.izzy-ds/reviews'));
    const u = await findingOf(root);
    expect(u.findings[0]?.rule).toBe('core/attestation-invalid');
    expect(u.findings[0]!.message).toContain('.izzy-ds/reviews is a symlink');
  });

  it('a record spelled Button.json is refused on every file system, and so is a child record spelled otherwise (A06)', async () => {
    const root = await makeRepo(FILES);
    const record = await recordFresh(root);
    await rm(path.join(root, '.izzy-ds/reviews/button.json'));
    await writeRepoFile(root, '.izzy-ds/reviews/Button.json', serializeAttestation(record));
    const u = await findingOf(root);
    expect(u.findings[0]?.rule).toBe('core/attestation-invalid');
    expect(u.findings[0]!.message).toContain('.izzy-ds/reviews/Button.json');

    const kids = await makeRepo({ ...FILES, '.izzy-ds/reviews/Icon.json': '{}\n' });
    const parent = { ...BUTTON, builtFrom: ['Icon'] };
    const icon = testSpec({ name: 'Icon', implementations: { web: 'src/components/Icon.tsx' }, file: 'specs/components/icon.md' });
    const b = (await runCheckOf(kids, { specs: [parent, icon] })).unit('core:attestation:Button')!;
    expect(b.outcome).toBe('error');
    expect(b.detail).toContain('.izzy-ds/reviews/Icon.json');
  });

  it('an oversized record is an explicit too-large finding, and an oversized child record an error (A10)', async () => {
    const root = await makeRepo({ ...FILES, '.izzy-ds/reviews/button.json': 'x'.repeat(REVIEW_MAX_BYTES + 1) });
    const u = await findingOf(root);
    expect(u.findings[0]?.rule).toBe('core/attestation-invalid');
    expect(u.findings[0]!.message).toContain('too large');
    const kids = await makeRepo({ ...FILES, '.izzy-ds/reviews/icon.json': 'x'.repeat(REVIEW_MAX_BYTES + 1) });
    const icon = testSpec({ name: 'Icon', implementations: { web: 'src/components/Icon.tsx' }, file: 'specs/components/icon.md' });
    const b = (await runCheckOf(kids, { specs: [{ ...BUTTON, builtFrom: ['Icon'] }, icon] })).unit('core:attestation:Button')!;
    expect(b.outcome).toBe('error');
    expect(b.detail).toContain('too large');
  });

  it('a record repeating a key is invalid (A08)', async () => {
    const root = await makeRepo(FILES);
    const record = await recordFresh(root, {}, { findings: { p0: 0, p1: 0 } });
    const text = serializeAttestation(record).replace('"p1": 0', '"p1": 1, "p1": 0');
    await writeRepoFile(root, '.izzy-ds/reviews/button.json', text);
    const u = await findingOf(root);
    expect(u.findings[0]?.rule).toBe('core/attestation-invalid');
    expect(u.findings[0]!.message).toContain('repeats a key');
  });

  it('web dependencies() returning null is a blocking error naming web, never the own-file fallback (A02)', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root, { web: { dependencies: {} } });
    const u = await findingOf(root, { web: { dependencies: null } });
    expect(u.outcome).toBe('error');
    expect(u.detail).toMatch(/^web: .*could not resolve/);
  });

  it('names the files the adapter could not resolve, sorted, and only repo paths', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root, { web: { dependencies: {} } });
    const u = await findingOf(root, { web: { dependencies: null, unresolved: ['src/z.ts', 'src/a.ts', 'src/z.ts', '/etc/passwd', '../out.ts'] } });
    expect(u.detail).toContain('could not resolve every import closure: unresolved in src/a.ts, src/z.ts (');
    expect(u.detail).not.toContain('passwd');
    expect(u.detail).not.toContain('out.ts');
  });

  it('keeps the named files within a display budget, a long path shortened in its middle (PR #56 review 1, Z09)', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root, { web: { dependencies: {} } });
    const deep = (leaf: string) => `src/${Array.from({ length: 60 }, (_, i) => `level-${i}`).join('/')}/${leaf}.astro`; // test input
    const u = await findingOf(root, { web: { dependencies: null, unresolved: [deep('a'), deep('b'), deep('c'), deep('d')] } });
    const named = /unresolved in (.*) \(a computed import/.exec(u.detail ?? '')?.[1] ?? '';
    expect(named.length).toBeLessThanOrEqual(240);
    expect(named).toMatch(/^src\/level-0\/[^,]*…[^,]*\/level-59\/a\.astro, /); // the head and the file name stay
    expect(named).toMatch(/, and 3 more$/);
  });

  it('counts the display budget in code points, the first path and the separators included (PR #56 review 2, Y11)', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root, { web: { dependencies: {} } });
    // test inputs: paths of supplementary characters, each one code point and two UTF-16 units
    const wide = (leaf: string, n: number) => `src/${'\u{1F600}'.repeat(n)}/${leaf}.astro`;
    const three = [wide('a', 48), wide('b', 48), wide('c', 48)]; // 60 code points, 108 units each
    const u = await findingOf(root, { web: { dependencies: null, unresolved: three } });
    const named = /unresolved in (.*) \(a computed import/u.exec(u.detail ?? '')?.[1] ?? '';
    expect(named).toBe(three.join(', ')); // 184 code points: all three fit
    const first = `src/${Array.from({ length: 21 }, () => '\u{1F600}'.repeat(4)).join('/')}/a.astro`; // 116 code points, 200 UTF-16 units
    const v = await findingOf(root, { web: { dependencies: null, unresolved: [first, wide('b', 48)] } });
    const shown = /unresolved in (.*) \(a computed import/u.exec(v.detail ?? '')?.[1] ?? '';
    expect(shown).toBe(`${first}, ${wide('b', 48)}`); // 178 code points, though 310 UTF-16 units
    expect(Array.from(shown).length).toBeLessThanOrEqual(200);
  });

  it('web options the adapter refuses are a blocking error under --core-only, never the own-file fallback (A03)', async () => {
    const root = await makeRepo(FILES);
    await recordFresh(root, { web: { dependencies: {} } });
    const bad = (): Config => testConfig({ platforms: { web: { ...WEB, options: { surprise: true } } }, outputs: ['web'] });
    const u = await findingOf(root, { config: bad, web: { dependencies: {} }, platforms: [] });
    expect(u.outcome).toBe('error');
    expect(u.detail).toContain('web: platforms.web.options is invalid');
  });

  it('a platform with no dependency resolution (iOS) still falls back to its own file', async () => {
    const root = await makeRepo(FILES);
    const s: Setup = { config: webIosConfig, specs: [WEB_IOS_BUTTON], ios: { dependencies: null } };
    await recordFresh(root, s);
    expect((await findingOf(root, s)).outcome).toBe('pass');
  });
});
