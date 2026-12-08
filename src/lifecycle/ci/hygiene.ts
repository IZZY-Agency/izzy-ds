// The workflow hygiene rules of spec §9.6, checked on the text of every workflow a plan creates. One message per rule,
// however many ways the rule is broken.
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const USES = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
const DIGEST = /@sha256:[0-9a-f]{64}$/;

function triggers(on: unknown): string[] {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.filter((e): e is string => typeof e === 'string');
  return isObj(on) ? Object.keys(on) : [];
}

// GitHub expression contexts are case-insensitive; `secrets` as a context, not as a property (`steps.x.secrets`) or a
// longer name (`my_secrets`).
const SECRETS_CONTEXT = /(?<![\w.-])secrets(?![\w-])/i;
const EXPRESSION = /\$\{\{([\s\S]*?)\}\}/g;

// Every string in the parsed workflow, keys included, so a YAML escape (`"s\x65crets"`) can't hide a word from the scan.
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const e of v) strings(e, out);
  else if (isObj(v)) {
    for (const [k, e] of Object.entries(v)) {
      out.push(k);
      strings(e, out);
    }
  }
  return out;
}

const imageOf = (v: unknown): string | null => (typeof v === 'string' ? v : isObj(v) && typeof v.image === 'string' ? v.image : null);

export function workflowHygieneProblems(yamlText: string): string[] {
  let doc: unknown;
  try {
    doc = parse(yamlText);
  } catch (e) {
    return [`the workflow isn't valid YAML: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`];
  }
  if (!isObj(doc)) return ["the workflow isn't a YAML mapping"];
  const problems: string[] = [];

  const on = triggers(doc.on);
  if (!on.includes('pull_request')) problems.push('`on` must include pull_request');
  if (on.includes('pull_request_target')) problems.push('`on` must not contain pull_request_target');

  if (!isDeepStrictEqual(doc.permissions, { contents: 'read' })) problems.push('the top-level `permissions` must be exactly `contents: read`');

  const jobs = isObj(doc.jobs) ? Object.entries(doc.jobs).filter((e): e is [string, Obj] => isObj(e[1])) : [];
  const secretish: string[] = [];
  const texts = [yamlText, ...strings(doc)];
  if (texts.some((t) => t.includes('secrets.'))) secretish.push('the text contains `secrets.`');
  if (texts.some((t) => t.includes('id-token'))) secretish.push('the text contains `id-token`');
  // `if:` is an expression without `${{ }}`, on a job and on a step
  const expressions = texts.flatMap((t) => [...t.matchAll(EXPRESSION)].map((m) => m[1]!));
  for (const [, job] of jobs) {
    if (typeof job.if === 'string') expressions.push(job.if);
    for (const step of Array.isArray(job.steps) ? job.steps : []) if (isObj(step) && typeof step.if === 'string') expressions.push(step.if);
  }
  if (expressions.some((e) => SECRETS_CONTEXT.test(e))) secretish.push('an expression reads the `secrets` context');
  for (const [name, job] of jobs) for (const key of ['permissions', 'environment', 'secrets']) if (key in job) secretish.push(`job ${name} sets \`${key}\``);
  if (secretish.length > 0) problems.push(`no job may set permissions, environment or secrets, and no secret or id-token may be used (${secretish.join('; ')})`);

  const unpinned: string[] = [];
  const unchecked: string[] = [];
  const noTimeout: string[] = [];
  for (const [name, job] of jobs) {
    if (typeof job['timeout-minutes'] !== 'number' || !Number.isFinite(job['timeout-minutes']) || job['timeout-minutes'] <= 0) noTimeout.push(name);
    const uses: unknown[] = [job.uses];
    const images: unknown[] = [job.container];
    if (isObj(job.services)) images.push(...Object.values(job.services));
    for (const step of Array.isArray(job.steps) ? job.steps : []) {
      if (!isObj(step)) continue;
      uses.push(step.uses);
      if (typeof step.uses === 'string' && step.uses.toLowerCase().startsWith('actions/checkout@')) {
        const w = isObj(step.with) ? step.with['persist-credentials'] : undefined;
        if (w !== false && w !== 'false') unchecked.push(`${name}: ${step.uses}`);
      }
    }
    for (const u of uses) if (u !== undefined && (typeof u !== 'string' || !USES.test(u))) unpinned.push(String(u));
    for (const i of images) {
      if (i === undefined || i === null) continue;
      const image = imageOf(i);
      if (image === null || !DIGEST.test(image)) unpinned.push(String(image ?? JSON.stringify(i)));
    }
  }
  if (unpinned.length > 0) problems.push(`every \`uses:\` must be <owner>/<repo>[/path]@<40 hex> and every container image pinned @sha256:<64 hex> (not pinned: ${unpinned.join(', ')})`);
  if (unchecked.length > 0) problems.push(`every checkout needs \`persist-credentials: false\` (${unchecked.join(', ')})`);
  if (noTimeout.length > 0) problems.push(`every job needs a numeric \`timeout-minutes\` (${noTimeout.join(', ')})`);
  return problems;
}
