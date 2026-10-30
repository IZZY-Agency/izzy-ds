// The tokens generator (spec §5, §9.3): every file `izzy-ds build` derives from the token source in a home. In order:
// the platform token outputs (Plans 4–6, through Plan 0's `adapters` registry), the project aliases' CSS, the registry,
// the DESIGN.md frontmatter (spliced over the project's prose), the impeccable sidecar, and both mirrored into a web
// packageDir below the root (design-md/mirror.ts). It writes nothing:
// src/build/run-build.ts writes what it returns, after every generator has run.
//
// This module reads the `adapters` registry but never src/build/generators.ts, the registry that lists it, so
// importing it registers nothing and makes no import cycle.
import { adapters as registeredAdapters } from '../adapters/index.js';
import { BuildError } from '../build/build-error.js';
import type { Adapter } from '../core/adapter.js';
import type { CompatIssue } from '../core/compat.js';
import { ConfigError, type Config } from '../core/config.js';
import { homeLayout, type HomeLayout } from '../core/layout.js';
import { REGISTRY_PATH } from '../core/registry.js';
import { isRepoPath, readBytesSafe, UnsafePathError } from '../core/safe-fs.js';
import type { GeneratedFile, Generator } from '../core/seams.js';
import type { Platform } from '../core/types.js';
import { ALIASES_CSS_PATH, loadAliases, renderAliasesCss } from './aliases.js';
import { isSidecarObject, renderFrontmatter, renderSidecar, spliceFrontmatter } from './design-md/files.js';
import { designMdMirror, MIRRORS_PATH, mirrorRecordFor, readMirrorRecord, renderMirrorRecord } from './design-md/mirror.js';
import { projectDesignMd, type Projection } from './design-md/projection.js';
import { buildRegistry, renderRegistry } from './registry-build.js';
import { loadTokenSource, type TokenSource } from './resolve.js';
import { tokenToolIssues } from './tool-versions.js';

export type TokenOutputAdapter = Pick<Adapter, 'platform' | 'outputOptionsSchema' | 'tokenOutput'>;

const NAME = 'tokens';
const PLATFORMS = ['web', 'ios', 'android'] as const;
// Paths this generator writes itself; a platform token output may not return them.
const OWN_PATHS = new Set([ALIASES_CSS_PATH, REGISTRY_PATH]);

const q = (s: string) => JSON.stringify(s);
const codeOf = (err: unknown): unknown => (err as NodeJS.ErrnoException | null)?.code;
const isMissing = (err: unknown) => codeOf(err) === 'ENOENT' || codeOf(err) === 'ENOTDIR';
// UTF-8 byte order is code-point order (never localeCompare).
const byCodePoint = (a: string, b: string) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

const describeIssue = (i: CompatIssue) => `${i.tool} is ${i.installed ?? 'not installed'}, expected ${i.expected}`;

// Strict UTF-8: a malformed byte throws instead of becoming U+FFFD, which would silently rewrite the project's prose.
// ignoreBOM keeps a leading byte order mark in the text, where spliceFrontmatter keeps it ahead of the frontmatter.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// The file's text, or null when it doesn't exist. An UnsafePathError (a symlink out of the repo) keeps its class.
async function readOrNull(root: string, rel: string): Promise<string | null> {
  let bytes: Uint8Array;
  try {
    bytes = await readBytesSafe(root, rel);
  } catch (err) {
    if (isMissing(err)) return null;
    if (err instanceof UnsafePathError) throw err;
    throw new BuildError(`${q(rel)} can't be read: ${err instanceof Error ? err.message : String(err)}`, {
      generator: NAME,
      path: rel,
      cause: err,
    });
  }
  try {
    return UTF8.decode(bytes);
  } catch (err) {
    throw new BuildError(`${q(rel)} is not valid UTF-8; fix its encoding`, { generator: NAME, path: rel, cause: err });
  }
}


/**
 * The DESIGN.md projection and both files it lands in, from the current `layout.design` and `layout.sidecar` (absent:
 * null). The DESIGN.md prose and the sidecar's project-owned keys are kept (Task 8). A file that isn't UTF-8, or an
 * existing sidecar that isn't a JSON object (say, one left with merge-conflict markers), is a BuildError: rendering over
 * it would drop the project's prose or the sidecar's components and narrative.
 */
export async function designMdOutputs(
  root: string,
  source: TokenSource,
  layout: HomeLayout,
): Promise<{ projection: Projection; designMd: string; sidecar: string }> {
  const existingDesign = await readOrNull(root, layout.design);
  const existingSidecar = await readOrNull(root, layout.sidecar);
  // renderSidecar treats such a sidecar as absent (Task 8); the build refuses it instead. A byte order mark is the
  // likeliest cause from an editor, so it gets its own fix.
  if (existingSidecar?.startsWith('\uFEFF'))
    throw new BuildError(`${layout.sidecar} starts with a byte order mark; save it as UTF-8 without a BOM`, {
      generator: NAME,
      path: layout.sidecar,
    });
  if (existingSidecar !== null && !isSidecarObject(existingSidecar))
    throw new BuildError(
      `${q(layout.sidecar)} is not a JSON object, so izzy-ds build can't keep its components and narrative; fix the file or delete it`,
      { generator: NAME, path: layout.sidecar },
    );
  const projection = projectDesignMd(source.set, source);
  return {
    projection,
    designMd: spliceFrontmatter(existingDesign, renderFrontmatter(projection.frontmatter)),
    sidecar: renderSidecar(projection, `Design System: ${source.name}`, existingSidecar),
  };
}

