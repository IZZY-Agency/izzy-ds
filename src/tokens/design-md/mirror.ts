// The DESIGN.md mirror (W1 Next.js run, M3). impeccable looks for a file's DESIGN.md from its folder up to the nearest
// package.json (impeccable-design.ts), so from a web app in a packageDir below the root it never reaches the root
// DESIGN.md, and a hand copy placed there goes stale silently. In a home that checks a web app below its root,
// `izzy-ds build` writes the same bytes to `<packageDir>/DESIGN.md` as a generated file, so freshness covers it, and
// the sidecar beside it: impeccable reads `.impeccable/design.json` next to the DESIGN.md it finds (`impeccable detect
// --help`: --no-design-system "Do not load local DESIGN.md / .impeccable/design.json context").
import type { Config } from '../../core/config.js';
import { homeLayout } from '../../core/layout.js';

export interface DesignMdMirror {
  design: string; // <packageDir>/DESIGN.md
  sidecar: string; // <packageDir>/.impeccable/design.json
}

/** The mirror's two paths when the repo is a home with a web app below its root, else null. */
export function designMdMirror(config: Pick<Config, 'role' | 'packageDir' | 'platforms'>): DesignMdMirror | null {
  if (config.role === 'consumer' || config.packageDir === '.' || config.platforms.web === undefined) return null;
  const layout = homeLayout(config);
  return { design: `${config.packageDir}/${layout.design}`, sidecar: `${config.packageDir}/${layout.sidecar}` };
}
