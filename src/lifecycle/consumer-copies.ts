// A consumer's generated copies of the home's files outside HOME_DIR (spec §9.4; progress.md's monorepo ruling, PR #21
// review): one list for sync's plan (home/sync.ts), the home check (home/artifact.ts) and the plan engine's ownership
// (plan/ownership.ts), which may let only sync write them. It imports only core/, so all three can import it.
import type { Config } from '../core/config.js';
import { homeLayout } from '../core/layout.js';

/**
 * Each copy with the artifact path it copies (`from`): PRODUCT.md, DESIGN.md and the sidecar at the repo root, where
 * impeccable's skill reads them; and when packageDir is below the root, DESIGN.md and the sidecar again at
 * `<packageDir>/` (design-md/mirror.ts's layout), where impeccable's detector finds them from the web app.
 */
export function consumerCopies(config: Pick<Config, 'packageDir'>): { at: string; from: string }[] {
  const both = homeLayout({ role: 'both' });
  const copies = [both.product, both.design, both.sidecar].map((p) => ({ at: p, from: p }));
  if (config.packageDir !== '.') for (const p of [both.design, both.sidecar]) copies.push({ at: `${config.packageDir}/${p}`, from: p });
  return copies;
}
