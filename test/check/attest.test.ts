// Review attestations (Plan 2 Task 13; spec §7.6). Every repo, spec, token value and stub here is a labelled test input.
import { chmodSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AttestationError, auditsFor, changedInputs, computeContext, parseAttestation, reviewPath, serializeAttestation, validateCommands,
  type Attestation, type AttestationContext,
} from '../../src/check/attest.js';
import { canonicalJson, createDigester } from '../../src/check/digest.js';
import { getGraph } from '../../src/check/graph.js';
import { prepareAdapters } from '../../src/check/prepare.js';
import { tokenValueDigests } from '../../src/check/token-values.js';
import type { Config } from '../../src/core/config.js';
import { sha256 } from '../../src/core/safe-fs.js';
import type { ResolvedSet, ResolvedToken, Spec } from '../../src/core/seams.js';
import type { Platform } from '../../src/core/types.js';
import { testConfig, testRegistry, testSpec } from '../support/fixtures.js';
import { makeRepo, writeRepoFile } from '../support/repo.js';
import { stubAdapter, type StubInit } from '../support/stub-adapter.js';
import { limit } from '../helpers/limits.js';
import { formsAreOne } from '../support/unicode.js';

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
  name: 'Button',
  builtFrom: ['Icon'],
  tokens: { web: ['color.action.primary'] },
  implementations: { web: 'src/components/Button.tsx' },
  file: 'specs/components/button.md',
});
const ICON = testSpec({ name: 'Icon', implementations: { web: 'src/components/Icon.tsx' }, file: 'specs/components/icon.md' });
const FILES: Record<string, string> = {
  'specs/components/button.md': 'button spec\n',
  'specs/components/icon.md': 'icon spec\n',
  'specs/foundations/color.md': 'colour foundations\n',
  'PRODUCT.md': 'product\n',
  'DESIGN.md': 'design\n',
  'src/components/Button.tsx': 'button\n',
  'src/components/Icon.tsx': 'icon\n',
  'src/components/Button.stories.tsx': 'stories\n',
  'src/components/Card.tsx': 'card\n',
  'src/locales/en.json': '{}\n',
  'src/locales/fr.json': '{}\n',
  'src/generated/tokens.ts': 'generated\n',
};
const WEB_DEPS = { 'src/components/Button.tsx': ['src/components/Icon.tsx', 'src/locales/en.json', 'src/generated/tokens.ts'] };

function token(name: string, value: unknown): ResolvedToken {
  return { name, type: 'color', tier: 'semantic', value };
}
// two permutations, izzy/light and izzy/dark (test input)
function resolvedSet(values: { primary?: [string, string]; unused?: [string, string] } = {}): ResolvedSet {
  const [pl, pd] = values.primary ?? ['#0055ff', '#88aaff'];
  const [ul, ud] = values.unused ?? ['#111111', '#eeeeee'];
  return {
    brands: ['izzy'],
    appearances: ['light', 'dark'],
    defaultPermutation: { brand: 'izzy', appearance: 'light' },
    permutations: [
      { input: { brand: 'izzy', appearance: 'light' }, tokens: new Map([['color.action.primary', token('color.action.primary', pl)], ['color.unused', token('color.unused', ul)]]) },
      { input: { brand: 'izzy', appearance: 'dark' }, tokens: new Map([['color.action.primary', token('color.action.primary', pd)], ['color.unused', token('color.unused', ud)]]) },
    ],
  };
}

interface Setup {
  config?: () => Config;
  specs?: Spec[];
  spec?: Spec;
  web?: StubInit;
  ios?: StubInit;
  resolved?: ResolvedSet;
}
const webConfig = (): Config => testConfig({ platforms: { web: WEB }, outputs: ['web'] });

async function contextOf(root: string, s: Setup = {}): Promise<AttestationContext> {
  const config = (s.config ?? webConfig)(); // a fresh Config each time: the graph is memoised per Config object
  const specs = s.specs ?? [BUTTON, ICON];
  const adapters = [stubAdapter('web', s.web ?? { dependencies: WEB_DEPS }), stubAdapter('ios', s.ios ?? { dependencies: null })];
  const { ready } = prepareAdapters({
    root, cli: 'npx izzy-ds@0.0.0', config, registry: testRegistry(['color.action.primary', 'color.unused']), specs, tier: 'pr', scope: { all: true }, adapters,
  });
  const graph = await getGraph({ root, config, specs, prepared: ready });
  return computeContext({ root, config, spec: s.spec ?? specs[0]!, specs, graph, resolved: s.resolved ?? resolvedSet(), digester: createDigester(root) });
}

function fieldOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AttestationError);
    return (err as AttestationError).field;
  }
  throw new Error('expected an AttestationError');
}

