// Pinned token values (tokens/tests/*.json), compared with the resolved value in every brand x appearance permutation.
import { readdir } from 'node:fs/promises';
import { z } from 'zod';
import { readTextSafe, resolveInside } from '../core/safe-fs.js';
import type { CoreCheck, ResolvedSet } from '../core/seams.js';
import type { CheckUnitResult, Finding } from '../core/types.js';
import { homeCheck } from './check-support.js';
import { toHex, type DtcgColor } from './color.js';
import { KitFileError } from './errors.js';

export const EXPECTED_DIR = 'tokens/tests';
export interface ExpectedCase {
  file: string; // repo-relative POSIX
  brand: string;
  appearance: string;
  tokens: Record<string, unknown>;
}

const fileSchema = z.strictObject({
  version: z.literal(1),
  cases: z.array(z.strictObject({ brand: z.string().min(1), appearance: z.string().min(1), tokens: z.record(z.string(), z.unknown()) })).min(1),
});

const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const HEX = /^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The cases of every tokens/tests/*.json, sorted by file name. An absent directory gives []; an invalid file is a KitFileError. */
export async function loadExpectedCases(root: string): Promise<ExpectedCase[]> {
  let names: string[];
  try {
    const entries = await readdir(await resolveInside(root, EXPECTED_DIR), { withFileTypes: true });
    names = entries.filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name);
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return [];
    throw new KitFileError(EXPECTED_DIR, '(directory)', `can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const cases: ExpectedCase[] = [];
  for (const name of names) {
    const file = `${EXPECTED_DIR}/${name}`;
    let json: unknown;
    try {
      json = JSON.parse(await readTextSafe(root, file));
    } catch (err) {
      const why = err instanceof SyntaxError ? `is not valid JSON: ${err.message}` : `can't be read: ${err instanceof Error ? err.message : String(err)}`;
      throw new KitFileError(file, '(file)', why);
    }
    const parsed = fileSchema.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const field = issue.path.reduce<string>((acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc ? `${acc}.${String(p)}` : String(p)), '') || '(file)';
      throw new KitFileError(file, field, issue.message);
    }
    for (const c of parsed.data.cases) cases.push({ file, brand: c.brand, appearance: c.appearance, tokens: c.tokens });
  }
  return cases;
}

// Key order never matters for a DTCG value.
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

const finding = (file: string, where: string, token: string, message: string): Finding => ({
  rule: 'core/expected-output',
  scope: 'core',
  stage: 'spec',
  file,
  symbol: where,
  snippet: token,
  message,
});

export function compareExpected(set: ResolvedSet, cases: ExpectedCase[]): CheckUnitResult[] {
  const known = new Set(set.permutations.map((p) => `${p.input.brand}/${p.input.appearance}`));
  const byPerm = new Map<string, ExpectedCase[]>();
  for (const c of cases) {
    const key = `${c.brand}/${c.appearance}`;
    const list = byPerm.get(key);
    if (list) list.push(c);
    else byPerm.set(key, [c]);
  }
  const units: CheckUnitResult[] = [];
  for (const { input, tokens } of set.permutations) {
    const where = `${input.brand}/${input.appearance}`;
    const unit = `core:expected:${where}`;
    const mine = byPerm.get(where);
    if (!mine) {
      units.push({ unit, scope: 'core', stage: 'spec', outcome: 'not-run', findings: [], detail: `no expected-output test for ${where}` });
      continue;
    }
    const findings: Finding[] = [];
    const seen = new Set<string>();
    const dup = new Set<string>();
    for (const c of mine) {
      for (const [name, expected] of Object.entries(c.tokens)) {
        if (seen.has(name)) {
          if (!dup.has(name)) findings.push(finding(c.file, where, name, `${name} in ${where} is pinned more than once`));
          dup.add(name);
          continue;
        }
        seen.add(name);
        const token = tokens.get(name);
        if (!token) {
          findings.push(finding(c.file, where, name, `${name} in ${where} is not a token, expected ${JSON.stringify(expected)}`));
          continue;
        }
        const isHex = token.type === 'color' && typeof expected === 'string' && HEX.test(expected);
        const actual = isHex ? toHex(token.value as DtcgColor) : JSON.stringify(token.value);
        const ok = isHex ? actual === (expected as string).toLowerCase() : deepEqual(token.value, expected);
        if (!ok) findings.push(finding(c.file, where, name, `${name} in ${where} is ${actual}, expected ${isHex ? (expected as string) : JSON.stringify(expected)}`));
      }
    }
    units.push({ unit, scope: 'core', stage: 'spec', outcome: findings.length ? 'fail' : 'pass', findings });
  }
  for (const [key, list] of byPerm) {
    if (known.has(key)) continue;
    const findings = [...new Set(list.map((c) => c.file))].map((file) => finding(file, key, key, `${file} tests unknown permutation ${key}`));
    units.push({ unit: `core:expected:${key}`, scope: 'core', stage: 'spec', outcome: 'fail', findings });
  }
  return units;
}

export const expectedOutputCheck: CoreCheck = homeCheck('tokens-expected-output', 'spec', 'core:expected', async (ctx, source) =>
  compareExpected(source.set, await loadExpectedCases(ctx.root)),
);