// `outputOptions.<p>` parsed with the adapter's schema (defaults applied). A failure is a ConfigError on the field the
// first issue names, e.g. `outputOptions.ios.systemFontRoles`.
function parseOutputOptions(p: Platform, adapter: TokenOutputAdapter, config: Config): unknown {
  const parsed = adapter.outputOptionsSchema.safeParse(config.outputOptions[p] ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  throw new ConfigError([`outputOptions.${p}`, ...issue.path.map(String)].join('.'), issue.message);
}

// A platform's output path: under dist/ (Global Constraints), not one this generator writes, not returned before.
function checkOutputPath(p: Platform, rel: unknown, owners: ReadonlyMap<string, Platform>): string {
  const where = { generator: NAME, path: String(rel) };
  if (typeof rel !== 'string' || !isRepoPath(rel) || !rel.startsWith('dist/'))
    throw new BuildError(
      `the ${p} token output returned ${q(String(rel))}, which is not under dist/; platform token outputs live under dist/`,
      where,
    );
  if (OWN_PATHS.has(rel)) throw new BuildError(`the ${p} token output returned ${q(rel)}, which izzy-ds build writes itself`, where);
  const other = owners.get(rel);
  if (other !== undefined)
    throw new BuildError(
      other === p ? `the ${p} token output returned ${q(rel)} twice` : `the ${other} and ${p} token outputs both returned ${q(rel)}`,
      where,
    );
  return rel;
}

/** The `tokens` generator over the adapters `adapters()` returns. No `roles`: it runs in a home (and `both`) only. */
export function createTokensGenerator(adapters: () => readonly TokenOutputAdapter[]): Generator {
  return {
    name: NAME,
    async generate(root: string, config: Config): Promise<GeneratedFile[]> {
      const issues = await tokenToolIssues();
      if (issues.length > 0)
        throw new BuildError(`the installed token tools don't match compat.json: ${issues.map(describeIssue).join('; ')}`, {
          generator: NAME,
        });

      const layout = homeLayout(config);
      const source = await loadTokenSource(root, layout.tokens);

      // Every output platform's adapter and options, before any platform output runs.
      const outputs = PLATFORMS.filter((p) => config.outputs.includes(p)).map((p) => {
        const adapter = adapters().find((a) => a.platform === p);
        if (adapter === undefined) throw new BuildError(`no token output registered for platform ${p}`, { generator: NAME });
        return { p, adapter, options: parseOutputOptions(p, adapter, config) };
      });

      // Name collisions and aliases to unknown tokens, checked before any platform output runs: Style Dictionary would
      // otherwise meet two tokens with one CSS name first and fail on its own collision warning, without naming them as
      // a NameCollisionError does. The registry itself is built below, once the generated paths are known.
      const aliases = await loadAliases(root);
      buildRegistry(source.set, config.prefix, aliases, { web: [], ios: [], android: [] });

      const generated: Record<Platform, string[]> = { web: [], ios: [], android: [] };
      const owners = new Map<string, Platform>();
      const platformFiles: GeneratedFile[] = [];
      for (const { p, adapter, options } of outputs) {
        const files = await adapter.tokenOutput.generate(source.set, {
          ...config,
          outputOptions: { ...config.outputOptions, [p]: options },
        });
        for (const f of files) {
          const rel = checkOutputPath(p, f.path, owners);
          owners.set(rel, p);
          generated[p].push(rel);
          platformFiles.push(f);
        }
      }

      // Keyed on `outputs`, not `platforms.web`: a home that builds no web app of its own still ships it to web consumers.
      const withAliases = config.outputs.includes('web') && Object.keys(aliases.web).length > 0;
      if (withAliases) generated.web.push(ALIASES_CSS_PATH);
      const registry = buildRegistry(source.set, config.prefix, aliases, generated);
      const { designMd, sidecar } = await designMdOutputs(root, source, layout);
      const mirror = designMdMirror(config);
      // the mirror record: written with a mirror, and kept (emptied) once a record exists, so its orphans stay known
      const record = mirror !== null || (await readMirrorRecord(root)) !== null ? renderMirrorRecord(mirrorRecordFor(config, designMd, sidecar)) : null;

      // Each DESIGN.md (the home's, then its mirror in a web packageDir) before its sidecar, so a sidecar is never older
      // than its DESIGN.md (impeccable compares their mtimes).
      return [
        ...platformFiles.sort((a, b) => byCodePoint(a.path, b.path)),
        ...(withAliases ? [{ path: ALIASES_CSS_PATH, contents: renderAliasesCss(aliases, registry) }] : []),
        { path: REGISTRY_PATH, contents: renderRegistry(registry) },
        { path: layout.design, contents: designMd },
        ...(mirror === null ? [] : [{ path: mirror.design, contents: designMd }]),
        { path: layout.sidecar, contents: sidecar },
        ...(mirror === null ? [] : [{ path: mirror.sidecar, contents: sidecar }]),
        ...(record === null ? [] : [{ path: MIRRORS_PATH, contents: record }]),
      ];
    },
  };
}

/** The registered tokens generator: src/build/generators.ts lists it. */
export const tokensGenerator: Generator = createTokensGenerator(() => registeredAdapters);
