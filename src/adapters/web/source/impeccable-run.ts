// The impeccable source runner (Plan 4 Task 7): `impeccable detect --json` with its own inline ignores off, design-system
// drift promoted to failures, and impeccable's config ignores reported as suppressions, never honoured.
//
// It runs impeccable's native engine directly, never the npm shim: the shim downloads the engine into ~/.impeccable when
// the platform package is missing, and `check` never downloads anything. A target impeccable would read a file outside
// the repo for (a linked stylesheet) isn't passed to it.
//
// `--no-config` also turns off DESIGN.md (verified on 4.7.0, 2026-10-28), so a config pass can't recover a
// `design-system-*` finding. A config ignore that hides one is reported as the ignore entry itself, located in the
// config file. Every other finding a config ignore hides is recovered at its real source line: it is in the
// `--no-config` pass and not in a pass with the config but without DESIGN.md (the same design system context, so only
// the config differs). impeccable-config.ts mirrors the engine's config, and names the entry that hid it.
import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Parser } from 'htmlparser2';
import { readTextSafe, toRepoPath } from '../../../core/safe-fs.js';
import type { Finding } from '../../../core/types.js';
import { assertTrustedExecutable, findPackage, PackageCommitted, PackageReadRefused, projectBound, repoOf } from '../packages.js';
import { CSS_EXT, MARKUP_EXT, SCRIPT_EXT, type WebProject } from '../project.js';
import { ToolMissingError, ToolRefusedError } from '../tools.js';
import { loadSyntax } from './feeds.js';
import {
  canHide, GLOB_MAX, globTooLong, hiddenBy, ImpeccableConfigError, readEffectiveConfig, reroutes, usesHtmlEngine, type ConfigEntry, type EffectiveConfig,
  type EntryAt, type Extension,
} from './impeccable-config.js';
import { designLookups, type DesignLookup } from './impeccable-design.js';
import { lineStarts } from './lines.js';
import { styleComments } from './stylelint-run.js';
import { annotate, suppressionsOf, type MarkerComment, type Suppression } from './suppressions.js';
import { parseTemplate } from './templates/index.js';
import { markerSourcesOf, type MarkerSources } from './templates/markers.js';
import { withHint } from '../../../check/hints.js';
import { signalGroup, track } from '../../../core/process-guard.js';

export interface ImpeccableFinding {
  antipattern: string; name: string; description: string; severity: string; category: string;
  file: string; line: number; snippet: string; advisory?: boolean; ignoreValue?: string; selector?: string;
  suppression?: { marker: string; reason?: string };
}

const DEFAULT_TIMEOUT_MS = 120_000;
const CONFIG_CATEGORY = 'config';
const isDesignSystem = (rule: string) => rule.startsWith('design-system-');

/** Failures: every non-advisory finding, and the advisory `design-system-*` ones (drift from the project's DESIGN.md). */
export function promote(raw: ImpeccableFinding[]): ImpeccableFinding[] {
  return raw.filter((f) => f.advisory !== true || isDesignSystem(f.antipattern));
}

/** The one mapper from an impeccable finding to a Finding (source and rendered stages). */
export function toFinding(f: ImpeccableFinding, root: string, render?: Finding['render']): Finding {
  const file = path.isAbsolute(f.file) ? toRepoPath(root, f.file) : undefined;
  return {
    rule: `web/impeccable/${f.antipattern}`,
    scope: 'web',
    stage: render === undefined ? 'source' : 'rendered',
    message: f.category === CONFIG_CATEGORY ? f.name : `${f.name}: ${f.snippet}`,
    ...(file === undefined ? {} : { file }),
    ...(f.line > 0 ? { line: f.line } : {}), // a config entry whose line can't be found has none (0)
    symbol: f.selector ?? '(file)',
    snippet: f.snippet,
    ...(render === undefined ? {} : { render }),
    ...(f.suppression === undefined ? {} : { suppression: f.suppression }),
  };
}

export function sourceFindings(raw: ImpeccableFinding[], root: string): Finding[] {
  return promote(raw).map((f) => toFinding(f, root));
}

// ---- the native engine ----

