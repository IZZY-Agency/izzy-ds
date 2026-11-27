// Codex review of PR #21, finding A1-10: the home's artifact rule and the consumer's plan rule disagreed, so a home could
// publish a file (specs/Straße/button.md) whose mirror step every consumer refuses. paths.ts gives the one rule for a
// home file a consumer mirrors (mirrorPathProblem); the artifact's producer and parser must ask it (cross change in
// home/artifact.ts). The paths here are test inputs.
import { describe, expect, it } from 'vitest';
import { HOME_DIR } from '../../src/core/layout.js';
import { isAllowedArtifactPath } from '../../src/lifecycle/home/artifact.js';
import { isProjectEditPath, mirrorPathProblem } from '../../src/lifecycle/plan/paths.js';

describe('a home file a consumer mirrors (A1-10)', () => {
  it('is refused by the mirror rule exactly where the plan would refuse its mirror step', () => {
    for (const p of ['specs/Straße/button.md', 'specs/ﬁle.md', 'specs/a‌b.md', 'specs/CON.md', 'specs/a./b.md']) {
      expect(isProjectEditPath(`${HOME_DIR}/${p}`)).toBe(false);
      expect(mirrorPathProblem(p)).toMatch(/can't be mirrored/);
    }
    for (const p of ['specs/components/button.md', 'tokens/foundation/color.json', 'PRODUCT.md']) expect(mirrorPathProblem(p)).toBeNull();
  });
  // the home side: `it.fails` until home/artifact.ts's isAllowedArtifactPath asks mirrorPathProblem (pr-review/codex/a/
  // cross.md, A1-10); the cross change makes it `it`
  it.fails('is refused by the artifact rule too', () => {
    expect(isAllowedArtifactPath('specs/Straße/button.md')).toBe(false);
  });
});
