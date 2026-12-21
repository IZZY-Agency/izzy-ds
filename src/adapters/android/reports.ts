import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { z } from 'zod';
import { reportedToAbsolute, resolveToolPath } from './paths.js';
import { decodeXmlText } from './res-xml.js';

export interface ToolFinding {
  tool: 'detekt' | 'lint';
  ruleId: string;
  file: string;
  line?: number;
  column?: number;
  message: string;
  symbol?: string;
  snippet?: string;
}

export interface Parsed {
  findings: ToolFinding[];
  /** The reported locations that map outside the repo root, as the tool wrote them. */
  outsideRoot: string[];
}

const SUFFIX = / \[izzy-ds:([^\]]*)\]$/;

function percentDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Splits the ` [izzy-ds:symbol=<pct>;snippet=<pct>]` suffix the Kotlin rules append. */
export function decodeIzzySuffix(message: string): { message: string; symbol?: string; snippet?: string } {
  const match = SUFFIX.exec(message);
  if (!match) return { message };
  const out: { message: string; symbol?: string; snippet?: string } = { message: message.slice(0, match.index) };
  for (const part of (match[1] ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const value = percentDecode(part.slice(eq + 1));
    if (key === 'symbol') out.symbol = value;
    else if (key === 'snippet') out.snippet = value;
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const asPositiveInt = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/**
 * `realRoot`: the repository root. `analysisBase`: the absolute folder the tool resolved relative paths against (the
 * `--base-path` given to detekt, Lint's project folder), used only for a relative path whose base the report itself
 * does not declare (detekt 2.0.0-alpha.6 writes `uriBaseId: "%SRCROOT%"` and never declares it).
 */
export interface ReportContext {
  realRoot: string;
  analysisBase?: string;
}

/** A location that gives no repo file: its file is missing, it can't be resolved, its base is unknown, or it has none. */
export interface Unresolved {
  ruleId: string;
  reason: 'missing' | 'unresolvable' | 'unresolved-base' | 'no-location';
  detail: string;
}

export interface Parsed {
  findings: ToolFinding[];
  /** The reported locations that resolve to a file outside the repo root, as the tool wrote them. */
  outsideRoot: string[];
  unresolved: Unresolved[];
}

type Place = { kind: 'file'; file: string } | { kind: 'outside-root'; reported: string } | { kind: 'unresolved'; reason: Unresolved['reason']; detail: string };

async function place(reported: string, base: string | undefined, ctx: ReportContext): Promise<Place> {
  const abs = reportedToAbsolute(reported, base);
  if (abs.kind === 'unresolvable') return { kind: 'unresolved', reason: abs.needsBase ? 'unresolved-base' : 'unresolvable', detail: abs.detail };
  const resolved = await resolveToolPath(ctx.realRoot, abs.path);
  if (resolved.kind === 'file') return { kind: 'file', file: resolved.file };
  if (resolved.kind === 'outside-root') return { kind: 'outside-root', reported };
  if (resolved.kind === 'missing') return { kind: 'unresolved', reason: 'missing', detail: `${reported}: no such file (${resolved.path})` };
  return { kind: 'unresolved', reason: 'unresolvable', detail: resolved.detail };
}

const isRelativeRef = (uri: string): boolean => !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(uri) && !uri.startsWith('/') && !uri.startsWith('\\\\');

// The base a run declares for `id` (SARIF 3.4.4: originalUriBaseIds, an artifactLocation that may itself name a base),
// as an absolute path; undefined when the run does not declare it.
function declaredBase(run: Record<string, unknown>, id: string, depth = 0): { path: string } | { problem: string } | undefined {
  const bases = isRecord(run.originalUriBaseIds) ? run.originalUriBaseIds : undefined;
  const entry = bases?.[id];
  if (!isRecord(entry)) return undefined;
  if (depth > 8) return { problem: `uriBaseId ${id} is part of a cycle` };
  const uri = typeof entry.uri === 'string' ? entry.uri : undefined;
  if (uri === undefined) return { problem: `uriBaseId ${id} is declared without a uri` };
  if (isRelativeRef(uri)) {
    const parentId = typeof entry.uriBaseId === 'string' ? entry.uriBaseId : undefined;
    const parent = parentId === undefined ? undefined : declaredBase(run, parentId, depth + 1);
    if (parent === undefined || 'problem' in parent) return parent ?? { problem: `uriBaseId ${id} is relative (${uri}) with no base` };
    const abs = reportedToAbsolute(uri, parent.path);
    return abs.kind === 'absolute' ? { path: abs.path } : { problem: abs.detail };
  }
  const abs = reportedToAbsolute(uri, undefined);
  return abs.kind === 'absolute' ? { path: abs.path } : { problem: `uriBaseId ${id}: ${abs.detail}` };
}

async function sarifPlace(run: Record<string, unknown>, artifact: Record<string, unknown>, ctx: ReportContext): Promise<Place> {
  const uri = artifact.uri as string;
  if (!isRelativeRef(uri)) return place(uri, undefined, ctx);
  const id = typeof artifact.uriBaseId === 'string' ? artifact.uriBaseId : undefined;
  const declared = id === undefined ? undefined : declaredBase(run, id);
  if (declared !== undefined && 'problem' in declared) return { kind: 'unresolved', reason: 'unresolved-base', detail: `${uri}: ${declared.problem}` };
  const base = declared?.path ?? ctx.analysisBase;
  if (base === undefined) {
    const why = id === undefined ? 'has no uriBaseId' : `names uriBaseId ${id}, which the run does not declare`;
    return { kind: 'unresolved', reason: 'unresolved-base', detail: `${uri} ${why}, and no analysis base was given` };
  }
  return place(uri, base, ctx);
}

/** Every result of every run with where it is, whatever its rule; parseDetektSarif keeps the kit's rules only. */
export async function locateSarifResults(sarif: string, ctx: ReportContext): Promise<{ ruleId: string; text: string; result: Record<string, unknown>; place: Place }[]> {
  let doc: unknown;
  try {
    doc = JSON.parse(sarif);
  } catch (e) {
    throw new Error(`detekt SARIF report is not valid JSON: ${(e as Error).message}`);
  }
  if (!isRecord(doc) || !Array.isArray(doc.runs)) {
    throw new Error('detekt SARIF report has no runs[] array');
  }
  const out: { ruleId: string; text: string; result: Record<string, unknown>; place: Place }[] = [];
  for (const run of doc.runs) {
    if (!isRecord(run)) continue;
    for (const [n, result] of asArray(run.results).entries()) {
      // Both engines give every result a ruleId and a message text; an entry without them is never skipped (T02).
      if (!isRecord(result) || typeof result.ruleId !== 'string' || result.ruleId === '' || !isRecord(result.message) || typeof result.message.text !== 'string') {
        throw new Error(`detekt SARIF report's result ${n + 1} is not one detekt writes: it needs a ruleId and a message text`);
      }
      const ruleId = result.ruleId.replace(/^detekt\./, '');
      const text = result.message.text;
      const physical = asArray(result.locations).map((l) => (isRecord(l) ? l.physicalLocation : undefined)).find(isRecord);
      const artifact = physical && isRecord(physical.artifactLocation) ? physical.artifactLocation : undefined;
      const where: Place =
        artifact && typeof artifact.uri === 'string'
          ? await sarifPlace(run, artifact, ctx)
          : { kind: 'unresolved', reason: 'no-location', detail: `${ruleId}: ${text} (no location)` };
      out.push({ ruleId, text, result, place: where });
    }
  }
  return out;
}

function record(out: Parsed, ruleId: string, where: Place): string | null {
  if (where.kind === 'file') return where.file;
  if (where.kind === 'outside-root') out.outsideRoot.push(where.reported);
  else out.unresolved.push({ ruleId, reason: where.reason, detail: where.detail });
  return null;
}

/** `named`: every repository file a result names, whatever its rule, so the caller can hold the report to what it asked. */
export async function parseDetektSarif(sarif: string, ctx: ReportContext): Promise<Parsed & { named: { file: string; ruleId: string }[] }> {
  const out: Parsed & { named: { file: string; ruleId: string }[] } = { findings: [], outsideRoot: [], unresolved: [], named: [] };
  for (const { ruleId, text, result, place: where } of await locateSarifResults(sarif, ctx)) {
    const file = record(out, ruleId, where);
    if (file === null) continue;
    out.named.push({ file, ruleId });
    // Rules that are not ours (a stray detekt rule) give no finding, so they can't abort mapping.
    if (!ruleId.startsWith('IzzyDs.') && !ruleId.startsWith('Compose.')) continue;
    const physical = asArray(result.locations).map((l) => (isRecord(l) ? l.physicalLocation : undefined)).find(isRecord);
    const region = physical && isRecord(physical.region) ? physical.region : undefined;
    const finding: ToolFinding = { tool: 'detekt', ruleId, file, ...decodeIzzySuffix(text) };
    const line = asPositiveInt(region?.startLine);
    const column = asPositiveInt(region?.startColumn);
    if (line !== undefined) finding.line = line;
    if (column !== undefined) finding.column = column;
    out.findings.push(finding);
  }
  return out;
}

// The report format the parser is proven on: what AGP 9.4.1's Lint writes (test/fixtures/android/reports/real). Pinned,
// not "any integer": another number is another report shape, and a shape nobody has read is an error, never a clean run.
const LINT_FORMAT = '6';

/**
 * `lintBaseline`: the messages of Lint's own `LintBaseline` issues, as Lint wrote them. They say a baseline file was
 * read (and how many issues it filtered or no longer matches); whether a baseline was enabled is the invocation's to
 * say (Task 8), never this report's. `lintErrors`: Lint's `LintError` issues (it failed to analyse a file), as
 * `<file>: <message>`. Throws for a report or an issue that is not what Lint writes.
 */
export async function parseLintXml(xml: string, ctx: ReportContext): Promise<Parsed & { lintBaseline: string[]; lintErrors: string[] }> {
  const valid = XMLValidator.validate(xml);
  if (valid !== true) {
    throw new Error(`Lint XML report is not well-formed XML (${valid.err.code} at ${valid.err.line}:${valid.err.col}: ${valid.err.msg})`);
  }
  // The parser's own entity processing leaves numeric references as written (Lint writes a newline as &#xA;), so it is
  // off and every value read here is decoded once by decodeXmlText, as the copy rules do.
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false, processEntities: false });
  const doc: unknown = parser.parse(xml);
  const attr = (node: Record<string, unknown> | undefined, name: string): string | undefined => {
    const raw = node?.[`@_${name}`];
    return typeof raw === 'string' ? decodeXmlText(raw) : undefined;
  };
  // What Lint's XML reporter writes: one <issues format="6" by="lint <version>"> root holding only <issue> elements,
  // each with an id and at least one <location file="…">. Anything else is not a Lint report, and an issue that breaks
  // the shape is not a finding.
  const roots = isRecord(doc) ? Object.keys(doc).filter((k) => k !== '?xml') : [];
  if (!isRecord(doc) || roots.length !== 1 || roots[0] !== 'issues' || Array.isArray(doc.issues)) throw new Error('Lint XML report is not one <issues> element');
  if (!isRecord(doc.issues) || typeof doc.issues['@_format'] !== 'string') throw new Error('Lint XML report\'s <issues> has no format attribute');
  const format = attr(doc.issues, 'format');
  const by = attr(doc.issues, 'by');
  if (format !== LINT_FORMAT) throw new Error(`Lint XML report is of format ${JSON.stringify(format)}; izzy-ds reads format "${LINT_FORMAT}"`);
  if (by === undefined || !by.startsWith('lint ')) throw new Error(`Lint XML report was not written by Lint (its by attribute is ${JSON.stringify(by) ?? 'missing'})`);
  const other = Object.keys(doc.issues).filter((k) => !k.startsWith('@_') && k !== 'issue');
  if (other.length > 0) throw new Error(`Lint XML report's <issues> holds ${other.map((k) => (k === '#text' ? 'text' : `<${k}>`)).join(', ')}, which is not an <issue>`);
  const issues = asArray(doc.issues.issue);
  const out: Parsed & { lintBaseline: string[]; lintErrors: string[] } = { findings: [], outsideRoot: [], unresolved: [], lintBaseline: [], lintErrors: [] };
  for (const [n, issue] of issues.entries()) {
    const id = isRecord(issue) ? attr(issue, 'id') : undefined;
    const location = isRecord(issue) ? asArray(issue.location).find(isRecord) : undefined;
    const reported = attr(location, 'file');
    if (!isRecord(issue) || id === undefined || id === '' || reported === undefined || reported === '') {
      throw new Error(`Lint XML report's issue ${n + 1} has no id or no location file, so it is not one Lint writes`);
    }
    const message = attr(issue, 'message') ?? '';
    if (id === 'LintError') {
      out.lintErrors.push(`${reported}: ${message}`); // Lint's own failure to analyse, never a rule finding
      continue;
    }
    if (id === 'LintBaseline') {
      out.lintBaseline.push(message);
      continue;
    }
    const file = record(out, id, await place(reported, ctx.analysisBase, ctx));
    if (file === null) continue;
    const finding: ToolFinding = { tool: 'lint', ruleId: id, file, message };
    const line = asPositiveInt(attr(location, 'line'));
    const column = asPositiveInt(attr(location, 'column'));
    if (line !== undefined) finding.line = line;
    if (column !== undefined) finding.column = column;
    out.findings.push(finding);
  }
  return out;
}

/**
 * The record the kit's Gradle plugin writes beside the Lint report, after it (`<lintOut>.run.json`): what the plugin
 * applied in that invocation. Without it an empty report can't be told from one for another module or variant, or from a
 * kit that ignored what it was asked (T03). Version 2 adds the folders Lint covered, relative to the Gradle root: the
 * module's own (`projectDir`) and those of the variant's project dependencies (`dependencyDirs`), which the kit's run
 * checks too (`lint.checkDependencies`). Only a kit older than this izzy-ds writes version 1.
 */
const lintRecordSchema = z.strictObject({
  version: z.literal(2),
  module: z.string(),
  variant: z.string(),
  checks: z.array(z.string()),
  composeLints: z.boolean(),
  projectDir: z.string(),
  dependencyDirs: z.array(z.string()),
});
export type LintRun = Pick<z.infer<typeof lintRecordSchema>, 'module' | 'variant' | 'checks' | 'composeLints'>;
export type LintRecord = Omit<z.infer<typeof lintRecordSchema>, 'version'>;

/**
 * Reads the record `text` against what was `asked` (the checks as a set): the record when it says Lint ran exactly that,
 * `older` for a version-1 record (an installed kit older than the running izzy-ds), or why it proves nothing.
 */
export function readLintRecord(text: string, asked: LintRun): { record: LintRecord } | { older: true } | { problem: string } {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    return { problem: `is not JSON (${(err as Error).message})` };
  }
  if (typeof doc === 'object' && doc !== null && (doc as { version?: unknown }).version === 1) return { older: true };
  const parsed = lintRecordSchema.safeParse(doc);
  if (!parsed.success) {
    return { problem: `is not the record the izzy-ds Gradle plugin writes (${parsed.error.issues.map((i) => `${i.path.join('.') || 'record'}: ${i.message}`).join('; ')})` };
  }
  const { version: _, ...ran } = parsed.data;
  const differs = (['module', 'variant', 'composeLints'] as const)
    .filter((k) => ran[k] !== asked[k])
    .map((k) => `${k} is ${JSON.stringify(ran[k])}, not ${JSON.stringify(asked[k])}`);
  const lacking = asked.checks.filter((c) => !ran.checks.includes(c));
  const added = ran.checks.filter((c) => !asked.checks.includes(c));
  if (lacking.length > 0) differs.push(`checks lack ${lacking.join(', ')}`);
  if (added.length > 0) differs.push(`checks add ${added.join(', ')}`);
  return differs.length === 0 ? { record: ran } : { problem: `says Lint did not run what was asked: ${differs.join('; ')}` };
}