// impeccable 4.7.0's shim (cli/bin/cli.js): `@impeccable/cli-<os>-<arch>`, its binary at `bin/impeccable[.exe]`.
const OS: Readonly<Record<string, string>> = { darwin: 'darwin', linux: 'linux', win32: 'windows' };
const ARCH: Readonly<Record<string, string>> = { arm64: 'arm64', x64: 'x64' };

/**
 * The absolute path of impeccable's native engine for this platform, found as impeccable 4.7.0's shim finds it from the
 * impeccable package: its optional dependency `@impeccable/cli-<os>-<arch>`, resolved from the impeccable package's
 * real directory (as Node resolves from a real path: pnpm's isolated layout puts it beside that folder only), at the
 * version impeccable pins. Unlike the shim it never honours `IMPECCABLE_BIN`, never looks in the
 * user cache and never downloads: a missing engine is a ToolMissingError. Both packages are found as every tool is
 * (packages.ts, with the project's bound: their package.json read only in the repo or izzy-ds's install), and the
 * binary must lie in its package by real path, as a tool's entry must (tools.ts): otherwise a ToolRefusedError.
 */
export async function engineBinary(dir: string, root: string = repoOf(dir)): Promise<string> {
  const os = OS[process.platform] ?? process.platform;
  const target = `${os}-${ARCH[process.arch] ?? process.arch}`;
  const name = `@impeccable/cli-${target}`;
  const missing = () => new ToolMissingError(name, `impeccable's native engine for ${target} isn't installed; run npm install`);
  // the project's bound for both lookups: the engine is the project's dependency, found from inside its node_modules
  const bound = projectBound(dir, root);
  const find = async (from: string, pkg: string) => {
    try {
      return await findPackage(from, pkg, bound);
    } catch (err) {
      if (err instanceof PackageCommitted) throw new ToolRefusedError(pkg, err.message);
      if (err instanceof PackageReadRefused) throw new ToolRefusedError(pkg, `izzy-ds doesn't load ${pkg}: ${err.file} ${err.reason ?? 'leads outside the repo'}`);
      throw err;
    }
  };
  const impeccable = await find(dir, 'impeccable');
  if (impeccable === null) throw new ToolMissingError('impeccable');
  const optional = impeccable.json.optionalDependencies;
  const pinned = optional !== null && typeof optional === 'object' ? (optional as Record<string, unknown>)[name] : undefined;
  const version = String(impeccable.json.version);
  if (typeof pinned !== 'string') throw new ToolMissingError(name, `impeccable ${version} has no native engine for ${target}`);
  const pin = pinned.replace(/^[^\d]*/, '');
  // From impeccable's real folder, as Node resolves a dependency from the real path of the package that needs it: in
  // pnpm's isolated layout node_modules/impeccable links into node_modules/.pnpm, and the engine is linked only beside
  // that real folder; an install outside the repo keeps its own beside it too. The same bound, so every package.json is
  // still read only in the repo or izzy-ds's install.
  let from: string;
  try {
    from = await realpath(impeccable.dir);
  } catch {
    throw missing();
  }
  const engine = await find(from, name);
  if (engine === null) throw missing();
  if (engine.json.version !== pin) {
    throw new ToolMissingError(name, `impeccable's native engine for ${target} is ${String(engine.json.version)}, but impeccable ${version} needs ${pin}; run npm install`);
  }
  const bin = path.join(engine.dir, 'bin', os === 'windows' ? 'impeccable.exe' : 'impeccable');
  try {
    if (!(await stat(bin)).isFile()) throw missing();
  } catch {
    throw missing();
  }
  const pkgReal = await realpath(engine.dir);
  const binReal = await realpath(bin);
  if (!within(pkgReal, binReal) || within(path.join(pkgReal, 'node_modules'), binReal)) {
    throw new ToolRefusedError(name, `izzy-ds doesn't run ${name}: its binary ${bin} leads outside its package`);
  }
  // spawned directly, outside the module hook: the same trust boundary, for the executable (packages.ts)
  try {
    assertTrustedExecutable(bin, engine.dir, repoOf(dir));
  } catch (err) {
    if (err instanceof PackageCommitted) throw new ToolRefusedError(name, `izzy-ds won't run ${name}: ${err.refusal}`);
    if (err instanceof PackageReadRefused) throw new ToolRefusedError(name, `izzy-ds doesn't run ${name}: its binary ${err.reason ?? 'leads outside the repo'}`);
    throw err;
  }
  return bin;
}

