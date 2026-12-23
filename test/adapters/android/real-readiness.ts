// When the real-engine suites (detekt.real.test.ts, source.real.test.ts) run, skip or fail (G11 of PR #123's second
// review). The order matters on a CI runner: GitHub's hosted runners set JAVA_HOME to their default JDK (not 21), so the
// JDK is judged only once everything else is provisioned.
//   1. every artifact (the pinned tools in the cache, the built JARs) is checked, all of them;
//   2. one that is present but fails its check: FAIL, also when another is missing;
//   3. otherwise one that is missing: SKIP, whatever JAVA_HOME holds;
//   4. all provisioned: no JDK variable set (IZZY_DS_JAVA_HOME or JAVA_HOME; PATH never counts): SKIP with the reason;
//      a JDK set whose launcher is missing, not executable or not Java 21: FAIL.
// IZZY_DS_REQUIRE_ANDROID_TOOLS=1 (ci.yml's android-native job, which provisions everything) makes each SKIP a FAIL.
// judgeReadiness is a function of its inputs (real-readiness.test.ts holds its table); realArtifacts gives it the real
// ones.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Runner } from '../../../src/adapters/android/exec.js';
import { locateJava, probeJava } from '../../../src/adapters/android/java.js';
import { androidOptionsSchema } from '../../../src/adapters/android/options.js';
import { ANDROID_EXTERNAL_TOOLS, rulesJarPath, verifiedToolPath, type Engine } from '../../../src/adapters/android/tools.js';

export type ArtifactState = { path: string } | { missing: string } | { bad: string };
export interface Artifact {
  id: string;
  check: () => Promise<ArtifactState>;
}
export type Readiness = { java: string; paths: Record<string, string> } | { skip: string } | { fail: string };

const unprovisioned = (why: string, env: NodeJS.ProcessEnv): Readiness =>
  env['IZZY_DS_REQUIRE_ANDROID_TOOLS'] === '1' ? { fail: `IZZY_DS_REQUIRE_ANDROID_TOOLS=1, but ${why}` } : { skip: why };

export async function judgeReadiness(artifacts: Artifact[], env: NodeJS.ProcessEnv, run: Runner): Promise<Readiness> {
  const states = await Promise.all(artifacts.map(async (a) => ({ id: a.id, state: await a.check() })));
  const bad = states.flatMap(({ state }) => ('bad' in state ? [state.bad] : []));
  if (bad.length > 0) return { fail: bad.join('; ') };
  const missing = states.flatMap(({ state }) => ('missing' in state ? [state.missing] : []));
  if (missing.length > 0) return unprovisioned(missing.join('; '), env);
  if (!env['IZZY_DS_JAVA_HOME'] && !env['JAVA_HOME']) return unprovisioned('no JDK set in IZZY_DS_JAVA_HOME or JAVA_HOME', env);
  const only = { ...env, PATH: '' }; // only an explicitly set JDK, never whatever is on PATH
  const candidate = locateJava(androidOptionsSchema.parse({}), only);
  if ('problem' in candidate) return { fail: `the JDK set is not usable: ${candidate.problem}` };
  const java = await probeJava(candidate, only, run);
  if ('problem' in java) return { fail: `the JDK set is not usable: ${java.problem}` };
  const paths: Record<string, string> = {};
  for (const { id, state } of states) if ('path' in state) paths[id] = state.path;
  return { java: java.bin, paths };
}

const REPO = fileURLToPath(new URL('../../..', import.meta.url));
export const jarId = (e: Engine): string => `rules-jar-${e}`;

/** The pinned tools in the tools cache, and with `jars` the kit's two rules JARs in native-dist/android. */
export function realArtifacts(env: NodeJS.ProcessEnv, jars: boolean): Artifact[] {
  const tools: Artifact[] = ANDROID_EXTERNAL_TOOLS.map((t) => ({
    id: `${t.id}-${t.version}`,
    check: async () => {
      const state = await verifiedToolPath(t, env);
      if (!('problem' in state)) return { path: state.path };
      if (state.problem === 'missing') return { missing: `${t.id} ${t.version} is not in the tools cache; run izzy-ds tools fetch android --all` };
      return { bad: `${t.id} ${t.version} in the tools cache is not the pinned file (${state.problem}: ${state.path}); run izzy-ds tools fetch android --all` };
    },
  }));
  if (!jars) return tools;
  return [
    ...tools,
    ...(['v1', 'v2'] as const).map((e) => ({
      id: jarId(e),
      check: async (): Promise<ArtifactState> => {
        if (!existsSync(path.join(REPO, `native-dist/android/izzy-ds-detekt-rules-${e}.jar`))) return { missing: `the ${e} rules JAR is not built; run npm run build:native:android` };
        try {
          return { path: await rulesJarPath(e) };
        } catch (err) {
          return { bad: `the ${e} rules JAR is built but fails its check (${(err as Error).message}); run npm run build:native:android` };
        }
      },
    })),
  ];
}
