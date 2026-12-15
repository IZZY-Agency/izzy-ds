// The Android install steps (Plan 6 Task 11): what `izzy-ds init` and `adopt` plan for a Jetpack Compose project. Pure: it
// reads the project and the kit, and never writes; Plan 3 applies the steps. In order:
//   1. the kit's files at .izzy-ds/android (owner kit), and the kit's version catalog rendered from compat.json.
//   2. an edit of the settings file: `includeBuild("<rel>/.izzy-ds/android")` as the first line of pluginManagement.
//   3. an edit of the module's build file: the plugin, the `izzyDs { }` block, the instrumented tests' Compose BOM.
//   4. the debug manifest with the gallery activity, and the app's gallery object (only when it is not there yet).
//   5. the CI workflow, the config patch (globs of the module, options gradleRoot/module/variant), `tools fetch android`
//      and the ignore block for what Gradle writes into the included kit build.
// Always emitted, and so a second run's list holds them: the kit-file, catalog and workflow creates (identical to the
// files on disk), the config patch, the run step and the ignore block; none of them changes a byte. The two edits, the
// manifest and the gallery object appear only where they are not there yet.
// Never a wrong edit: one top-level block of the wanted kind or a refusal that names the file and the lines to add by hand
// (AndroidInstallError); never half: a module that can't be edited refuses the whole install.
import path from 'node:path';
import { loadCompat } from '../../core/compat.js';
import { kotlinIdentifier, xmlAttr } from '../../core/escape.js';
import { packageRoot } from '../../core/package-root.js';
import { isRepoPath, readTextSafe } from '../../core/safe-fs.js';
import type { InstallContext, PlanStep } from '../../core/seams.js';
import { androidDistDir, androidOptionsFrom } from './options.js';
import { kitFiles, renderKitCatalog } from './kit-catalog.js';
import { AndroidInstallError, ProjectFiles, refuseLinks } from './install-io.js';
import { parseCatalog } from './install-catalog.js';
import { lexOrRefuse, namespaceOf, planModule, planSettings, type Planned } from './install-gradle.js';
import { findRoot, kitMentionProblem, KIT_DIR_REL, moduleCandidates, scanProject, SETTINGS_NAMES, settingsIn, versionProblems } from './install-project.js';
import { dialectOf, mentions } from './gradle-script.js';
import { ANDROID_WORKFLOW_PATH, renderAndroidWorkflow } from './workflow.js';

export { AndroidInstallError } from './install-io.js';

const join = (a: string, b: string) => (a === '.' || a === '' ? b : `${a}/${b}`);
const MODULE_PATH = /^:[A-Za-z0-9_.-]+(?::[A-Za-z0-9_.-]+)*$/;
const GALLERY_ACTIVITY = 'agency.izzy.ds.kit.IzzyDsGalleryActivity';

/** A path as one literal glob prefix: the glob characters in a folder name are escaped; the ones that can't be are refused. */
function literalGlob(dir: string): string {
  if (/[{}\\]/.test(dir) || dir.startsWith('!')) {
    throw new AndroidInstallError(dir, `the module folder ${dir} holds a character ({, }, \\ or a leading !) that cannot be written in a glob of .izzy-ds/config.json. Rename the folder, or set platforms.android.source and the other globs by hand.`);
  }
  return dir.replace(/[*?[\]()+@]/g, (c) => `\\${c}`);
}

// A comment or CDATA of a manifest blanked, the length kept
const maskXml = (text: string): string => text.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, (m) => m.replace(/[^\r\n]/g, ' '));

function activityXml(namespace: string, indent: string, eol: string): string {
  const lines = [
    '<activity',
    `    android:name="${GALLERY_ACTIVITY}"`,
    '    android:exported="false">',
    '    <meta-data',
    '        android:name="izzyds.gallery"',
    `        android:value="${xmlAttr(`${namespace}.izzyds.AppGallery`)}" />`,
    '</activity>',
  ];
  return lines.map((l) => `${indent}${l}${eol}`).join('');
}