const IZZY_RULES: Record<string, string> = {
  'IzzyDs.DsTokenUse': 'android/ds-token-use',
  'IzzyDs.DsRawValue': 'android/ds-raw-value',
  'IzzyDs.DsHardcodedText': 'android/ds-hardcoded-text',
};

/** The message of a finding: the tool's own, and for Lint skipping the kit's Compose checks (an Android Gradle plugin whose
 * Lint can't load them), the fact that they did not run and the ways out; the developer did not choose those checks. */
export function findingMessage(f: ToolFinding): string {
  if (f.tool === 'lint' && f.ruleId === 'ObsoleteLintCustomCheck' && f.message.includes('ComposeLintsIssueRegistry')) {
    return `${f.message}\n\nThese are the kit's Compose lint checks (compose-lint-checks): they did not run. Use the Android Gradle plugin version the kit installs with, or set platforms.android.options.composeLints to false in .izzy-ds/config.json.`;
  }
  return f.message;
}

export function findingRuleId(f: ToolFinding): string {
  if (f.tool === 'lint') return `android/lint.${f.ruleId}`;
  const mapped = IZZY_RULES[f.ruleId];
  if (mapped) return mapped;
  if (f.ruleId.startsWith('Compose.')) return `android/compose-rules.${f.ruleId.slice('Compose.'.length)}`;
  throw new Error(`No finding rule id for detekt rule '${f.ruleId}'`);
}
