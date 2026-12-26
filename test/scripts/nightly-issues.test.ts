// scripts/nightly-issues.mjs, the last job of nightly.yml (issue #135): a red night opens an issue for each test file that
// failed, or adds a comment to the open one of that file. Every result, issue and run here is a test input, and `api` a
// stand-in for GitHub that holds the issues it is given.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';

interface Failure { file: string; why: string; tests: { name: string; message: string }[] }
interface Issue { number: number; title: string; state: string; user: { login: string }; pull_request?: object }
type Api = (method: string, url: string, body?: { title?: string; body: string }) => Promise<unknown>;
const { failuresOf, report, titleOf, textOf } = await import(pathToFileURL(path.resolve('scripts/nightly-issues.mjs')).href) as {
  failuresOf: (expected: string[], dir: string) => Failure[];
  report: (failures: Failure[], run: typeof RUN, api: Api) => Promise<string[]>;
  titleOf: (file: string) => string;
  textOf: (failure: Failure, run: typeof RUN) => string;
};

const A = 'test/lifecycle/a.test.ts';
const B = 'test/lifecycle/b.test.ts';
const RUN = { repository: 'octo-org/kit', url: 'https://github.com/octo-org/kit/actions/runs/7', attempt: '1', commit: 'abc123', branch: 'main' };
const BOT = 'github-actions[bot]';

/** What the jobs handed on, as download-artifact lays it out: a folder for each. */
function results(...legs: { file: string; outcome: string; vitest?: unknown }[]): string {
  const dir = tempDir('izzy-ds-nightly-');
  legs.forEach((leg, n) => {
    const at = path.join(dir, `nightly-${n}`);
    mkdirSync(at);
    writeFileSync(path.join(at, 'job.json'), JSON.stringify({ file: leg.file, outcome: leg.outcome }));
    if (leg.vitest !== undefined) writeFileSync(path.join(at, 'vitest.json'), JSON.stringify(leg.vitest));
  });
  return dir;
}
const passed = { numPassedTests: 2, testResults: [{ message: '', assertionResults: [{ fullName: 'a passes', status: 'passed', failureMessages: [] }] }] };
const failed = (...names: string[]) => ({
  numPassedTests: 1,
  testResults: [{ message: '', assertionResults: [{ fullName: 'a passes', status: 'passed', failureMessages: [] }, ...names.map((fullName) => ({ fullName, status: 'failed', failureMessages: [`\u001b[31m${fullName} broke\u001b[39m\n    at x`] }))] }],
});

/** GitHub's issues, with the calls that change them. */
function github(issues: Issue[], pageSize = 100) {
  const changes: { method: string; url: string; title?: string; body: string }[] = [];
  const api: Api = async (method, url, body) => {
    if (method !== 'GET') {
      changes.push({ method, url, ...body! });
      return { number: 900 + changes.length };
    }
    const q = new URL(`https://api.github.com${url}`).searchParams;
    expect(q.get('state')).toBe('all');
    const page = Number(q.get('page') ?? '1');
    return issues.filter((i) => i.user.login === q.get('creator')).slice((page - 1) * pageSize, page * pageSize);
  };
  return { api, changes };
}
const issue = (number: number, state: string, file = A, login = BOT): Issue => ({ number, state, title: titleOf(file), user: { login } });
const failure = (file = A): Failure => ({ file, why: 'its tests failed', tests: [{ name: 'a sweep', message: 'broke' }] });