function planManifest(file: string, text: string | null, namespace: string): PlanStep | null {
  if (text === null) {
    const eol = '\n';
    const body = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<manifest xmlns:android="http://schemas.android.com/apk/res/android">',
      '',
      '    <application>',
      activityXml(namespace, '        ', eol).replace(/\n$/, ''),
      '    </application>',
      '',
      '</manifest>',
      '',
    ].join(eol);
    return { kind: 'create', path: file, contents: body, owner: 'project' };
  }
  const masked = maskXml(text);
  if (masked.includes(GALLERY_ACTIVITY)) return null;
  const byHand = `add \`<activity android:name="${GALLERY_ACTIVITY}" android:exported="false"><meta-data android:name="izzyds.gallery" android:value="${namespace}.izzyds.AppGallery"/></activity>\` inside the application element of ${file}.`;
  const closes = [...masked.matchAll(/<\/application\s*>/g)];
  if (closes.length !== 1) {
    throw new AndroidInstallError(file, `${file} has ${closes.length} closing application tags (an application element written as <application … /> has none), and izzy-ds adds the gallery activity only before exactly one. The install is refused whole, never half: ${byHand}`);
  }
  const at = closes[0]!.index;
  const start = text.lastIndexOf('\n', at - 1) + 1;
  if (!/^[ \t]*$/.test(text.slice(start, at))) {
    throw new AndroidInstallError(file, `${file}: the closing application tag is not on a line of its own, so izzy-ds cannot add a line before it safely. The install is refused whole, never half: ${byHand}`);
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const indent = `${/^[ \t]*/.exec(text.slice(start))![0]}    `;
  const after = text.slice(0, start) + activityXml(namespace, indent, eol) + text.slice(start);
  return { kind: 'integrate', path: file, before: text, after, description: `Add the kit's gallery activity to ${file} (debug builds only: the file is in src/debug)` };
}

function galleryObject(namespace: string): string {
  const pkg = [...namespace.split('.').map((s) => kotlinIdentifier(s)), 'izzyds'].join('.');
  return [
    '// The app\'s component gallery for izzy-ds: list the entries the rendered checks should show.',
    `package ${pkg}`,
    '',
    'import agency.izzy.ds.kit.DsGallery',
    'import agency.izzy.ds.kit.DsGalleryEntry',
    '',
    'object AppGallery : DsGallery {',
    '    override val entries: List<DsGalleryEntry> = emptyList()',
    '}',
    '',
  ].join('\n');
}

