import path from 'node:path';
import { z } from 'zod';
import type { Config } from '../../core/config.js';
import { isRepoPath } from '../../core/safe-fs.js';

export type GallerySpec =
  | { kind: 'states-route'; index: string; page: string } // URL paths; page has {locale} {component} {state} {brand} {appearance} {direction}
  | { kind: 'storybook'; configDir: string; staticDir: string }; // relative to packageDir
export interface RenderedOptions {
  build: string[] | null;
  serve: string[] | null; // argv, cwd = packageDir; required for states-route
  baseUrl: string | null; // http://localhost:<port> or http://127.0.0.1:<port>; required for states-route
  startTimeoutMs: number;
  gallery: GallerySpec;
  routes: string[]; // URL templates with {locale}
}
export interface CatalogSpec {
  path: string; // relative to packageDir, contains '{locale}'
  keep: string[]; // property names copied verbatim
}
export interface WebOptions {
  i18n: { catalogs: CatalogSpec[]; pseudoLocale: string | null };
  rendered: RenderedOptions | null;
  // the compiled check (Task 4): Sass/Less load paths, and files injected before every entry and block (as Vite's
  // additionalData), all repo-relative POSIX; and one compile's deadline in seconds (PR #13 row 10)
  preprocessor?: { loadPaths: string[]; prepend: string[]; timeoutSeconds: number };
  // the Tailwind check (Task 22): the stylesheet that imports tailwindcss, repo-relative POSIX (absent: the one source
  // stylesheet that does); and the project's own class helpers, read like clsx beside the common ones
  tailwindEntry?: string;
  classHelpers?: string[];
}
export interface WebOutputOptions {
  tailwind: boolean;
}

// A relative path inside the package: not absolute, no `..` segment, no backslash.
const relPath = z.string().min(1).refine(
  (p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..') && !/^[A-Za-z]:/.test(p),
  { message: 'must be a relative path inside the package, without ".."' },
);
const argv = z.array(z.string().min(1)).min(1);
// a port from 1 to 65535: any other can't be polled, so no server is started for it (PR #47 review W03)
const baseUrl = z.string().regex(/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/, {
  message: 'must be http://localhost:<port> or http://127.0.0.1:<port>',
}).refine((u) => {
  const port = Number(u.slice(u.lastIndexOf(':') + 1));
  return port >= 1 && port <= 65535;
}, { message: 'must name a port from 1 to 65535' });
const urlPath = z.string().refine((p) => p.startsWith('/'), { message: 'must be a URL path starting with "/"' });

const gallery = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('states-route'), index: urlPath, page: urlPath }),
  z.strictObject({ kind: z.literal('storybook'), configDir: relPath, staticDir: relPath }),
]);

const rendered = z
  .strictObject({
    build: argv.nullable().default(null),
    serve: z.array(z.string().min(1)).nullable().default(null),
    baseUrl: baseUrl.nullable().default(null),
    startTimeoutMs: z.number().int().positive().default(120000),
    gallery,
    routes: z.array(z.string()).default([]),
  })
  .superRefine((r, ctx) => {
    if (r.gallery.kind === 'storybook') {
      if (r.baseUrl !== null) {
        ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'must be null for a storybook gallery: the static server picks a port' });
      }
      return;
    }
    if (r.serve === null || r.serve.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['serve'], message: 'is required for a states-route gallery: give the argv that serves the app' });
    }
    if (r.baseUrl === null) {
      ctx.addIssue({ code: 'custom', path: ['baseUrl'], message: 'is required for a states-route gallery' });
    }
  });

const catalog = z.strictObject({
  path: relPath.refine((p) => p.includes('{locale}'), { message: 'must contain "{locale}"' }),
  keep: z.array(z.string().min(1)).default([]),
});

export const webOptionsSchema: z.ZodType<WebOptions> = z.strictObject({
  i18n: z
    .strictObject({
      catalogs: z.array(catalog).default([]),
      pseudoLocale: z.string().min(1).nullable().default(null),
    })
    .default({ catalogs: [], pseudoLocale: null }),
  rendered: rendered.nullable().default(null),
  preprocessor: z
    .strictObject({
      loadPaths: z.array(z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' })).default([]),
      prepend: z.array(z.string().refine(isRepoPath, { message: 'must be a repo-relative POSIX path' })).default([]),
      timeoutSeconds: z.number().int().min(1).max(600).default(60),
    })
    .optional(),
  tailwindEntry: z
    .string()
    .refine(isRepoPath, { message: 'must be a repo-relative POSIX path' })
    .refine((p) => /\.(?:css|pcss|postcss)$/i.test(p), { message: 'must be a .css, .pcss or .postcss stylesheet' })
    .optional(),
  classHelpers: z
    .array(z.string().regex(/^[A-Za-z_$][\w$]*$/, { message: 'must be a JavaScript identifier' }))
    .optional(),
});

// Token generation: config.outputOptions.web.
export const webOutputOptionsSchema: z.ZodType<WebOutputOptions> = z.strictObject({
  tailwind: z.boolean().default(false),
});

// The pseudo-locale: the option, or `${language(sourceLocale)}-XA`.
export function pseudoLocaleOf(options: WebOptions, config: Config): string {
  return options.i18n.pseudoLocale ?? `${config.sourceLocale.split('-')[0]}-XA`;
}

/**
 * The repo path of a catalog for one locale, normalised by the join: the options allow `src/./i18n` and `src//i18n`, which an edit's
 * paths and stored paths never spell. Whoever builds or checks a catalog expands it here, so all name one file alike.
 * The pseudo-locale can be any text: one that brings in a `..` leaves the path as written, no repo path, which every
 * reader and writer refuses. Normalised, it could name a file that is no catalog, and a build would replace that one.
 */
export function catalogFile(config: Config, catalog: CatalogSpec, locale: string): string {
  const file = catalog.path.replaceAll('{locale}', locale);
  if (file.split('/').includes('..')) return config.packageDir === '.' ? file : `${config.packageDir}/${file}`;
  return path.posix.join(config.packageDir, file);
}
