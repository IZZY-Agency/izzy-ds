// izzy-ds's Playwright config for the web rendered stage (kit file; izzy-ds check runs it with cwd = the package
// directory). A plain object, not defineConfig: @playwright/test isn't resolvable from the repo root when the package
// directory is elsewhere. Every relative path here resolves against this file's directory.
export default {
  testDir: '.',
  testMatch: 'rendered.spec.mjs',
  fullyParallel: true,
  retries: 0,
  // Playwright's own default per-test timeout (30 s), written out: each unit is one test, so a page that never finishes
  // loading ends as that unit's error ("Test timeout of 30000ms exceeded.") and the run goes on. A unit that runs the
  // motion pass calls test.slow(), which triples it.
  timeout: 30_000,
  snapshotPathTemplate: '{testDir}/screenshots/{arg}{ext}',
  // No outputDir and no reporter: izzy-ds runs this config only through a per-run config that gives both, absolute, in
  // the run's own folder under .izzy-ds/cache/web/runs/ (runConfig in src/adapters/web/rendered/run-rendered.ts).
  updateSnapshots: process.env.IZZY_DS_UPDATE === 'all' ? 'all' : 'none',
  use: { browserName: 'chromium' },
  // Playwright captures git commit info and the repo's diff into its report metadata when it runs in CI (its default
  // there, through a `git` child of the runner). izzy-ds reads none of it, and that child is one more process a stop
  // signal must end: off.
  captureGitInfo: { commit: false, diff: false },
};
