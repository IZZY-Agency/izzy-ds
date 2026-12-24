// WCAG 2.2 contrast for the text/surface pairs in tokens/contrast.json, in every brand x appearance permutation.
import type { CoreCheck, ResolvedSet } from '../core/seams.js';
import { readTextSafe } from '../core/safe-fs.js';
import type { CheckUnitResult, Finding } from '../core/types.js';
import { z } from 'zod';
import { homeCheck } from './check-support.js';
import { contrastRatio, toSrgb, type DtcgColor } from './color.js';
import { KitFileError } from './errors.js';

export const CONTRAST_PATH = 'tokens/contrast.json';
export type ContrastUse = 'body' | 'large-text' | 'ui';
export interface ContrastPair {
  foreground: string;
  background: string;
  use: ContrastUse;
}

// WCAG 2.2 success criteria 1.4.3 / 1.4.6 (text) and 1.4.11 (non-text).
export const THRESHOLDS: Record<'AA' | 'AAA', Record<ContrastUse, number>> = {
  AA: { body: 4.5, 'large-text': 3, ui: 3 },
  AAA: { body: 7, 'large-text': 4.5, ui: 3 },
};

const fileSchema = z.strictObject({
  version: z.literal(1),
  pairs: z
    .array(z.strictObject({ foreground: z.string().min(1), background: z.string().min(1), use: z.enum(['body', 'large-text', 'ui']) }))
    .min(1),
});

const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;

/** The pairs of tokens/contrast.json, or null when the file is absent. Validates the schema only. */
export async function loadContrastPairs(root: string): Promise<ContrastPair[] | null> {
  let text: string;
  try {
    text = await readTextSafe(root, CONTRAST_PATH);
  } catch (err) {
    if (codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR') return null;
    throw new KitFileError(CONTRAST_PATH, '(file)', `can't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (err) {
    throw new KitFileError(CONTRAST_PATH, '(file)', `is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const field = issue.path.reduce<string>((acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc ? `${acc}.${String(p)}` : String(p)), '') || '(file)';
    throw new KitFileError(CONTRAST_PATH, field, issue.message);
  }
  return parsed.data.pairs;
}

// Floored to 2 dp (the epsilon absorbs binary noise), but a failing ratio never prints as the threshold itself.
export const floor2 = (n: number, need: number): string => {
  const printed = Math.floor(n * 100 + 1e-9) / 100;
  return (printed >= need ? need - 0.01 : printed).toFixed(2);
};

export function checkContrast(set: ResolvedSet, pairs: ContrastPair[], level: 'AA' | 'AAA'): CheckUnitResult[] {
  // Names and types are the same in every permutation (Task 3), so any one permutation answers "is this a colour token".
  const first = set.permutations[0]?.tokens;
  const units: CheckUnitResult[] = [];
  const bad = new Set<number>();
  pairs.forEach((p, i) => {
    for (const field of ['foreground', 'background'] as const) {
      const t = first?.get(p[field]);
      if (t && t.type === 'color' && t.tier !== 'primitive') continue;
      bad.add(i);
      units.push({
        unit: `core:contrast:${p.foreground}~${p.background}`,
        scope: 'core',
        stage: 'spec',
        outcome: 'error',
        findings: [],
        detail: `${CONTRAST_PATH}: pairs[${i}].${field}: ${p[field]} is not a semantic or component colour token`,
      });
      return; // one unit per bad pair
    }
  });

  for (const { input, tokens } of set.permutations) {
    const where = `${input.brand}/${input.appearance}`;
    for (const [i, p] of pairs.entries()) {
      if (bad.has(i)) continue;
      const pairName = `${p.foreground}~${p.background}`;
      const fg = toSrgb(tokens.get(p.foreground)!.value as DtcgColor);
      const bg = toSrgb(tokens.get(p.background)!.value as DtcgColor);
      const need = THRESHOLDS[level][p.use];
      let message: string | null = null;
      if (bg.alpha < 1) message = `background ${p.background} is translucent; contrast needs an opaque surface`;
      else {
        const ratio = contrastRatio(fg, bg);
        if (!(ratio >= need)) {
          message = `${p.foreground} on ${p.background} is ${floor2(ratio, need)}:1 in ${where}; ${p.use} needs ${need}:1 (WCAG 2.2 ${level})`;
        }
      }
      const findings: Finding[] =
        message === null
          ? []
          : [
              {
                rule: 'core/contrast',
                scope: 'core',
                stage: 'spec',
                file: CONTRAST_PATH,
                symbol: pairName,
                snippet: `${p.foreground} on ${p.background} @ ${where}`,
                message,
              },
            ];
      units.push({
        unit: `core:contrast:${where}:${pairName}`,
        scope: 'core',
        stage: 'spec',
        outcome: message === null ? 'pass' : 'fail',
        findings,
      });
    }
  }
  return units;
}

export const contrastCheck: CoreCheck = homeCheck('tokens-contrast', 'spec', 'core:contrast', async (ctx, source) => {
  const pairs = await loadContrastPairs(ctx.root);
  if (pairs === null) {
    return [{ unit: 'core:contrast', scope: 'core', stage: 'spec', outcome: 'not-run', findings: [], detail: `${CONTRAST_PATH} is missing; strict needs the pairs it declares (see the setup guide)` }];
  }
  return checkContrast(source.set, pairs, ctx.config.a11yLevel);
});