// ---- config ignores, reported ----

const reasonOf = (e: ConfigEntry): string | undefined => (e.kind === 'ignoreValues' ? e.reason : undefined);
const located = (at: EntryAt, root: string) => ({ file: path.join(root, at.file), line: at.line ?? 0, selector: at.selector });

// An entry whose glob is longer than GLOB_MAX, which izzy-ds doesn't evaluate: what it hides stays unattributed (and
// fails), and the entry itself is reported, as a plain finding. Its snippet is the glob's start, not the whole value.
function overLongGlob(e: ConfigEntry, root: string): ImpeccableFinding | null {
  const globs = e.kind === 'ignoreFiles' ? [e.glob] : e.kind === 'ignoreValues' ? (e.files ?? []) : [];
  const glob = globs.find(globTooLong);
  if (glob === undefined) return null;
  const message = `impeccable ignore glob is longer than ${GLOB_MAX} characters; izzy-ds doesn't evaluate it`;
  return {
    antipattern: e.kind === 'ignoreValues' ? e.rule : 'ignore-files', name: message, description: message, severity: 'warning', category: CONFIG_CATEGORY,
    ...located(e.at, root),
    snippet: `${[...glob.slice(0, 2 * 64)].slice(0, 64).join('')}…`,
  };
}

// An entry that may hide a `design-system-*` finding (which no config pass can recover), as a finding in its config file.
function entryFinding(e: ConfigEntry, root: string, cli: string): ImpeccableFinding | null {
  const overLong = overLongGlob(e, root);
  if (overLong !== null) return overLong;
  if (!canHide(e)) return null;
  let rule: string;
  let detail = '';
  if (e.kind === 'ignoreFiles') {
    rule = 'ignore-files';
    detail = ` ${e.glob}`;
  } else {
    if (!isDesignSystem(e.rule)) return null;
    rule = e.rule;
    if (e.kind === 'ignoreValues') detail = ` ${e.value}`;
  }
  const reason = reasonOf(e);
  const fix = reason !== undefined ? ''
    : e.kind === 'ignoreValues'
      ? 'add a reason to the entry (impeccable ignores add-value --reason), or remove it and use an izzy-ds suppression'
      : `impeccable cannot store a reason here; remove the ignore and use an izzy-ds inline marker with a reason, or run ${cli} check --accept <id> --reason "<who: why>"`;
  const message = withHint(`impeccable config hides ${rule}${detail}; izzy-ds reports the ignore as a suppression`, fix);
  return {
    antipattern: rule, name: message, description: message, severity: 'warning', category: CONFIG_CATEGORY,
    ...located(e.at, root),
    snippet: JSON.stringify(e.at.raw),
    suppression: { marker: `impeccable-config:${e.kind}`, ...(reason === undefined ? {} : { reason }) },
  };
}

// An extensions entry that sends its files to another engine than `--no-config` uses: what that engine doesn't report
// there is hidden, and impeccable has no reason form for it, so the finding carries no reason and always fails.
function routingFinding(e: Extension & { at: EntryAt }, root: string, cli: string): ImpeccableFinding {
  const message = `impeccable config hides extensions ${e.ext} (its ${e.engine} engine reads them); izzy-ds reports the ignore as a suppression; ` +
    `impeccable cannot store a reason here; remove the ignore and use an izzy-ds inline marker with a reason, or run ${cli} check --accept <id> --reason "<who: why>"`;
  return {
    antipattern: 'extensions', name: message, description: message, severity: 'warning', category: CONFIG_CATEGORY,
    ...located(e.at, root),
    snippet: JSON.stringify(e.at.raw),
    suppression: { marker: 'impeccable-config:extensions' },
  };
}

// `designSystem.enabled: false` as it takes effect: DESIGN.md drift is hidden wholesale, and impeccable has no reason
// form for it, so the finding carries no reason and always fails.
function designSystemDisabled(at: EntryAt, root: string): ImpeccableFinding {
  const message = `impeccable config turns off design-system checks; remove ${at.selector}: false — izzy-ds checks DESIGN.md drift on every run`;
  return {
    antipattern: 'design-system-disabled', name: message, description: message, severity: 'warning', category: CONFIG_CATEGORY,
    ...located(at, root),
    snippet: JSON.stringify(at.raw),
    suppression: { marker: 'impeccable-config:designSystem' },
  };
}

