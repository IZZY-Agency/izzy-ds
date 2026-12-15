// What Plan 3's trust store digests for Android (Plan 6 Task 11): every file the edit-tier hook's launches read.
//
// The edit tier runs only the `source` stage (src/check/run.ts), and its one native launch is detekt: the JDK's `java`
// starting the pinned detekt CLI JAR with the bundled rules JAR on its class path. Gradle is never started at the edit
// tier (source.ts gates lint on `ctx.tier !== 'edit'`, rendered.ts returns nothing there), so no wrapper script, no
// gradle-wrapper.properties and no Gradle distribution is a launch input. The launch's inputs are then:
//   - the detekt CLI JARs (both engines, plus the compose-rules packs when `composeRules` is on): cached files, each
//     pinned by the sha256 in native/android/external-tools.json;
//   - the two bundled rules JARs (native-dist/android/izzy-ds-detekt-rules-<engine>.jar): pinned by the package's native
//     manifest;
//   - the JDK, when the project names it (platforms.android.options.javaHome): every regular file under that folder,
//     because the launcher loads its runtime image, libraries and configuration from there. A JDK that the environment
//     names (IZZY_DS_JAVA_HOME, JAVA_HOME, PATH) is the developer's machine's, not the repository's choice, and is not
//     listed: the trust store holds the repository to what the repository can change.
// The resolver runs nothing (locateJava only, no `java -version`): the plan's stub runner is not needed.
import { readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { loadNativeManifest } from '../../core/native.js';
import { packageRoot } from '../../core/package-root.js';
import type { TrustedExecutable, TrustExecutableResolver } from '../../core/trust-executables.js';
import { locateJava } from './java.js';
import { androidOptionsFrom } from './options.js';
import { toolCacheDir, toolsFor, type Engine } from './tools.js';

const ENGINES: Engine[] = ['v1', 'v2'];

const refusal = (home: string, why: string) => new Error(`platforms.android.options.javaHome ${JSON.stringify(home)}: ${why}`);
const inside = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * Every regular file under the JDK folder the config names, as absolute paths spelled the way the config spells the
 * folder (a link in the home's own path is kept). A link inside the home that resolves inside it is skipped: it leads to
 * a file that is listed itself. Throws, naming the path and `javaHome`, for a link that leaves the home, a folder that
 * can't be read, the file-system root, and a home that holds the repository (the repository's own files would then be
 * trusted as a JDK).
 */
export async function javaHomeFiles(home: string, repoRoot: string): Promise<TrustedExecutable[]> {
  if (path.parse(home).root === home) throw refusal(home, 'is the root folder of a file system; point javaHome at the JDK itself');
  let real: string;
  try {
    real = await realpath(home);
  } catch (err) {
    throw refusal(home, `can't be read (${(err as Error).message})`);
  }
  let repo: string;
  try {
    repo = await realpath(repoRoot);
  } catch {
    repo = path.resolve(repoRoot);
  }
  if (inside(real, repo)) throw refusal(home, 'holds the repository: its own files would be trusted as a JDK; point javaHome at the JDK itself');
  const out: TrustedExecutable[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (err) {
      throw refusal(home, `can't read ${dir} (${(err as Error).message})`);
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const spelled = path.join(dir, e.name);
      if (e.isSymbolicLink()) {
        let target: string;
        try {
          target = await realpath(spelled);
        } catch (err) {
          throw refusal(home, `${spelled} is a link that can't be resolved (${(err as Error).message})`);
        }
        if (!inside(real, target)) throw refusal(home, `${spelled} is a link that leaves the JDK folder (it points to ${target})`);
        continue; // inside: the file it resolves to is listed under its own name
      }
      if (e.isDirectory()) await walk(spelled);
      else if (e.isFile()) out.push({ path: spelled });
    }
  };
  await walk(home);
  return out;
}

export function androidTrustResolver(deps: { env: NodeJS.ProcessEnv; pkgRoot?: string }): TrustExecutableResolver {
  return async (root, config) => {
    if (config.platforms.android === undefined) return [];
    const options = androidOptionsFrom(config);
    const pkgRoot = deps.pkgRoot ?? packageRoot();
    const out: TrustedExecutable[] = [];
    for (const tool of toolsFor(options, false)) out.push({ path: path.join(toolCacheDir(deps.env), tool.file), expected: tool.sha256 });
    let manifest;
    try {
      manifest = await loadNativeManifest(pkgRoot);
    } catch {
      return []; // no native build: the launch can't run, and a launch that can't be listed whole is not offered
    }
    for (const engine of ENGINES) {
      const rel = `native-dist/android/izzy-ds-detekt-rules-${engine}.jar`;
      const expected = manifest.files[rel];
      if (expected === undefined) return [];
      out.push({ path: path.join(pkgRoot, rel), expected });
    }
    const java = locateJava(options, deps.env);
    if (!('problem' in java) && java.source === 'config' && options.javaHome !== undefined) out.push(...(await javaHomeFiles(options.javaHome, root)));
    return out;
  };
}

/** The resolver the registration appends to `trustExecutables` (a separate pull request). */
export const androidTrustExecutables: TrustExecutableResolver = androidTrustResolver({ env: process.env });