/** The Android install steps for `ctx.config` (see the header). Reads, never writes. */
export async function androidInstallSteps(ctx: InstallContext, kitDir = path.join(packageRoot(), 'native-dist/android/kit')): Promise<PlanStep[]> {
  const { root, config } = ctx;
  const files = new ProjectFiles(root, ctx.plannedFiles);
  const opts = androidOptionsFrom(config);
  const raw = (config.platforms.android?.options ?? {}) as Record<string, unknown>;
  const compat = await loadCompat();

  // the Gradle root and its settings file
  const gradleRoot = await findRoot(files, config);
  const settingsFile = await settingsIn(files, gradleRoot);
  if (settingsFile === null) {
    for (const name of SETTINGS_NAMES) await refuseLinks(root, join(gradleRoot, name));
    throw new AndroidInstallError(gradleRoot, `${gradleRoot} has no settings.gradle(.kts), so it is not a Gradle root. Set platforms.android.options.gradleRoot in .izzy-ds/config.json to the folder that holds it.`);
  }
  const settingsText = (await files.text(settingsFile))!;
  const kitRel = path.posix.relative(gradleRoot === '.' ? '' : gradleRoot, KIT_DIR_REL);
  const settingsTokens = lexOrRefuse(settingsFile, settingsText, `add \`includeBuild("${kitRel}")\` as the first line of the \`pluginManagement { }\` block at the top of ${settingsFile}.`);
  if (mentions(settingsTokens, 'projectDir').length > 0) {
    throw new AndroidInstallError(settingsFile, `${settingsFile} moves a project folder (projectDir), so izzy-ds cannot tell where the module's files are. Set up this project by hand, or remove the projectDir line.`);
  }
  const scanned = await scanProject(files, gradleRoot, settingsTokens);

  // the module
  let module = opts.module;
  if (!Object.hasOwn(raw, 'module')) {
    if (scanned.some((f) => f.unresolvedAlias)) {
      throw new AndroidInstallError(gradleRoot, `a build file under ${gradleRoot} applies a plugin through a catalog alias izzy-ds cannot resolve, so it cannot tell which module is the app. Set platforms.android.options.module in .izzy-ds/config.json (for example ":app").`);
    }
    const found = moduleCandidates(scanned, gradleRoot);
    if (found.length !== 1) {
      throw new AndroidInstallError(gradleRoot, `${found.length === 0 ? 'no module applies com.android.application' : `${found.length} modules apply com.android.application (${found.map((m) => m.module).join(', ')})`} under ${gradleRoot}. izzy-ds installs into one module and does not guess: set platforms.android.options.module in .izzy-ds/config.json (for example ":app").`);
    }
    module = found[0]!.module;
  }
  if (module === ':') {
    throw new AndroidInstallError(gradleRoot, `the app is the root project of ${gradleRoot}: the checks address a module as <module>:<task>, which the root project has no name for. Move the app into a module (for example :app) and run the install again.`);
  }
  if (!MODULE_PATH.test(module)) throw new AndroidInstallError(gradleRoot, `platforms.android.options.module ${JSON.stringify(module)} is not a Gradle module path such as ":app" or ":apps:main".`);
  const moduleDir = join(gradleRoot, module.slice(1).split(':').join('/'));
  await refuseLinks(root, moduleDir);
  const listed = (await files.list(moduleDir)).filter((e) => !e.dir && (e.name === 'build.gradle.kts' || e.name === 'build.gradle')).map((e) => e.name);
  if (listed.length !== 1) {
    for (const name of ['build.gradle.kts', 'build.gradle']) await refuseLinks(root, join(moduleDir, name));
    throw new AndroidInstallError(moduleDir, `${moduleDir} holds ${listed.length === 0 ? 'no build.gradle(.kts)' : 'both build.gradle and build.gradle.kts'}, so izzy-ds cannot tell which file Gradle reads for ${module}. Set platforms.android.options.module to the app module, and keep one build file in it.`);
  }
  const moduleFile = join(moduleDir, listed[0]!);
  const moduleText = (await files.text(moduleFile))!;
  const dialect = dialectOf(moduleFile);
  const pluginLine = dialect === 'kotlin' ? `id("agency.izzy.ds.android")` : `id 'agency.izzy.ds.android'`;
  const moduleTokens = lexOrRefuse(moduleFile, moduleText, `in ${moduleFile}, add \`${pluginLine}\` to the plugins block, an \`izzyDs { }\` block and an \`androidTestImplementation(platform(<your Compose BOM>))\` line.`);

  // the variant
  let variant = opts.variant;
  if (Object.hasOwn(raw, 'variant')) {
    if (variant !== 'debug' && !/[a-z0-9]Debug$/.test(variant)) {
      throw new AndroidInstallError(moduleFile, `platforms.android.options.variant ${JSON.stringify(variant)} is not a debug variant: the kit's gallery, and the checks, run on "debug" or a flavour's "<flavour>Debug".`);
    }
  } else if (mentions(moduleTokens, 'productFlavors').length > 0 || mentions(moduleTokens, 'flavorDimensions').length > 0) {
    throw new AndroidInstallError(moduleFile, `${moduleFile} declares product flavors, so izzy-ds cannot tell which variant the checks run on. Set platforms.android.options.variant in .izzy-ds/config.json (for example "freeDebug").`);
  }
  if (!Object.hasOwn(raw, 'variant')) variant = 'debug';

  // the module's edit, then what Gradle would refuse, then the versions
  const rel = moduleDir === '.' ? '.' : path.posix.relative(moduleDir, '.') || '.';
  const dist = androidDistDir(config);
  const at = (p: string) => path.posix.join(rel, p);
  const libsText = await files.text(join(gradleRoot, 'gradle/libs.versions.toml'));
  const libs = libsText === null || mentions(settingsTokens, 'versionCatalogs').length > 0 ? null : parseCatalog(libsText);
  const plan = planModule({
    file: moduleFile,
    text: moduleText,
    tokens: moduleTokens,
    libs,
    izzyDs: { tokensDir: at(`${dist}/kotlin`), renderMatrix: at(`${dist}/izzy-ds-render-matrix.json`), packageDir: at(config.packageDir) },
  });
  const kitProblem = kitMentionProblem(scanned, moduleFile, moduleDir, gradleRoot, { k: plan.kitOwnToken });
  if (kitProblem !== null) throw kitProblem;
  const compatRoborazzi = compat.tools.roborazzi;
  if (compatRoborazzi === undefined) throw new Error('compat.json has no roborazzi entry');
  const versions = versionProblems(scanned, compatRoborazzi);
  if (versions.refuse !== null) throw versions.refuse;
  const settingsPlan: Planned | null = planSettings(settingsFile, settingsText, settingsTokens, kitRel);
  const { namespace } = namespaceOf(moduleFile, moduleTokens, '');

  const steps: PlanStep[] = [];
  // 1. the kit's files
  const catalogPath = `${KIT_DIR_REL}/gradle/libs.versions.toml`;
  for (const f of await kitFiles(kitDir)) {
    if (`${KIT_DIR_REL}/${f}` === catalogPath) continue; // rendered below, from compat.json
    const contents = await readTextSafe(kitDir, f);
    steps.push({ kind: 'create', path: `${KIT_DIR_REL}/${f}`, contents, owner: 'kit', source: `native-dist/android/kit/${f}` });
  }
  steps.push({ kind: 'create', path: catalogPath, contents: renderKitCatalog(compat), owner: 'kit' });
  // 2, 3. the project's own files
  if (settingsPlan !== null) steps.push({ kind: 'integrate', path: settingsFile, before: settingsText, after: settingsPlan.after, description: `Include the kit's Gradle build in ${settingsFile}, so the module can apply its plugin` });
  if (plan.planned !== null) steps.push({ kind: 'integrate', path: moduleFile, before: moduleText, after: plan.planned.after, description: `Apply the kit's plugin in ${moduleFile} and configure it (izzyDs), with the app's Compose BOM for the instrumented tests` });
  // 4. the debug manifest and the gallery object
  const manifestFile = join(moduleDir, 'src/debug/AndroidManifest.xml');
  const manifest = planManifest(manifestFile, await files.text(manifestFile), namespace);
  if (manifest !== null) steps.push(manifest);
  const galleryFile = join(moduleDir, `src/debug/kotlin/${namespace.split('.').join('/')}/izzyds/AppGallery.kt`);
  if ((await files.text(galleryFile)) === null) steps.push({ kind: 'create', path: galleryFile, contents: galleryObject(namespace), owner: 'project' });
  // 5. the workflow
  steps.push({ kind: 'create', path: ANDROID_WORKFLOW_PATH, contents: renderAndroidWorkflow(ctx.packageManager, config.packageDir), owner: 'kit' });

  const m = literalGlob(moduleDir);
  const existing = config.platforms.android;
  const union = (prior: string[] | undefined, added: string[]) => [...new Set([...(prior ?? []), ...added])];
  const next = [...versions.next, ...plan.next];
  steps.push({
    kind: 'set-platform-config',
    platform: 'android',
    patch: {
      source: union(existing?.source, [`${m}/src/{main,debug}/**/*.kt`, `${m}/src/main/res/layout*/**/*.xml`]),
      generated: union(existing?.generated, [`${dist}/**`]),
      components: union(existing?.components, [`${m}/src/main/**/ui/components/*.kt`]),
      galleries: union(existing?.galleries, [`${m}/src/debug/kotlin/**/<component>Previews.kt`, `${m}/src/test/screenshots/**`]),
      translations: union(existing?.translations, [`${m}/src/main/res/values*/strings*.xml`]),
      options: { ...(existing?.options ?? {}), gradleRoot, module, variant },
    },
    ...(next.length > 0 ? { next } : {}),
  });
  steps.push({ kind: 'run', command: ['izzy-ds', 'tools', 'fetch', 'android'], description: "Fetch the checks' Android tools (detekt and its rule sets) into the izzy-ds cache" });
  steps.push({ kind: 'managed-block', path: '.gitignore', marker: 'izzy-ds-android', block: '.izzy-ds/android/build/\n.izzy-ds/android/.gradle/\n.izzy-ds/android/.kotlin/' });

  for (const s of steps) {
    if (!('path' in s)) continue;
    if (!isRepoPath(s.path)) throw new Error(`Android install path ${s.path} is not repo-relative POSIX`);
    await refuseLinks(root, s.path);
  }
  return steps;
}

