// Says what failed in a run of nightly.yml: `node scripts/nightly-issues.mjs <folder>`, in the workflow's last job. The
// folder holds what each job handed on: job.json (its test file and how its tests ended) and vitest.json (vitest's report).
//
// Each test file that failed has one issue, found by its title among those the workflow itself opened: an open one gets a
// comment; with none open a new one is opened, which names the last closed one. A closed issue is never opened again.
// FILES names every file the run was to test, so a job that handed nothing on is a failure too.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters } from 'node:util';

/** @typedef {{ file: string, why: string, tests: { name: string, message: string }[] }} Failure */
/** @typedef {{ repository: string, url: string, attempt: string, commit: string, branch: string }} Run */
/** @typedef {(method: string, url: string, body?: { title?: string, body: string }) => Promise<any>} Api */

const BOT = 'github-actions[bot]'; // who opens an issue with a workflow's own token
const PAGE = 100;
// GitHub takes 65,536 characters: 20 tests of at most 2,000 characters each stay well below it
const MOST_TESTS = 20;
const MOST_CHARACTERS = 2_000;

/**
 * The expected files that did not run and pass.
 * @param {string[]} expected
 * @param {string} dir
 * @returns {Failure[]}
 */
export function failuresOf(expected, dir) {
  const jobs = new Map();
  for (const f of existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : []) {
    if (path.basename(f) !== 'job.json') continue;
    const { file, outcome } = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    if (!expected.includes(file)) throw new Error(`a job tested ${file}, which FILES doesn't name`);
    const at = path.join(dir, path.dirname(f), 'vitest.json');
    jobs.set(file, { outcome, vitest: existsSync(at) ? JSON.parse(readFileSync(at, 'utf8')) : undefined });
  }
  return expected.flatMap((file) => {
    const why = (/** @type {string} */ text, /** @type {Failure['tests']} */ tests = []) => [{ file, why: text, tests }];
    const job = jobs.get(file);
    if (job === undefined) return why('Its job handed on no result: it was stopped, or its machine was lost.');
    const { outcome, vitest } = job;
    if (outcome === 'success') return vitest?.numPassedTests > 0 ? [] : why('Its job is green, but ran no test.');
    if (outcome === 'skipped') return why('Its tests never started: a step before them failed.');
    if (vitest === undefined) return why('Its tests ended without a report: they ran out of time, or vitest itself stopped.');
    const tests = vitest.testResults.flatMap((/** @type {any} */ r) => [
      ...(r.message ? [{ name: file, message: clean(r.message) }] : []),
      ...r.assertionResults.filter((/** @type {any} */ a) => a.status === 'failed')
        .map((/** @type {any} */ a) => ({ name: a.fullName, message: clean(a.failureMessages.join('\n')) })),
    ]);
    return tests.length > 0 ? why('Its tests failed.', tests) : why('Its job failed, and the report names no failed test.');
  });
}

const clean = (/** @type {string} */ text) => stripVTControlCharacters(text);

/** @param {string} file */
export const titleOf = (file) => `Nightly: ${file} fails`;

/**
 * What an issue or a comment says of one failure.
 * @param {Failure} failure
 * @param {Run} run
 */
export function textOf({ file, why, tests }, run) {
  const blocks = tests.slice(0, MOST_TESTS).map(({ name, message }) => {
    const text = `${name}\n${message}`;
    const shown = text.length > MOST_CHARACTERS ? `${text.slice(0, MOST_CHARACTERS)}\n[cut: the run's log has the rest]` : text;
    // a fence longer than any in the text, so nothing a test printed is read as Markdown or notifies anybody
    const fence = '`'.repeat(Math.max(3, ...[...shown.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return `${fence}\n${shown}\n${fence}`;
  });
  if (tests.length > MOST_TESTS) blocks.push(`and ${tests.length - MOST_TESTS} more`);
  return [
    `\`${file}\` did not pass in the nightly run. ${why}`,
    `Run: ${run.url} (attempt ${run.attempt}), commit ${run.commit} on \`${run.branch}\``,
    ...blocks,
  ].join('\n\n');
}

/**
 * Opens or continues the issue of each failure; gives a line about each.
 * @param {Failure[]} failures
 * @param {Run} run
 * @param {Api} api
 */
export async function report(failures, run, api) {
  if (failures.length === 0) return [];
  const issues = `/repos/${run.repository}/issues`;
  /** @type {{ number: number, title: string, state: string }[]} */
  const ours = []; // the newest first
  for (let page = 1; ; page++) {
    const found = await api('GET', `${issues}?state=all&creator=${encodeURIComponent(BOT)}&sort=created&direction=desc&per_page=${PAGE}&page=${page}`);
    ours.push(...found.filter((/** @type {any} */ i) => i.pull_request === undefined));
    if (found.length < PAGE) break;
  }
  const lines = [];
  for (const failure of failures) {
    const same = ours.filter((i) => i.title === titleOf(failure.file));
    const open = same.find((i) => i.state === 'open');
    const text = textOf(failure, run);
    if (open !== undefined) {
      await api('POST', `${issues}/${open.number}/comments`, { body: text });
      lines.push(`${failure.file}: a comment on #${open.number}`);
      continue;
    }
    const before = same[0] === undefined ? '' : `\n\nIt failed before: #${same[0].number}, closed since.`;
    const { number } = await api('POST', issues, { title: titleOf(failure.file), body: `${text}${before}` });
    lines.push(`${failure.file}: opened #${number}`);
  }
  return lines;
}

/** @type {Api} */
async function github(method, url, body) {
  const r = await fetch(`${process.env.GITHUB_API_URL}${url}`, {
    method,
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${process.env.GH_TOKEN}`, 'x-github-api-version': '2022-11-28' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new Error(`${method} ${url}: GitHub answered ${r.status}: ${await r.text()}`);
  return r.json();
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { FILES = '', GITHUB_REPOSITORY = '', GITHUB_SERVER_URL, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT = '', GITHUB_SHA = '', GITHUB_REF_NAME = '' } = process.env;
  const expected = FILES.split(/\s+/).filter((f) => f !== '');
  if (expected.length === 0) throw new Error('FILES names no test file');
  const run = {
    repository: GITHUB_REPOSITORY, url: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
    attempt: GITHUB_RUN_ATTEMPT, commit: GITHUB_SHA, branch: GITHUB_REF_NAME,
  };
  const lines = await report(failuresOf(expected, process.argv[2] ?? ''), run, github);
  process.stdout.write(`${lines.length === 0 ? `every file passed: ${expected.join(', ')}` : lines.join('\n')}\n`);
}
