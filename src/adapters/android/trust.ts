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
//     and every link inside it under its own path, because the launcher loads its runtime image, libraries and
//     configuration from there. A JDK found through the environment (IZZY_DS_JAVA_HOME, JAVA_HOME, PATH) is the
//     machine's own, not something the repository names, and is not listed: the trust record exists to hold the
//     repository to what it names.
// The resolver runs nothing (locateJava only, no `java -version`): the plan's stub runner is not needed.
import { readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { loadNativeManifest } from '../../core/native.js';
import type { TrustedExecutable, TrustExecutableResolver } from '../../core/trust-executables.js';
import { javaLauncherName, locateJava } from './java.js';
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
 * folder (a link in the home's own path is kept). A link inside the home to a file is listed under its own path, so the
 * store records where it resolves and a moved alias is a difference; a link to a folder inside the home is walked under
 * its own path, never into a folder already on the way (a cycle). Throws, naming the path and `javaHome`, for a link
 * that leaves the home, a folder that can't be read, the file-system root, and a home that holds the repository (the
 * repository's own files would then be trusted as a JDK).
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
  const walk = async (dir: string, onTheWay: ReadonlySet<string>): Promise<void> => {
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
        let isDir: boolean;
        try {
          isDir = (await stat(spelled)).isDirectory();
        } catch (err) {
          throw refusal(home, `${spelled} is a link that can't be read (${(err as Error).message})`);
        }
        if (!isDir) out.push({ path: spelled });
        else if (!onTheWay.has(target)) await walk(spelled, new Set([...onTheWay, target]));
        continue;
      }
      if (e.isDirectory()) await walk(spelled, new Set([...onTheWay, await realpath(spelled)]));
      else if (e.isFile()) out.push({ path: spelled });
    }
  };
  await walk(home, new Set([real]));
  return out;
}

// The rules JARs come from `pkgRoot`, the izzy-ds package the trust store resolved and hashes, never the running CLI's
// own package, so one snapshot never mixes two installations (review codex-1 R06).
export function androidTrustResolver(deps: { env: NodeJS.ProcessEnv }): TrustExecutableResolver {
  return async (root, config, pkgRoot) => {
    if (config.platforms.android === undefined) return [];
    const options = androidOptionsFrom(config);
    const out: TrustedExecutable[] = [];
    // the detekt CLI JARs are what a launch starts; the compose-rules JARs are what detekt reads (TrustedExecutable.starts)
    for (const tool of toolsFor(options, false)) {
      out.push({ path: path.join(toolCacheDir(deps.env), tool.file), expected: tool.sha256, ...(tool.id === 'detekt-cli' ? { starts: true as const } : {}) });
    }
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
    if (!('problem' in java) && java.source === 'config' && options.javaHome !== undefined) {
      // of the JDK, its launcher is what a launch starts; the rest is what it reads
      const launcher = path.join(options.javaHome, 'bin', javaLauncherName());
      for (const f of await javaHomeFiles(options.javaHome, root)) out.push(f.path === launcher ? { ...f, starts: true } : f);
    }
    return out;
  };
}

/** The resolver src/core/trust-executables.ts lists, over the process environment. */
export const androidTrustExecutables: TrustExecutableResolver = androidTrustResolver({ env: process.env });
