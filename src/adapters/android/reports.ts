import { XMLParser } from 'fast-xml-parser';
import { toolPathToRepo } from './paths.js';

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

export function parseDetektSarif(sarif: string, root: string, realRoot: string): Parsed {
  let doc: unknown;
  try {
    doc = JSON.parse(sarif);
  } catch (e) {
    throw new Error(`detekt SARIF report is not valid JSON: ${(e as Error).message}`);
  }
  if (!isRecord(doc) || !Array.isArray(doc.runs)) {
    throw new Error('detekt SARIF report has no runs[] array');
  }
  const out: Parsed = { findings: [], outsideRoot: [] };
  for (const run of doc.runs) {
    if (!isRecord(run)) continue;
    for (const result of asArray(run.results)) {
      if (!isRecord(result) || typeof result.ruleId !== 'string') continue;
      const ruleId = result.ruleId.replace(/^detekt\./, '');
      // Rules that are not ours (a stray detekt rule) are dropped, so they can't abort mapping.
      if (!ruleId.startsWith('IzzyDs.') && !ruleId.startsWith('Compose.')) continue;
      const physical = asArray(result.locations).map((l) => (isRecord(l) ? l.physicalLocation : undefined)).find(isRecord);
      const artifact = physical && isRecord(physical.artifactLocation) ? physical.artifactLocation : undefined;
      const uri = artifact && typeof artifact.uri === 'string' ? artifact.uri : undefined;
      const text = isRecord(result.message) && typeof result.message.text === 'string' ? result.message.text : '';
      if (uri === undefined) {
        out.outsideRoot.push(`${ruleId}: ${text} (no location)`);
        continue;
      }
      const file = toolPathToRepo(root, realRoot, uri, { uri: true });
      if (file === null) {
        out.outsideRoot.push(uri);
        continue;
      }
      const region = physical && isRecord(physical.region) ? physical.region : undefined;
      const finding: ToolFinding = {
        tool: 'detekt',
        ruleId,
        file,
        ...decodeIzzySuffix(text),
      };
      const line = asPositiveInt(region?.startLine);
      const column = asPositiveInt(region?.startColumn);
      if (line !== undefined) finding.line = line;
      if (column !== undefined) finding.column = column;
      out.findings.push(finding);
    }
  }
  return out;
}

export function parseLintXml(xml: string, root: string, realRoot: string): Parsed & { baselineApplied: boolean } {
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseAttributeValue: false });
  let doc: unknown;
  try {
    doc = parser.parse(xml);
  } catch (e) {
    throw new Error(`Lint XML report is not valid XML: ${(e as Error).message}`);
  }
  if (!isRecord(doc) || doc.issues === undefined) throw new Error('Lint XML report has no <issues> element');
  const issues = isRecord(doc.issues) ? asArray(doc.issues.issue) : [];
  const out: Parsed & { baselineApplied: boolean } = { findings: [], outsideRoot: [], baselineApplied: false };
  for (const issue of issues) {
    if (!isRecord(issue)) continue;
    const id = issue['@_id'];
    if (typeof id !== 'string') continue;
    if (id === 'LintBaseline') {
      out.baselineApplied = true;
      continue;
    }
    const location = asArray(issue.location).find(isRecord);
    const reported = location?.['@_file'];
    if (typeof reported !== 'string') continue;
    const file = toolPathToRepo(root, realRoot, reported);
    if (file === null) {
      out.outsideRoot.push(reported);
      continue;
    }
    const finding: ToolFinding = {
      tool: 'lint',
      ruleId: id,
      file,
      message: typeof issue['@_message'] === 'string' ? issue['@_message'] : '',
    };
    const line = asPositiveInt(location?.['@_line']);
    const column = asPositiveInt(location?.['@_column']);
    if (line !== undefined) finding.line = line;
    if (column !== undefined) finding.column = column;
    out.findings.push(finding);
  }
  return out;
}

const IZZY_RULES: Record<string, string> = {
  'IzzyDs.DsTokenUse': 'android/ds-token-use',
  'IzzyDs.DsRawValue': 'android/ds-raw-value',
  'IzzyDs.DsHardcodedText': 'android/ds-hardcoded-text',
};

export function findingRuleId(f: ToolFinding): string {
  if (f.tool === 'lint') return `android/lint.${f.ruleId}`;
  const mapped = IZZY_RULES[f.ruleId];
  if (mapped) return mapped;
  if (f.ruleId.startsWith('Compose.')) return `android/compose-rules.${f.ruleId.slice('Compose.'.length)}`;
  throw new Error(`No finding rule id for detekt rule '${f.ruleId}'`);
}
