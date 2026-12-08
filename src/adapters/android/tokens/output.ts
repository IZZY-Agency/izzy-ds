// Android token output (Plan 6 Task 4): Compose Kotlin for the theme and its constant groups, the theme bridge the
// kit references, the render matrix and the resolved Material role mapping, all under ANDROID_DIST. Generation reads
// only outputOptions.android; it runs in a home. Readers resolve the JSON files through androidDistDir, so an app
// reads them in a home and in a consumer alike.
import { posix } from 'node:path';
import type { Config } from '../../../core/config.js';
import type { DtcgType } from '../../../core/names.js';
import { byCodePoint } from '../../../core/order.js';
import { readTextSafe } from '../../../core/safe-fs.js';
import type { GeneratedFile, PlatformTokenOutput, ResolvedSet } from '../../../core/seams.js';
import { M3_COLOR_ROLES, M3_SHAPE_ROLES, M3_TYPE_ROLES, resolveM3Mapping, type M3Mapping } from '../m3-roles.js';
import { ANDROID_DIST, androidDistDir, androidOutputOptionsFrom } from '../options.js';
import { buildRenderMatrix, renderMatrixKt, type RenderMatrix } from './matrix.js';
import { buildAndroidModel } from './model.js';
import { renderMaterialKt } from './render-material.js';
import { BRIDGE_PACKAGE, renderThemeBridgeKt, renderThemeKt } from './render-theme.js';
import { constantObjectFiles, packageDir, permutationLiterals } from './sd.js';
import { fontFamiliesFor } from './typography.js';

export const RENDER_MATRIX_FILE = 'izzy-ds-render-matrix.json';
export const MATERIAL_ROLES_FILE = 'izzy-ds-material-roles.json';

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

function defaultUiTypes(set: ResolvedSet): Map<string, DtcgType> {
  const def = set.defaultPermutation;
  const entry = set.permutations.find((q) => q.input.brand === def.brand && q.input.appearance === def.appearance);
  if (entry === undefined) throw new Error(`the token set has no default permutation ${def.brand}|${def.appearance}`);
  const out = new Map<string, DtcgType>();
  for (const t of entry.tokens.values()) if (t.tier !== 'primitive') out.set(t.name, t.type);
  return out;
}

export const androidTokenOutput: PlatformTokenOutput = {
  platform: 'android',
  async generate(set: ResolvedSet, config: Config): Promise<GeneratedFile[]> {
    const options = androidOutputOptionsFrom(config);
    const roles = resolveM3Mapping(options, defaultUiTypes(set));
    const base = buildAndroidModel(set, await permutationLiterals(set, options, config.prefix), options, config.prefix);
    const model = { ...base, fontFamilies: fontFamiliesFor(set, base.brands) };
    const matrix = buildRenderMatrix(set, config, options);
    const kt = packageDir(model.packageName);
    const files: GeneratedFile[] = [
      ...(await constantObjectFiles(set, model, options, config.prefix)),
      { path: `${kt}/DsTheme.kt`, contents: renderThemeKt(model) },
      { path: `${kt}/DsMaterialTheme.kt`, contents: renderMaterialKt(model, options, roles) },
      { path: `${kt}/DsMatrix.kt`, contents: renderMatrixKt(matrix, model.packageName) },
      { path: `${packageDir(BRIDGE_PACKAGE)}/IzzyDsThemeBridge.kt`, contents: renderThemeBridgeKt(model) },
      { path: posix.join(ANDROID_DIST, RENDER_MATRIX_FILE), contents: json(matrix) },
      { path: posix.join(ANDROID_DIST, MATERIAL_ROLES_FILE), contents: json(roles) },
    ];
    return files.sort((a, b) => byCodePoint(a.path, b.path));
  },
};

async function readJson(root: string, file: string): Promise<unknown> {
  let text: string;
  try {
    text = await readTextSafe(root, file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (err) {
    throw new Error(`${file}: not valid JSON: ${(err as Error).message}`, { cause: err });
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The render matrix at `<androidDistDir(config)>/RENDER_MATRIX_FILE`; null before the first build. */
export async function loadRenderMatrix(root: string, config: Config): Promise<RenderMatrix | null> {
  const file = posix.join(androidDistDir(config), RENDER_MATRIX_FILE);
  const m = await readJson(root, file);
  if (m === undefined) return null;
  if (!isRecord(m) || m.version !== 1 || typeof m.defaultBrand !== 'string' || !isStrings(m.brands) || !isStrings(m.appearances) || !Array.isArray(m.configs)) {
    throw new Error(`${file}: not an izzy-ds render matrix (version 1); regenerate the Android token output in the home`);
  }
  return m as unknown as RenderMatrix;
}

/** The resolved Material role mapping at `<androidDistDir(config)>/MATERIAL_ROLES_FILE`; null before the first build. */
export async function loadMaterialRoles(root: string, config: Config): Promise<M3Mapping | null> {
  const file = posix.join(androidDistDir(config), MATERIAL_ROLES_FILE);
  const m = await readJson(root, file);
  if (m === undefined) return null;
  const complete = (group: unknown, roles: readonly string[]) => isRecord(group) && roles.every((r) => typeof group[r] === 'string');
  if (!isRecord(m) || !complete(m.colorScheme, M3_COLOR_ROLES) || !complete(m.typography, M3_TYPE_ROLES) || !complete(m.shapes, M3_SHAPE_ROLES)) {
    throw new Error(`${file}: not a complete Material 3 role mapping; regenerate the Android token output in the home`);
  }
  return m as unknown as M3Mapping;
}
