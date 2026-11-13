// izzy-ds's Playwright config for the web rendered stage (kit file; izzy-ds check runs it with cwd = the package
// directory). A plain object, not defineConfig: @playwright/test isn't resolvable from the repo root when the package
// directory is elsewhere. Every relative path here resolves against this file's directory.
export default {
  testDir: '.',
  testMatch: 'rendered.spec.mjs',
  fullyParallel: true,
  retries: 0,
  snapshotPathTemplate: '{testDir}/screenshots/{arg}{ext}',
  outputDir: '../cache/web/test-results',
  reporter: [['json', { outputFile: '../cache/web/report.json' }]],
  updateSnapshots: process.env.IZZY_DS_UPDATE === 'all' ? 'all' : 'none',
  use: { browserName: 'chromium' },
};
