// The Tailwind entry of a run and its import closure (Plan 4 Task 22; PR #14 row 3). Found before anything else is
// checked, so the entry and every repo stylesheet it imports are in the source stage's scope (stylelint, `@apply`,
// `@source inline` sites), whatever the source globs say. No import of files.ts here: files.ts calls this.
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import postcss, { type Root } from 'postcss';
import type { AdapterContext } from '../../../core/adapter.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { WebOptions } from '../options.js';
import type { WebProject } from '../project.js';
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
    const name = cssIdentName(n.name).toLowerCase();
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

const within = (dir: string, file: string) => {
  const rel = path.relative(dir, file);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const realOr = (file: string): string | null => {
  try {
    return realpathSync.native(file);
  } catch {
    return null;
  }
};

/**
 * The entry and every repo stylesheet it reaches through relative `@import` / `@reference`, repo-relative POSIX, the
 * entry first. A package import (a bare or `#` id) isn't the project's source and isn't followed; neither is a file
 * outside the repo, which the compile refuses itself. `.css` is tried after a name without it, as Tailwind does.
 */
export async function entryClosure(root: string, entry: string, read: (file: string) => Promise<string | undefined>): Promise<string[]> {
  const repo = realOr(root) ?? root;
  const out: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (out.includes(file)) continue;
    out.push(file);
    const text = await read(file);
    if (text === undefined || !/@(?:import|reference)\b/i.test(text)) continue;
    let parsed: Root;
    try {
      parsed = postcss.parse(text, { map: false });
    } catch {
      continue; // stylelint reports it
    }
    parsed.walkAtRules((rule) => {
      const name = cssIdentName(rule.name).toLowerCase();
      if (name !== 'import' && name !== 'reference') return;
      const target = importTarget(rule.params);
      if (target === undefined || !(target.startsWith('.') || target.startsWith('/'))) return;
      const plain = path.resolve(path.dirname(path.join(root, file)), target);
      const abs = realOr(plain) === null && realOr(`${plain}.css`) !== null ? `${plain}.css` : plain;
      const real = realOr(abs);
      if (real === null || !within(repo, real) || !within(root, abs)) return;
      try {
        if (!statSync(real).isFile()) return;
      } catch {
        return;
      }
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (!out.includes(rel) && !queue.includes(rel)) queue.push(rel);
    });
  }
  return out;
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
