// The DESIGN.md mirror (W1 Next.js run, M3). impeccable looks for a file's DESIGN.md from its folder up to the nearest
// package.json (impeccable-design.ts), so from a web app in a packageDir below the root it never reaches the root
// DESIGN.md, and a hand copy placed there goes stale silently. In a home that checks a web app below its root,
// `izzy-ds build` writes the same bytes to `<packageDir>/DESIGN.md` as a generated file, so freshness covers it.
import type { Config } from '../../core/config.js';

/** `<packageDir>/DESIGN.md` when the repo is a home with a web app below its root, else null. */
export function designMdMirror(config: Pick<Config, 'role' | 'packageDir' | 'platforms'>): string | null {
  if (config.role === 'consumer' || config.packageDir === '.' || config.platforms.web === undefined) return null;
  return `${config.packageDir}/DESIGN.md`;
}
