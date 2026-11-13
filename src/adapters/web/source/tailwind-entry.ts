// The Tailwind entry of a run (Plan 4 Task 22). The stylesheets it imports join the source stage's scope from what the
// confined loader resolves compiling it (PR #14 row 3, re-review 1; files.ts withResolvedStylesheets). No import of
// files.ts here: files.ts calls this.
import postcss, { type Root } from 'postcss';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { WebOptions } from '../options.js';
import type { WebProject } from '../project.js';
import { asciiLower } from './css-tokens.js';
import { cssIdentName } from './css-ident.js';

export type TailwindEntry = { entry: string } | { notRun: string } | null;

/** A stylesheet that imports Tailwind: a top-level `@import "tailwindcss…"` or `@tailwind utilities`. */
export function importsTailwind(css: string): boolean {
  if (!/@(?:import|tailwind)\b/i.test(css)) return false;
  let root: Root;
  try {
    root = postcss.parse(css, { map: false });
  } catch {
    return false; // stylelint reports the file
  }
  return root.nodes.some((n) => {
    if (n.type !== 'atrule') return false;
    const name = asciiLower(cssIdentName(n.name));
    if (name === 'tailwind') return /^utilities\b/i.test(n.params.trim());
    if (name !== 'import') return false;
    const target = importTarget(n.params);
    return target === 'tailwindcss' || target?.startsWith('tailwindcss/') === true;
  });
}

const importTarget = (params: string): string | undefined => /^(?:url\(\s*)?["']([^"']+)["']/.exec(params.trim())?.[1];

/**
 * The project's Tailwind entry: `platforms.web.options.tailwindEntry`, or the one stylesheet among `sheets` (the whole
 * source set's) that imports Tailwind. Several, or none while package.json lists tailwindcss: a not-run detail. None
 * otherwise: null, the project doesn't use Tailwind.
 */
export async function findTailwindEntry(
  ctx: AdapterContext<WebOptions>,
  p: Pick<WebProject, 'tailwindListed'>,
  sheets: readonly string[],
  read: (file: string) => Promise<string | undefined>,
): Promise<TailwindEntry> {
  if (ctx.options.tailwindEntry !== undefined) return { entry: ctx.options.tailwindEntry };
  const found: string[] = [];
  for (const f of sheets.filter((s) => /\.(?:css|pcss|postcss)$/i.test(s))) {
    const text = await read(f);
    if (text !== undefined && importsTailwind(text)) found.push(f);
  }
  if (found.length === 1) return { entry: found[0]! };
  if (found.length > 1) {
    const named = found.slice(0, 3).join(', ') + (found.length > 3 ? `, and ${found.length - 3} more` : '');
    return { notRun: `several stylesheets import tailwindcss (${named}); name the one your app loads in platforms.web.options.tailwindEntry` };
  }
  if (p.tailwindListed) {
    const pkg = ctx.config.packageDir === '.' ? 'package.json' : `${ctx.config.packageDir}/package.json`;
    return {
      notRun: `tailwindcss is in ${pkg} but no source stylesheet imports it, so no Tailwind class was judged; add that stylesheet to platforms.web.source or name it in platforms.web.options.tailwindEntry`,
    };
  }
  return null;
}


/** `readTextSafe` through a run's text cache; undefined for a file that can't be read. */
export function cachedReader(root: string, texts: Map<string, string>): (file: string) => Promise<string | undefined> {
  return async (file) => {
    if (texts.has(file)) return texts.get(file);
    try {
      const text = await readTextSafe(root, file);
      texts.set(file, text);
      return text;
    } catch {
      return undefined;
    }
  };
}