describe('auditsFor and validateCommands', () => {
  it('names the audits of the platforms', () => {
    expect(auditsFor(['web'])).toEqual(['audit']);
    expect(auditsFor(['ios', 'android'])).toEqual(['audit.native']);
    expect(auditsFor(['web', 'ios'])).toEqual(['audit', 'audit.native']);
  });

  it('accepts harden, the audits, unslop, polish and the audits again', () => {
    expect(validateCommands(['harden', 'audit', 'unslop', 'polish', 'audit'], ['web'])).toEqual(['harden', 'audit', 'unslop', 'polish', 'audit']);
    expect(validateCommands(['harden', 'audit', 'audit.native', 'unslop', 'polish', 'audit', 'audit.native'], ['web', 'ios'])).toHaveLength(7);
  });

  it('rejects every other sequence, with field commands', () => {
    const bad: [string[], Platform[]][] = [
      [['harden', 'unslop', 'polish', 'audit'], ['web']],
      [['harden', 'audit', 'unslop', 'polish'], ['web']],
      [['harden', 'audit', 'polish', 'audit'], ['web']],
      [['harden', 'unslop', 'audit', 'polish', 'audit'], ['web']],
      [['harden', 'audit.native', 'unslop', 'polish', 'audit.native'], ['web']],
    ];
    for (const [commands, platforms] of bad) expect(fieldOf(() => validateCommands(commands, platforms)), commands.join(' ')).toBe('commands');
  });
});

describe('reviewPath', () => {
  it('is the kebab name under .izzy-ds/reviews, from a name or a spec', () => {
    expect(reviewPath('TextField')).toBe('.izzy-ds/reviews/text-field.json');
    expect(reviewPath(testSpec({ name: 'TextField' }))).toBe('.izzy-ds/reviews/text-field.json');
  });
});

describe('tokenValueDigests', () => {
  it('digests every permutation sorted by brand then appearance, a missing value as null', () => {
    const set = resolvedSet();
    const d = tokenValueDigests(set, ['color.action.primary', 'color.nowhere']);
    expect(d['color.action.primary']).toBe(sha256(JSON.stringify([['izzy', 'dark', '#88aaff'], ['izzy', 'light', '#0055ff']])));
    expect(d['color.nowhere']).toBe(sha256(JSON.stringify([['izzy', 'dark', null], ['izzy', 'light', null]])));
  });
});