// ---- stylesheets impeccable reads for a target ----

// engine-v0.1.16 crates/html/src/cascade/build.rs: the static HTML engine reads every `<link>` whose rel holds the word
// `stylesheet` and whose href is not empty and not remote (`http:`, `https:` or `//`, which it never fetches). CSS
// `@import` is skipped (cascade/rules.rs), and the text engine follows nothing.
const STYLESHEET_REL = /\bstylesheet\b/i;
const REMOTE_HREF = /^(https?:)?\/\//i;

/**
 * The rel and href of every `<link` start tag in `html`, wherever it sits: in a script, a comment or foreign content
 * too. The engine's HTML parser (html5ever) makes a link element only from such a tag, so this finds every link it
 * reads, and some it doesn't (refusing more, never less), whatever the two parsers disagree on. Each tag's attributes
 * are read by htmlparser2: entities decoded, and the first of a repeated attribute kept, as html5ever does.
 */
export function linkTags(html: string): { rel: string; href: string }[] {
  const out: { rel: string; href: string }[] = [];
  for (const m of html.matchAll(/<link(?=[\t\n\f\r />])/gi)) {
    let tag: Record<string, string> | null = null;
    const parser = new Parser({
      onopentag(_name, attrs) {
        tag = attrs;
        parser.pause();
      },
    });
    for (let at = m.index; tag === null && at < html.length; at += 4096) parser.write(html.slice(at, at + 4096));
    const attrs = tag as Record<string, string> | null;
    if (attrs !== null) out.push({ rel: attrs.rel ?? '', href: attrs.href ?? '' });
  }
  return out;
}