describe('what failed in a night', () => {
  it('nothing, when every expected file ran and passed', () => {
    expect(failuresOf([A, B], results({ file: A, outcome: 'success', vitest: passed }, { file: B, outcome: 'success', vitest: passed }))).toEqual([]);
  });

  it('the failed tests of a file, with their messages and without their colours', () => {
    const got = failuresOf([A, B], results({ file: A, outcome: 'success', vitest: passed }, { file: B, outcome: 'failure', vitest: failed('one', 'two') }));
    expect(got).toEqual([{ file: B, why: expect.any(String), tests: [{ name: 'one', message: 'one broke\n    at x' }, { name: 'two', message: 'two broke\n    at x' }] }]);
  });

  it('a file that could not be loaded, by its own message', () => {
    const got = failuresOf([A], results({ file: A, outcome: 'failure', vitest: { numPassedTests: 0, testResults: [{ status: 'failed', message: 'Cannot find module', assertionResults: [] }] } }));
    expect(got).toEqual([{ file: A, why: expect.any(String), tests: [{ name: A, message: 'Cannot find module' }] }]);
  });

  it.each([
    ['a job that handed nothing on', results(), /handed on no result/],
    ['a step before the tests that failed', results({ file: A, outcome: 'skipped' }), /never started/],
    ['tests stopped before their report', results({ file: A, outcome: 'failure' }), /without a report/],
    ['a failure that no test names', results({ file: A, outcome: 'failure', vitest: passed }), /names no failed test/],
    ['a green run that ran no test', results({ file: A, outcome: 'success', vitest: { numPassedTests: 0, testResults: [] } }), /ran no test/],
    ['a green run without a report', results({ file: A, outcome: 'success' }), /ran no test/],
  ])('%s', (_, dir, why) => {
    expect(failuresOf([A], dir)).toEqual([{ file: A, why: expect.stringMatching(why), tests: [] }]);
  });

  it('a job of a file that is not expected is an error: the two lists of the workflow differ', () => {
    expect(() => failuresOf([A], results({ file: A, outcome: 'success', vitest: passed }, { file: B, outcome: 'success', vitest: passed }))).toThrow(B);
  });
});

describe('the issue of a red night', () => {
  it('is opened when there is none, with the file, the test and the run', async () => {
    const { api, changes } = github([]);
    await report([failure()], RUN, api);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ method: 'POST', url: '/repos/octo-org/kit/issues', title: titleOf(A) });
    for (const part of [A, 'a sweep', 'broke', RUN.url, RUN.commit, RUN.branch]) expect(changes[0]!.body).toContain(part);
  });

  it('is the open one of the same file, by a comment, never a second one', async () => {
    const { api, changes } = github([issue(9, 'closed'), issue(5, 'open'), issue(4, 'open', B)]);
    await report([failure()], RUN, api);
    expect(changes.map((c) => [c.method, c.url])).toEqual([['POST', '/repos/octo-org/kit/issues/5/comments']]);
    expect(changes[0]!.body).toContain(RUN.url);
  });

  it('is a new one that names the closed one, which stays closed', async () => {
    const { api, changes } = github([issue(9, 'closed'), issue(5, 'closed')]);
    await report([failure()], RUN, api);
    expect(changes.map((c) => [c.method, c.url])).toEqual([['POST', '/repos/octo-org/kit/issues']]);
    expect(changes[0]!.body).toContain('#9');
  });

  it("is never somebody else's issue or a pull request of the same title", async () => {
    const { api, changes } = github([issue(5, 'open', A, 'octocat'), { ...issue(6, 'open'), pull_request: {} }]);
    await report([failure()], RUN, api);
    expect(changes.map((c) => c.url)).toEqual(['/repos/octo-org/kit/issues']);
    expect(changes[0]!.body).not.toMatch(/#[56]\b/);
  });

  it('is found behind the first page of issues', async () => {
    const { api, changes } = github([...Array.from({ length: 100 }, (_, n) => issue(500 - n, 'closed', B)), issue(5, 'open')]);
    await report([failure()], RUN, api);
    expect(changes.map((c) => c.url)).toEqual(['/repos/octo-org/kit/issues/5/comments']);
  });

  it('is one for each file that failed', async () => {
    const { api, changes } = github([issue(5, 'open', B)]);
    await report([failure(A), failure(B)], RUN, api);
    expect(changes.map((c) => c.url)).toEqual(['/repos/octo-org/kit/issues', '/repos/octo-org/kit/issues/5/comments']);
  });

  it('keeps what a test printed inside its block, and within what GitHub takes', () => {
    const text = textOf({ file: A, why: 'x', tests: [{ name: 'n', message: '```\n@octocat' }] }, RUN);
    expect(text).toContain('````\nn\n```\n@octocat\n````');
    const long = textOf({ file: A, why: 'x', tests: Array.from({ length: 400 }, (_, n) => ({ name: `test ${n}`, message: 'y'.repeat(5_000) })) }, RUN);
    expect(long.length).toBeLessThan(65_536);
    expect(long).toContain('and 380 more');
  });
});
