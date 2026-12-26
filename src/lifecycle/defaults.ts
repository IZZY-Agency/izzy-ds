// Proposed platform globs for a new config (Plan 3 Task 12), from what exists on disk. Plans 4–6 own these globs and
// may correct them through their installers' set-platform-config patches. A glob is proposed only when it matches a
// file now, by the same walk the check uses later (walkRepo), and every glob here passes Plan 0's config
// validation (no '.' or '..' segment, no absolute alternative), so the config it goes into always parses.
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import type { PlatformConfig } from '../core/config.js';
import { gapRemedy } from '../check/gaps.js';
import { withHint } from '../check/hints.js';
import { gapProblem, walkRepo } from '../core/glob.js';
import { OUTPUT_DIR } from '../core/layout.js';
import type { Level, Platform } from '../core/types.js';
import { PlanError } from './plan/types.js';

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

// The globs that match a file now. One that matches none and could match where the walk could not look refuses the plan: left
// out of the config, no check would ever speak of that folder (issue #121). One that matches goes in, and the check says it.
async function matching(root: string, globs: readonly string[], key: string): Promise<string[]> {
  const out: string[] = [];
  for (const g of globs) {
    const { files, gaps } = await walkRepo(root, [g]);
    if (files.length > 0) out.push(g);
    else if (gaps.length > 0) {
      const why = `so izzy-ds can't tell whether the default glob ${g} of ${key} belongs in the config`;
      throw new PlanError('invalid', gaps.map((gap) => withHint(`${gapProblem(gap)}, ${why}`, `${gapRemedy(gap)}, then plan the setup again`)).join('\n'));
    }
  }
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
    source: await matching(root, c.source, `platforms.${p}.source`),
    generated: [`${OUTPUT_DIR}/**`],
    components: await matching(root, c.components, `platforms.${p}.components`),
    galleries,
    translations: await matching(root, c.translations, `platforms.${p}.translations`),
  };
}
