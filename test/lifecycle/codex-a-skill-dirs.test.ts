// Codex review of PR #21, finding A1-15: the agent skill folders were defined three times (wire/skill.ts, paths.ts and
// ownership.ts), so moving one in the installer alone would make init create a kit file the ownership rules then took
// for a project file. One mapping (paths.ts SKILL_DIRS) now feeds the installer, the kit-skill-folder check and the kit
// create globs.
import { describe, expect, it } from 'vitest';
import { KIT_CREATE_GLOBS } from '../../src/lifecycle/plan/ownership.js';
import { KIT_SKILL_DIRS, SKILL_DIRS, inKitSkillDir } from '../../src/lifecycle/plan/paths.js';
import { SKILL_DIRS as INSTALLED } from '../../src/lifecycle/wire/skill.js';

describe('the agent skill folders (A1-15)', () => {
  it('are one mapping that every rule derives from', () => {
    expect(INSTALLED).toBe(SKILL_DIRS); // the very object paths.ts exports, not a copy that can drift
    expect([...KIT_SKILL_DIRS]).toEqual(Object.values(SKILL_DIRS));
    for (const dir of Object.values(SKILL_DIRS)) {
      expect(KIT_CREATE_GLOBS).toContain(`${dir}/**`);
      expect(inKitSkillDir(`${dir}/SKILL.md`)).toBe(true);
    }
    expect(KIT_CREATE_GLOBS.filter((g) => g.includes('/skills/izzy-ds/'))).toEqual(Object.values(SKILL_DIRS).map((d) => `${d}/**`));
  });
});