describe('computeContext', () => {
  it('files keys: the spec, foundations, PRODUCT.md, DESIGN.md, the closure and galleries, without translations or generated files', async () => {
    const root = await makeRepo(FILES);
    const ctx = await contextOf(root);
    expect(Object.keys(ctx.files).sort()).toEqual(
      [
        'specs/components/button.md', 'specs/foundations/color.md', 'PRODUCT.md', 'DESIGN.md',
        'src/components/Button.tsx', 'src/components/Icon.tsx', 'src/components/Button.stories.tsx',
      ].sort(),
    );
    expect(ctx.tokens).toEqual(tokenValueDigests(resolvedSet(), ['color.action.primary']));
    expect(ctx.digest).toBe(sha256(JSON.stringify({ children: ctx.children, files: Object.fromEntries(Object.entries(ctx.files).sort()), tokens: ctx.tokens })));
  });

  // issue #277: `generated` holds one Unicode form of the folder's name, the disk the other
  it.runIf(formsAreOne()).each([['ge\u0301ne\u0301re\u0301', 'g\u00e9n\u00e9r\u00e9'], ['g\u00e9n\u00e9r\u00e9', 'ge\u0301ne\u0301re\u0301']])('leaves out a generated file listed under %j when the config holds %j', async (disk, typed) => {
    const file = `src/${disk}/tokens.ts`;
    const root = await makeRepo({ ...FILES, [file]: 'generated\n' });
    const web = { dependencies: { 'src/components/Button.tsx': [file] } };
    const keys = async (generated: string[]) => Object.keys((await contextOf(root, { web, config: () => testConfig({ platforms: { web: { ...WEB, generated } }, outputs: ['web'] }) })).files);
    expect(await keys(['src/other/**'])).toContain(file);
    expect(await keys([`src/${typed}/**`])).not.toContain(file);
  });

  it('the digest is identical across two computations', async () => {
    const root = await makeRepo(FILES);
    expect((await contextOf(root)).digest).toBe((await contextOf(root)).digest);
  });

  it('the digest is the same for the same tree in two different folders (no absolute path, time or locale in it)', async () => {
    const a = await makeRepo(FILES);
    const b = await makeRepo(FILES);
    expect(a).not.toBe(b);
    const [ca, cb] = [await contextOf(a), await contextOf(b)];
    expect(ca).toEqual(cb);
    expect(JSON.stringify(ca)).not.toContain(a);
  });

  it('the digest changes for each input of the reviewed context', async () => {
    const root = await makeRepo(FILES);
    const before = (await contextOf(root)).digest;
    for (const file of [
      'specs/components/button.md', 'specs/foundations/color.md', 'PRODUCT.md', 'DESIGN.md',
      'src/components/Button.tsx', 'src/components/Icon.tsx', 'src/components/Button.stories.tsx',
    ]) {
      const r = await makeRepo({ ...FILES, [file]: `${FILES[file]}changed\n` });
      expect((await contextOf(r)).digest, file).not.toBe(before);
    }
    const dark = await contextOf(root, { resolved: resolvedSet({ primary: ['#0055ff', '#000000'] }) });
    expect(dark.digest).not.toBe(before);
    expect(changedInputs(await contextOf(root), dark)).toEqual(['token:color.action.primary']);
    await writeRepoFile(root, '.izzy-ds/reviews/icon.json', '{}\n');
    expect((await contextOf(root)).digest).not.toBe(before);
  }, limit(30_000)); // many repos and graph builds: seconds under a loaded runner

  it('the digest stays the same for an unreferenced token, Card.tsx and the translation files', async () => {
    const root = await makeRepo(FILES);
    const before = (await contextOf(root)).digest;
    expect((await contextOf(root, { resolved: resolvedSet({ unused: ['#000000', '#000000'] }) })).digest).toBe(before);
    for (const file of ['src/components/Card.tsx', 'src/locales/en.json', 'src/locales/fr.json']) {
      const r = await makeRepo({ ...FILES, [file]: `${FILES[file]}changed\n` });
      expect((await contextOf(r)).digest, file).toBe(before);
    }
  }, limit(30_000)); // many repos and graph builds: seconds under a loaded runner

  it('ios unresolved: the only ios file is the implementation file', async () => {
    const root = await makeRepo({ ...FILES, 'Sources/DesignSystem/Button.swift': 'swift\n', 'Sources/DesignSystem/Other.swift': 'swift\n' });
    const button = { ...BUTTON, platforms: ['web' as const, 'ios' as const], implementations: { ...BUTTON.implementations, ios: 'Sources/DesignSystem/Button.swift' } };
    const ctx = await contextOf(root, {
      config: () => testConfig({ platforms: { web: WEB, ios: IOS }, outputs: ['web', 'ios'] }),
      specs: [button, ICON],
    });
    expect(Object.keys(ctx.files).filter((f) => f.startsWith('Sources/'))).toEqual(['Sources/DesignSystem/Button.swift']);
  });

  it("children: 'missing' with no review file and for a dangling name", async () => {
    const root = await makeRepo(FILES);
    const ctx = await contextOf(root, { specs: [{ ...BUTTON, builtFrom: ['Icon', 'Ghost'] }, ICON] });
    expect(ctx.children).toEqual({ Ghost: 'missing', Icon: 'missing' });
  });

  it('a built-from cycle reads only the direct children (Review Focus 4)', async () => {
    const root = await makeRepo({ ...FILES, '.izzy-ds/reviews/icon.json': 'icon review\n', '.izzy-ds/reviews/button.json': 'button review\n' });
    const icon = { ...ICON, builtFrom: ['Button'] };
    const specs = [BUTTON, icon];
    expect((await contextOf(root, { specs, spec: BUTTON })).children).toEqual({ Icon: sha256('icon review\n') });
    expect((await contextOf(root, { specs, spec: icon })).children).toEqual({ Button: sha256('button review\n') });
  });
  it('an implementation file named __proto__ is an own key, and editing it changes the digest (A07)', async () => {
    const proto = { ...BUTTON, builtFrom: [], implementations: { web: '__proto__' } };
    const root = await makeRepo({ ...FILES, ['__proto__']: 'one\n' });
    const before = await contextOf(root, { specs: [proto], web: { dependencies: {} } });
    expect(Object.hasOwn(before.files, '__proto__')).toBe(true);
    await writeRepoFile(root, '__proto__', 'two\n');
    expect((await contextOf(root, { specs: [proto], web: { dependencies: {} } })).digest).not.toBe(before.digest);
  });
});

// issue #121: a digest over the foundations it could read would record a review of all of them
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('computeContext refuses a foundations folder it cannot list, and names it', async () => {
  const root = await makeRepo(FILES);
  const dir = path.join(root, 'specs/foundations');
  chmodSync(dir, 0o000);
  try {
    const err = await contextOf(root).then(() => undefined, (e: unknown) => e);
    expect(err).toBeInstanceOf(AttestationError);
    expect((err as Error).message).toBe(
      "foundations: specs/foundations can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx specs/foundations from the repository root), then check again",
    );
  } finally {
    chmodSync(dir, 0o755);
  }
});

