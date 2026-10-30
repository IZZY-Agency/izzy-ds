// Plan 4 Task 21, its W1 part: the `web` job runs the web adapter's tests (the slow ones included) in the pinned
// Playwright image, and every job builds before it tests (the stylelint tests load dist/web/stylelint-plugin.js).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

interface Step { uses?: string; run?: string; with?: Record<string, unknown> }
interface Job { 'runs-on'?: string; container?: string | { image: string }; 'timeout-minutes'?: number; steps?: Step[] }
const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as { on: unknown; jobs: Record<string, Job> };
const compat = JSON.parse(readFileSync('compat.json', 'utf8')) as { tools: Record<string, string> };
const runs = (job: Job) => (job.steps ?? []).flatMap((s) => (s.run === undefined ? [] : [s.run.trim()]));
const usesOf = (job: Job, action: string) => (job.steps ?? []).find((s) => s.uses?.startsWith(`${action}@`));
const triggers = (on: unknown) => (typeof on === 'string' ? [on] : Array.isArray(on) ? on : Object.keys(on as object));

describe('ci.yml', () => {
  it('builds before it tests, in every job that tests', () => {
    for (const name of ['node', 'node-min']) {
      const steps = runs(ci.jobs[name]!);
      expect(steps, name).toContain('npm run build');
      expect(steps.indexOf('npm run build'), name).toBeLessThan(steps.indexOf('npm test'));
    }
  });

  describe('the web job', () => {
    const web = ci.jobs.web!;
    it('runs in the pinned Playwright image, with a 30-minute limit', () => {
      expect(web['runs-on']).toBe('ubuntu-24.04');
      const image = typeof web.container === 'string' ? web.container : web.container?.image;
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
      expect(image).toBe(compat.tools['playwright-image']);
      expect(web['timeout-minutes']).toBe(30);
    });

    it('checks out and sets up Node as the node job does', () => {
      const node = ci.jobs.node!;
      expect(usesOf(web, 'actions/checkout')).toEqual(usesOf(node, 'actions/checkout'));
      expect(usesOf(web, 'actions/checkout')?.with?.['persist-credentials']).toBe(false);
      expect(usesOf(web, 'actions/setup-node')?.uses).toBe(usesOf(node, 'actions/setup-node')?.uses);
      expect(usesOf(web, 'actions/setup-node')?.with).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
    });

    // In a container the checkout's owner isn't the job's user, so git refuses the repo as of dubious ownership, and
    // izzy-ds's tool check (which needs git) refuses every tool: GitHub's standard step for container jobs marks it safe.
    it('marks the workspace a safe git directory right after checkout', () => {
      const steps = web.steps ?? [];
      const at = steps.findIndex((s) => s.uses?.startsWith('actions/checkout@'));
      expect(steps[at + 1]?.run?.trim()).toBe('git config --global --add safe.directory "$GITHUB_WORKSPACE"');
    });

    it('installs, builds, installs the ESLint fixtures, then runs the web tests with the slow ones', () => {
      expect(runs(web)).toEqual([
        'git config --global --add safe.directory "$GITHUB_WORKSPACE"',
        'npm ci',
        'npm run build',
        'npm ci --prefix test/fixtures/web-react',
        'npm ci --prefix test/fixtures/web-react-eslint10',
        'npm ci --prefix test/fixtures/web-react-eslint8',
        // eslint-editor.slow.test.ts (W1 Next.js run, M2); --omit=optional drops next's SWC binaries, which ESLint never loads
        'npm ci --omit=optional --prefix test/fixtures/web-next-eslint',
        'IZZY_DS_SLOW_TESTS=1 npx vitest run test/adapters/web',
      ]);
    });
  });

  it('holds no W2 job or trigger yet, and never pull_request_target', () => {
    expect(ci.jobs['example-web']).toBeUndefined();
    expect(triggers(ci.on)).not.toContain('schedule');
    expect(triggers(ci.on)).not.toContain('pull_request_target');
  });
});
