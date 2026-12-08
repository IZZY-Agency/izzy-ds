// The `core/ignored-output` finding (freshness stage): a file the kit expects to be committed that git ignores. CI checks
// out only what is committed, so such a file never reaches the freshness check there. Asked by the freshness check (the
// local generators' outputs) and the home-artifact check (the mounted home and the copies sync places outside it).
import type { IgnoreRule } from '../check/git.js';
import type { CheckUnitResult } from '../core/types.js';

export const IGNORED_OUTPUT_RULE = 'core/ignored-output';

export const ignoredOutput = (file: string, r: IgnoreRule): CheckUnitResult['findings'][number] => ({
  rule: IGNORED_OUTPUT_RULE,
  scope: 'core',
  stage: 'freshness',
  file,
  message: `${file} is ignored by git (${r.source}:${r.line}: ${r.pattern}), so it can't be committed and CI's freshness check never sees it; change that rule so git no longer ignores ${file}, then commit it`,
});
