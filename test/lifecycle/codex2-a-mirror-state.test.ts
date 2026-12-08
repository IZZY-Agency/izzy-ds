// Codex re-check of PR #21, R1-8: the mirror rule (mirrorPathProblem) left out the plan's state-path rule, so a home could
// publish specs/node_modules/a.md, which every consumer's sync refuses as a `state` step. The paths are test inputs.
import { describe, expect, it } from 'vitest';
import { HOME_DIR } from '../../src/core/layout.js';
import { isAllowedArtifactPath } from '../../src/lifecycle/home/artifact.js';
import { isStatePath, mirrorPathProblem } from '../../src/lifecycle/plan/paths.js';

describe('a home file under a state segment (R1-8)', () => {
  const state = ['specs/node_modules/a.md', 'specs/Node_Modules/a.md', 'node_modules/x.json', 'tokens/NODE_MODULES/c.json'];
  it('is refused by the mirror rule, as ownership classifies its mirror as state', () => {
    for (const p of state) {
      expect(isStatePath(`${HOME_DIR}/${p}`)).toBe(true);
      expect(mirrorPathProblem(p)).toMatch(/can't be mirrored.*node_modules/);
    }
  });
  it('is refused by the artifact rule the producer and the parser ask', () => {
    for (const p of state) expect(isAllowedArtifactPath(p)).toBe(false);
    expect(isAllowedArtifactPath('specs/modules/a.md')).toBe(true);
  });
});
