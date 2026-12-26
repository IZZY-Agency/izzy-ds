// Plan 4 Task 21 (W1, then W2): the `web` job runs the web adapter's tests (the slow ones included) in the pinned
// Playwright image, and every job builds before it tests (the stylelint tests load dist/web/stylelint-plugin.js).
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

interface Step { uses?: string; run?: string; with?: Record<string, unknown> }
interface Gated { run?: string; if?: unknown; 'continue-on-error'?: unknown; shell?: string; 'working-directory'?: string }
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
      // the node job's test step is its matrix leg's (Plan 3: ubuntu runs npm test, windows a part of the suite)
      const tests = steps.findIndex((s) => s === 'npm test' || s === '${{ matrix.test }}');
      expect(tests, name).toBeGreaterThan(-1);
      expect(steps, name).toContain('npm run build');
      expect(steps.indexOf('npm run build'), name).toBeLessThan(tests);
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

    it('installs, builds, installs the ESLint fixtures and the example, then runs the web and example tests with the slow ones', () => {
      expect(runs(web)).toEqual([
        'git config --global --add safe.directory "$GITHUB_WORKSPACE"',
        'npm ci',
        'npm run build',
        'npm ci --prefix test/fixtures/web-react',
        'npm ci --prefix test/fixtures/web-react-eslint10',
        'npm ci --prefix test/fixtures/web-react-eslint8',
        // eslint-editor.slow.test.ts (W1 Next.js run, M2); --omit=optional drops next's SWC binaries, which ESLint never loads
        'npm ci --omit=optional --prefix test/fixtures/web-next-eslint',
        'npm ci --prefix test/fixtures/web-tailwind-plugin',
        // test/examples/izzy-app.slow.test.ts loads the example app, whose tsconfig extends astro's from its node_modules
        'npm ci --prefix examples/izzy/web',
        'IZZY_DS_SLOW_TESTS=1 npx vitest run test/adapters/web test/examples test/core/process-guard.test.ts test/check/rendered-exceptions.slow.test.ts',
        'IZZY_DS_SLOW_TESTS=1 IZZY_DS_REQUIRE_CHROMIUM=1 npx vitest run test/lifecycle/init-web.e2e.slow.test.ts',
        'IZZY_DS_SLOW_TESTS=1 npx vitest run test/lifecycle/pr29-install-rollback.slow.test.ts test/lifecycle/doctor-rendered.slow.test.ts', // issue #135
      ]);
    });
  });

  // Plan 4 Task 22 ruling: the kit tests tailwindcss's lower bound everywhere else (its pinned devDependency); this job
  // tests the newest 4.x npm's minimum release age allows.
  describe('the web-tailwind-latest job', () => {
    const job = ci.jobs['web-tailwind-latest']!;
    it('checks out and sets up Node as the node job does', () => {
      const node = ci.jobs.node!;
      expect(job['runs-on']).toBe('ubuntu-24.04');
      expect(job['timeout-minutes']).toBe(15);
      expect(usesOf(job, 'actions/checkout')).toEqual(usesOf(node, 'actions/checkout'));
      expect(usesOf(job, 'actions/setup-node')?.uses).toBe(usesOf(node, 'actions/setup-node')?.uses);
      expect(usesOf(job, 'actions/setup-node')?.with).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
    });

    it('installs the newest tailwindcss 4.x at least three days old, then runs the Tailwind tests', () => {
      const steps = runs(job);
      expect(steps.slice(0, 2)).toEqual(['npm ci', 'npm run build']);
      expect(steps[2]).toBe(`npm install --no-save "tailwindcss@>=4.3.3 <5.0.0" --before="$(date -u -d '3 days ago' +%Y-%m-%dT%H:%M:%SZ)"`);
      expect(steps[3]).toBe('node -p "require(\'tailwindcss/package.json\').version"');
      expect(steps[4]).toBe('npx vitest run test/adapters/web/tailwind-compile.test.ts test/adapters/web/class-sites.test.ts');
      expect(steps).toHaveLength(5);
    });

    it("uses the range compat.json gives tailwindcss", () => {
      expect(runs(job)[2]).toContain(`"tailwindcss@${compat.tools.tailwindcss}"`);
    });
  });

  // Plan 4 Task 21, its W2 part: the Astro example passes the strict check in the same image; pull requests run the PR
  // tier, pushes to main and the schedule the nightly tier (spec §7.1).
  describe('the example-web job', () => {
    const job = ci.jobs['example-web']!;
    const TIER = "--tier ${{ github.event_name == 'pull_request' && 'pr' || 'nightly' }}";

    it('exists, after the web job, in the pinned Playwright image, with a limit from the measured nightly run', () => {
      expect(job).toBeDefined();
      expect((job as Job & { needs?: unknown }).needs).toBe('web');
      expect(job['runs-on']).toBe('ubuntu-24.04');
      const image = typeof job.container === 'string' ? job.container : job.container?.image;
      expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
      expect(image).toBe(compat.tools['playwright-image']);
      expect(typeof job['timeout-minutes']).toBe('number');
      expect(job['timeout-minutes']).toBeGreaterThanOrEqual(20);
    });

    it('checks out and sets up Node as the node job does, and marks the workspace safe right after checkout', () => {
      const node = ci.jobs.node!;
      expect(usesOf(job, 'actions/checkout')).toEqual(usesOf(node, 'actions/checkout'));
      expect(usesOf(job, 'actions/checkout')?.with?.['persist-credentials']).toBe(false);
      expect(usesOf(job, 'actions/setup-node')?.uses).toBe(usesOf(node, 'actions/setup-node')?.uses);
      expect(usesOf(job, 'actions/setup-node')?.with).toEqual({ 'node-version-file': '.nvmrc', cache: 'npm' });
      const steps = job.steps ?? [];
      const at = steps.findIndex((s) => s.uses?.startsWith('actions/checkout@'));
      expect(steps[at + 1]?.run?.trim()).toBe('git config --global --add safe.directory "$GITHUB_WORKSPACE"');
    });

    it('installs, builds, installs the example, then checks it at the event tier, on the web platform only', () => {
      const steps = runs(job);
      expect(steps.slice(0, 4)).toEqual(['git config --global --add safe.directory "$GITHUB_WORKSPACE"', 'npm ci', 'npm run build', 'npm ci --prefix examples/izzy/web']);
      expect(steps.slice(4)).toEqual([`npx --prefix web izzy-ds check --platform web ${TIER}`]);
    });

    // review E04: the check runs exactly once, nothing skips it, and its failure fails the job
    it('has exactly one check step, in the example folder, that nothing skips and whose failure fails the job', () => {
      const all = Object.values(ci.jobs).flatMap((j) => (j.steps ?? []) as Gated[]);
      expect(all.filter((s) => s.run?.includes('izzy-ds check'))).toHaveLength(1);
      const check = (job.steps as Gated[]).find((s) => s.run?.includes('izzy-ds check'))!;
      expect(check['working-directory']).toBe('examples/izzy');
      const gated = job as Job & Gated;
      for (const unit of [gated, check]) {
        expect(unit.if, 'an if: on the job or the step').toBeUndefined();
        expect(unit['continue-on-error'], 'continue-on-error').toBeUndefined();
      }
      expect(check.shell, 'the default shell, which stops on the first failure').toBeUndefined();
      // one command: no second command and no fallback that would swallow the check's exit code
      expect(check.run!.replace(TIER, '')).not.toMatch(/\|\||&&|;|\||&|\n/);
    });

    it('checks pull requests at the PR tier, and pushes to main, the schedule and a manual start at the nightly tier', () => {
      // the tier expression, evaluated for each event the workflow starts on (Plan 4 Task 21: "Pull requests get the PR
      // tier; pushes to main and the schedule get the full matrix"; so does a run started by hand); the job itself runs on every event
      const m = /\$\{\{ github\.event_name == '([a-z_]+)' && '([a-z]+)' \|\| '([a-z]+)' \}\}/.exec(TIER)!;
      const tierFor = (event: string) => (event === m[1] ? m[2] : m[3]);
      const on = ci.on as Record<string, { branches?: string[] } | null>;
      expect(Object.keys(on).sort()).toEqual(['pull_request', 'push', 'schedule', 'workflow_dispatch']);
      expect(on.push?.branches).toEqual(['main']);
      expect(Object.fromEntries(Object.keys(on).sort().map((e) => [e, tierFor(e)]))).toEqual({ pull_request: 'pr', push: 'nightly', schedule: 'nightly', workflow_dispatch: 'nightly' });
    });
  });

  it('runs the nightly tier on a schedule, and never on pull_request_target', () => {
    expect([...triggers(ci.on)].sort()).toEqual(['pull_request', 'push', 'schedule', 'workflow_dispatch']);
    expect((ci.on as { schedule: unknown }).schedule).toEqual([{ cron: '17 3 * * *' }]);
    expect(triggers(ci.on)).not.toContain('pull_request_target');
  });
});