const within = (dir: string, p: string) => {
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const exists = (p: string) => stat(p).then(() => true, () => false);
const isFile = (p: string) => stat(p).then((s) => s.isFile(), () => false);

/**
 * The file the engine reads for a linked stylesheet (resolve_linked_css_path), or null when finding it would take the
 * engine outside the repo: a root-relative href is looked up from the page's directory upwards, until a folder holding
 * `package.json` or `.git`, and izzy-ds doesn't look above the root for it.
 */
async function linkedFile(root: string, dir: string, href: string): Promise<string | null> {
  const stripped = href.split(/[?#]/)[0]!;
  if (!stripped.startsWith('/') || stripped.startsWith('//')) return path.resolve(dir, stripped);
  const segments = stripped.replace(/^\/+/, '').split(/[/\\]/).filter((p) => p !== '' && p !== '.');
  if (segments.includes('..')) return path.join(dir, segments.filter((p) => p !== '..').join(path.sep));
  const rel = segments.join(path.sep);
  for (let cur = dir; path.dirname(cur) !== cur; cur = path.dirname(cur)) {
    if (!within(root, cur)) return null;
    const candidate = path.join(cur, rel);
    if (await isFile(candidate)) return candidate;
    if ((await exists(path.join(cur, 'package.json'))) || (await exists(path.join(cur, '.git')))) break;
  }
  return path.join(dir, rel);
}

// Whether reading `file` stays in the repo: its path is in it, and so is its real path (nothing is read when it's absent).
async function readStaysInside(root: string, realRoot: string, file: string): Promise<boolean> {
  if (!within(root, file)) return false;
  try {
    return within(realRoot, await realpath(file));
  } catch {
    return true;
  }
}

/**
 * The targets the HTML engine reads (for some pass: with the config's extensions, or without them) that link a
 * stylesheet whose read would leave the repo, each with the refusal that names the link. Those targets aren't passed.
 */
async function outsideLinks(p: WebProject, targets: readonly string[], extensions: readonly Extension[]): Promise<{ abs: string; file: string; error: string }[]> {
  const out: { abs: string; file: string; error: string }[] = [];
  const realRoot = await realpath(p.root);
  for (const abs of targets) {
    if (!path.isAbsolute(abs) || (!usesHtmlEngine(abs, extensions) && !usesHtmlEngine(abs, []))) continue; // a URL is the rendered stage's
    const file = toRepoPath(p.root, abs);
    let text: string;
    try {
      text = await readTextSafe(p.root, file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue; // impeccable can't read it either, and says so
      const why = err instanceof Error ? err.message : String(err);
      out.push({ abs, file, error: `izzy-ds can't read ${file} (${why}), so it can't tell which stylesheets impeccable would read for it; izzy-ds doesn't pass this file` });
      continue;
    }
    for (const { rel, href } of linkTags(text)) {
      if (!STYLESHEET_REL.test(rel) || href === '' || REMOTE_HREF.test(href)) continue;
      const linked = await linkedFile(p.root, path.dirname(abs), href);
      if (linked !== null && (await readStaysInside(p.root, realRoot, linked))) continue;
      out.push({ abs, file, error: `impeccable would read ${href} outside the repo; izzy-ds doesn't pass this file` });
      break;
    }
  }
  return out;
}

// ---- running ----

interface Spawned {
  code: number;
  stdout: string;
  stderr: string;
}

// spawn with an argv array and no shell, in its own process group (execFile drops `detached`), so a timeout kills
// whatever the engine started too. The group joins the stop-signal guard (issue #33): stopping izzy-ds during a scan
// (the rendered stage's URL scan launches a browser) ends it too, SIGTERM first so the engine can close its browser.
// The process is gone when this resolves. Exported for the guard's test.
const SCAN_GRACE_MS = 3000;
export function spawnDetect(
  bin: string, args: string[], cwd: string, timeoutMs: number, env: Record<string, string> | undefined,
): Promise<Spawned & { timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], ...(env === undefined ? {} : { env: { ...process.env, ...env } }) });
    track(child, SCAN_GRACE_MS);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    child.stderr.setEncoding('utf8').on('data', (d: string) => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      signalGroup(child, 'SIGKILL');
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ timedOut, code: 1, stdout, stderr: `${stderr}\n${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ timedOut, code: code ?? 1, stdout, stderr });
    });
  });
}

const tail = (s: string, n: number) => s.split('\n').filter((l) => l.trim() !== '').slice(-n).join('\n');

function parseFindings(stdout: string): ImpeccableFinding[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? (parsed as ImpeccableFinding[]) : null;
  } catch {
    return null;
  }
}

/**
 * How many targets one impeccable run takes: at most `files`, and at most `chars` of argv (each target's length plus a
 * separator), well under ARG_MAX on macOS (1 MiB, environment included) and Linux, so a large repo never hits E2BIG.
 */
export const IMPECCABLE_BATCH = { files: 200, chars: 96 * 1024 } as const;

/** `targets` in order, cut into batches within `limit`; a target longer than `chars` runs alone. */
export function targetBatches(targets: readonly string[], limit: { files: number; chars: number }): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let chars = 0;
  for (const t of targets) {
    const cost = t.length + 1;
    if (batch.length > 0 && (batch.length >= limit.files || chars + cost > limit.chars)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(t);
    chars += cost;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

// One detect pass over every target, one impeccable run per batch; the first batch that fails fails the pass.
async function pass(
  bin: string, p: WebProject, targets: string[], extra: string[], timeoutMs: number, limit: { files: number; chars: number },
  env: Record<string, string> | undefined,
): Promise<{ raw: ImpeccableFinding[]; error?: string }> {
  const raw: ImpeccableFinding[] = [];
  for (const batch of targetBatches(targets, limit)) {
    const out = await spawnDetect(bin, ['detect', '--json', '--no-inline-ignores', ...extra, ...batch], p.root, timeoutMs, env);
    if (out.timedOut) return { raw: [], error: `impeccable timed out after ${timeoutMs / 1000} s` };
    if (out.code !== 0 && out.code !== 2) return { raw: [], error: tail(out.stderr, 20) || `impeccable exited with ${out.code}` };
    const found = parseFindings(out.stdout);
    if (found === null) return { raw: [], error: `impeccable printed no JSON: ${tail(out.stdout + out.stderr, 20)}` };
    raw.push(...found);
  }
  return { raw };
}

const key = (f: ImpeccableFinding) => `${f.antipattern}\0${f.file}\0${f.line}\0${f.snippet}\0${f.selector ?? ''}`;

/**
 * The findings the config hides, with the entry that hides each. They are in the `--no-config` pass (`without`) and not
 * in the pass with the config but no DESIGN.md (`withConfig`), nor among the reported ones (`seen`). One no ignore hides
 * (such as one only the engine `--no-config` routes its file to makes) is still reported, as
 * `impeccable-config:unattributed` without a reason, so it fails.
 */
async function hiddenFindings(
  config: EffectiveConfig, p: WebProject, without: ImpeccableFinding[], withConfig: ImpeccableFinding[], seen: Set<string>,
): Promise<ImpeccableFinding[]> {
  const kept = new Set(withConfig.map(key));
  const cwd = await realpath(p.root); // the engine's working directory, as getcwd reports it
  const hidden: ImpeccableFinding[] = [];
  for (const f of without) {
    if (kept.has(key(f)) || seen.has(key(f)) || isDesignSystem(f.antipattern)) continue;
    const by = hiddenBy(config, f, cwd);
    if (by === undefined) {
      hidden.push({ ...f, suppression: { marker: 'impeccable-config:unattributed' } });
      continue;
    }
    const reason = reasonOf(by);
    hidden.push({ ...f, suppression: { marker: `impeccable-config:${by.kind}`, ...(reason === undefined ? {} : { reason }) } });
  }
  return hidden;
}

// ---- inline markers ----

const LANG_SYNTAX: Readonly<Record<string, 'css' | 'scss' | 'less'>> = { css: 'css', postcss: 'css', scss: 'scss', less: 'less' };

/**
 * A file's impeccable markers, from the comments its parsers recognise, as the other runners read theirs: postcss
 * (postcss-scss, postcss-less) for a stylesheet; for a markup file or a script, the comments and `<style>` blocks its own
 * parser found (templates/markers.ts: oxc, the Astro, Vue and Svelte parsers, htmlparser2 for HTML), each block's CSS
 * comments read by postcss in place. Marker-like text in a string or an attribute is no comment, and a `<style>` element
 * in a template expression's string is no style block, so neither annotates anything. A file no parser reads (or one
 * that doesn't parse) has no markers.
 */
async function markersOf(p: WebProject, file: string, text: string, sources: MarkerSourcesOf): Promise<Suppression[]> {
  const starts = lineStarts(text);
  const ext = path.posix.extname(file).toLowerCase();
  const comments: MarkerComment[] = [];
  const css = async (lang: string, source: string) => {
    const kind = LANG_SYNTAX[lang];
    if (kind === undefined) return;
    try {
      comments.push(...styleComments((await loadSyntax(p, kind)).parse(source), starts));
    } catch {
      // unparsable, or its parser isn't installed: no markers
    }
  };
  if (CSS_EXT.has(ext)) await css(ext.slice(1) === 'pcss' ? 'postcss' : ext.slice(1), text);
  else if (MARKUP_EXT.has(ext) || SCRIPT_EXT.has(ext)) {
    let found: MarkerSources;
    try {
      found = await sources(file, text);
    } catch {
      return []; // unparsable, or its parser isn't installed: no markers
    }
    comments.push(...found.comments);
    // each `<style>` block parsed in place: the rest of the file blanked, so offsets and lines are the file's
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    for (const b of found.styles) {
      await css(b.lang, blank(text.slice(0, b.contentStart)) + b.content + blank(text.slice(b.contentStart + b.content.length)));
    }
  }
  return suppressionsOf(comments, starts.length);
}

/** A markup or script file's comments and `<style>` blocks (markerSourcesOf); a run that parsed the file already hands its own. */
export type MarkerSourcesOf = (file: string, text: string) => Promise<MarkerSources>;

// Sets `suppression` on findings an inline impeccable marker of their file covers (Plan 4 Task 4); never honoured.
async function annotateInline(raw: ImpeccableFinding[], p: WebProject, sources: MarkerSourcesOf): Promise<ImpeccableFinding[]> {
  const byFile = new Map<string, Suppression[]>();
  for (const f of raw) {
    if (!path.isAbsolute(f.file) || f.suppression !== undefined) continue;
    const rel = toRepoPath(p.root, f.file);
    if (byFile.has(rel)) continue;
    try {
      byFile.set(rel, await markersOf(p, rel, await readTextSafe(p.root, rel), sources));
    } catch {
      byFile.set(rel, []); // not readable inside the repo: no markers to report
    }
  }
  return raw.map((f) => {
    if (!path.isAbsolute(f.file)) return f;
    const found = annotate([toFinding(f, p.root)], byFile)[0]?.suppression;
    return found === undefined || f.suppression !== undefined ? f : { ...f, suppression: found };
  });
}

/**
 * Runs `impeccable detect` on files (absolute) or URLs, with cwd = the repo root, in batches of `opts.batch`
 * (IMPECCABLE_BATCH by default). The timeout applies to each run. `failed` names the targets it wasn't given (a linked
 * stylesheet or a DESIGN.md outside the repo), each with why. `opts.markers` gives a markup or script file's parsed
 * comments and `<style>` blocks, for its markers, and `opts.design` the run's DESIGN.md lookups (designLookups).
 * `opts.env` is added to the engine's environment (the rendered stage's IMPECCABLE_BROWSER); without it the engine
 * inherits izzy-ds's environment as it is. `opts.cli` is the izzy-ds a config finding names, in cliCommand's form (the
 * report stores it; check's terminal output rewrites it for the reader). Throws ToolMissingError when the native engine
 * isn't installed.
 */
export async function runImpeccable(
  p: WebProject, targets: string[],
  opts: {
    timeoutMs?: number; batch?: { files: number; chars: number }; markers?: MarkerSourcesOf; design?: (target: string) => Promise<DesignLookup>;
    env?: Record<string, string>;
    cli: string;
  },
): Promise<{ raw: ImpeccableFinding[]; error?: string; failed: { file: string; error: string }[] }> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const limit = opts.batch ?? IMPECCABLE_BATCH;
  const bin = await engineBinary(p.dir, p.root);
  let config: EffectiveConfig;
  try {
    config = await readEffectiveConfig(p.root);
  } catch (err) {
    if (err instanceof ImpeccableConfigError) return { raw: [], error: err.message, failed: [] };
    throw err;
  }
  const refused = await outsideLinks(p, targets, config.extensions);
  if (config.designSystemOff === null) { // with design-system checks off, the engine looks for no DESIGN.md
    const design = opts.design ?? designLookups(p.root);
    for (const abs of targets) {
      if (!path.isAbsolute(abs) || refused.some((r) => r.abs === abs) || (await design(abs)).kind !== 'outside') continue;
      const file = toRepoPath(p.root, abs);
      refused.push({ abs, file, error: `impeccable would look for DESIGN.md outside the repo from ${file}; izzy-ds doesn't pass this file` });
    }
  }
  const failed = refused.map(({ file, error }) => ({ file, error }));
  const given = targets.filter((t) => !refused.some((r) => r.abs === t));

  const first = await pass(bin, p, given, [], timeoutMs, limit, opts.env);
  if (first.error !== undefined) return { raw: [], error: first.error, failed };
  let raw = first.raw;
  if (config.designSystemOff !== null) raw = [...raw, designSystemDisabled(config.designSystemOff, p.root)];

  const entries: ConfigEntry[] = [...config.ignoreFiles, ...config.ignoreRules, ...config.ignoreValues];
  const routing = config.extensions.filter((e): e is Extension & { at: EntryAt } => e.at !== undefined && reroutes(e));
  if (entries.length > 0 || routing.length > 0) {
    const withConfig = await pass(bin, p, given, ['--no-design-system'], timeoutMs, limit, opts.env);
    if (withConfig.error !== undefined) return { raw: [], error: withConfig.error, failed };
    const without = await pass(bin, p, given, ['--no-config'], timeoutMs, limit, opts.env);
    if (without.error !== undefined) return { raw: [], error: without.error, failed };
    const hidden = await hiddenFindings(config, p, without.raw, withConfig.raw, new Set(raw.map(key)));
    const listed = [
      ...entries.map((e) => entryFinding(e, p.root, opts.cli)).filter((f): f is ImpeccableFinding => f !== null),
      ...routing.map((e) => routingFinding(e, p.root, opts.cli)),
    ];
    raw = [...raw, ...hidden, ...listed];
  }
  return { raw: await annotateInline(raw, p, opts.markers ?? (async (file, text) => markerSourcesOf(await parseTemplate(file, text, p)))), failed };
}
