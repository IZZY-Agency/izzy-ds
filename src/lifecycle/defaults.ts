// Proposed platform globs for a new config (Plan 3 Task 12), from what exists on disk. Plans 4–6 own these globs and
// may correct them through their installers' set-platform-config patches. A glob is proposed only when it matches a
// file now, by the same expansion the check uses later (expandRepoGlobs), and every glob here passes Plan 0's config
// validation (no '.' or '..' segment, no absolute alternative), so the config it goes into always parses.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { PlatformConfig } from '../core/config.js';
import { expandRepoGlobs } from '../core/glob.js';
import { OUTPUT_DIR } from '../core/layout.js';
import type { Level, Platform } from '../core/types.js';

type GlobField = 'source' | 'components' | 'galleries' | 'translations';

const CANDIDATES: Record<Platform, Record<Exclude<GlobField, 'galleries'>, readonly string[]>> = {
  web: {
    source: ['src/**/*.{css,scss,less,astro,vue,svelte,tsx,jsx,html}'],
    components: ['src/components/**/*.{tsx,jsx,vue,svelte,astro}'],
    translations: ['src/i18n/**/*.json', 'src/locales/**/*.json', 'locales/**/*.json', 'public/locales/**/*.json'],
  },
  // review codex-1 R17: none for iOS. Its installer fills source and translations from the app's project (its folder and
  // the local packages it references), which a repository-wide glob would shadow, since an installer fills only empty lists
  ios: { source: [], components: [], translations: [] },
  // Android's source and translations come from its installer, scoped to the Gradle root it finds (R17 ruling).
  android: { source: [], components: [], translations: [] },
};
// Storybook's default config folder (Plan 4 Task 15 writes `<packageDir>/<configDir>/**` for a configured one). The
// config renders every story, so it is a shared gallery glob, a web global input of the dependency graph.
const STORYBOOK_DIR = '.storybook';
const WEB_GALLERIES = ['src/**/<component>.stories.{ts,tsx,js,jsx}', `${STORYBOOK_DIR}/**`];

const isDirectory = (abs: string) => lstat(abs).then((s) => s.isDirectory(), () => false);

async function matching(root: string, globs: readonly string[]): Promise<string[]> {
  const out: string[] = [];
  for (const g of globs) if ((await expandRepoGlobs(root, [g])).length > 0) out.push(g);
  return out;
}

/**
 * The platform config `init` proposes for `p` at `level`: `generated` [`<OUTPUT_DIR>/**`], `gaps` [], and the globs that match.
 * Under a `packageDir` other than '.', the web candidates (`.storybook` included) are prefixed with it, since a
 * monorepo's web app lives in its package folder; the ios and android candidates already start with `**`.
 */
export async function proposePlatformConfig(root: string, p: Platform, level: Level, packageDir = '.'): Promise<PlatformConfig> {
  const under = (g: string) => (p === 'web' && packageDir !== '.' ? `${packageDir}/${g}` : g);
  const c = { source: CANDIDATES[p].source.map(under), components: CANDIDATES[p].components.map(under), translations: CANDIDATES[p].translations.map(under) };
  const galleries = p === 'web' && (await isDirectory(path.join(root, ...under(STORYBOOK_DIR).split('/')))) ? WEB_GALLERIES.map(under) : [];
  return {
    level,
    gaps: [],
    source: await matching(root, c.source),
    generated: [`${OUTPUT_DIR}/**`],
    components: await matching(root, c.components),
    galleries,
    translations: await matching(root, c.translations),
  };
}