describe('changedInputs', () => {
  it('lists the sorted labels that differ or appear on one side only', async () => {
    const root = await makeRepo(FILES);
    const before = await contextOf(root);
    await writeRepoFile(root, 'src/components/Button.tsx', 'button v2\n');
    const after = await contextOf(root, { resolved: resolvedSet({ primary: ['#0055ff', '#000000'] }) });
    expect(changedInputs(before, after)).toEqual(['file:src/components/Button.tsx', 'token:color.action.primary']);
    const extra: AttestationContext = { ...after, children: { ...after.children, Ghost: 'missing' } };
    expect(changedInputs(after, extra)).toEqual(['child:Ghost']);
  });
});

// a context whose digest is the canonical hash of its maps (test input)
function withDigest(maps: Omit<AttestationContext, 'digest'>): AttestationContext {
  return { digest: sha256(canonicalJson(maps)), ...maps };
}

describe('parseAttestation and serializeAttestation', () => {
  const record: Attestation = {
    version: 1,
    spec: 'Button',
    date: '2026-10-26',
    impeccable: '4.7.0',
    commands: ['harden', 'audit', 'unslop', 'polish', 'audit'],
    findings: { p0: 0, p1: 0 },
    context: withDigest({ files: { 'src/components/Button.tsx': `sha256:${'b'.repeat(64)}` }, tokens: { 'color.action.primary': `sha256:${'c'.repeat(64)}` }, children: { Icon: 'missing' } }),
  };
  const json = (over: Record<string, unknown>): string => JSON.stringify({ ...record, ...over });

  it('round-trips, with two-space indentation, one final newline and the type order of keys', () => {
    const text = serializeAttestation(record);
    expect(text.endsWith('}\n')).toBe(true);
    expect(text.endsWith('\n\n')).toBe(false);
    expect(text.split('\n')[1]).toBe('  "version": 1,');
    expect(Object.keys(JSON.parse(text) as object)).toEqual(['version', 'spec', 'date', 'impeccable', 'commands', 'findings', 'context']);
    expect(Object.keys((JSON.parse(text) as Attestation).context)).toEqual(['digest', 'files', 'tokens', 'children']);
    expect(parseAttestation(text)).toEqual(record);
  });

  it('rejects bad records, naming the field', () => {
    expect(fieldOf(() => parseAttestation(json({ extra: 1 })))).toBe('extra');
    expect(fieldOf(() => parseAttestation(json({ date: '26/10/2026' })))).toBe('date');
    expect(fieldOf(() => parseAttestation(json({ impeccable: 'latest' })))).toBe('impeccable');
    expect(fieldOf(() => parseAttestation(json({ findings: { p0: 0, p1: -1 } })))).toBe('findings.p1');
    expect(fieldOf(() => parseAttestation(json({ context: { ...record.context, files: { '/etc/x': 'missing' } } })))).toBe('context.files./etc/x');
    expect(fieldOf(() => parseAttestation('{not json'))).toBe('(root)');
  });
  it('a stored digest that is not the hash of the stored maps is invalid (A09)', () => {
    for (const ctx of [
      { ...record.context, files: {} },
      { ...record.context, tokens: {} },
      { ...record.context, children: {} },
      { ...record.context, digest: `sha256:${'a'.repeat(64)}` },
    ]) {
      expect(fieldOf(() => parseAttestation(json({ context: ctx })))).toBe('context.digest');
    }
  });

  it('keeps a __proto__ key as an own entry through parse and serialise (A07)', () => {
    const files = JSON.parse(`{"__proto__":"sha256:${'d'.repeat(64)}","src/a.tsx":"missing"}`) as Record<string, string>;
    const a: Attestation = { ...record, context: withDigest({ files, tokens: {}, children: {} }) };
    const back = parseAttestation(serializeAttestation(a));
    expect(Object.hasOwn(back.context.files, '__proto__')).toBe(true);
    expect(Object.keys(back.context.files)).toEqual(['__proto__', 'src/a.tsx']);
    expect(back.context.files['__proto__']).toBe(`sha256:${'d'.repeat(64)}`);
  });
  it('a key repeated at any depth makes the record invalid (A08)', () => {
    const text = serializeAttestation(record).replace('"p1": 0', '"p1": 1, "p1": 0');
    expect(text).toContain('"p1": 1, "p1": 0');
    expect(fieldOf(() => parseAttestation(text))).toBe('(root)');
    expect(() => parseAttestation(text)).toThrow(/repeats a key/);
  });
});
