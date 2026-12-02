import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../helpers/temp.js';
import { packageRoot } from '../../src/core/package-root.js';
import { readTextSafe } from '../../src/core/safe-fs.js';
import { AGENTS_MARKER, CLAUDE_IMPORT_MARKER, agentsBlock, agentsSteps } from '../../src/lifecycle/wire/agents.js';
import { SKILL_DIRS, skillSteps } from '../../src/lifecycle/wire/skill.js';
import { PROTECTED_KIT_BLOCKS } from '../../src/lifecycle/plan/ownership.js';
import { KIT_SKILL_DIRS } from '../../src/lifecycle/plan/paths.js';

// The temp package roots and their files below are test inputs.
async function fakePackage(files: Record<string, string>): Promise<string> {
  const dir = tempDir('izzy-wire-');
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(join(dir, rel, '..'), { recursive: true });
    await writeFile(join(dir, rel), text);
  }
  return dir;
}

describe('agentsSteps', () => {
  it('plans the AGENTS.md block for codex, equal to the template without its trailing newline', async () => {
    const template = await readTextSafe(packageRoot(), 'templates/agents/agents-block.md');
    expect(template.endsWith('\n')).toBe(true);
    const steps = await agentsSteps(['codex']);
    expect(steps).toEqual([{ kind: 'managed-block', path: 'AGENTS.md', marker: AGENTS_MARKER, block: template.replace(/\n$/, '') }]);
    expect(await agentsBlock()).toBe(template.replace(/\n$/, ''));
  });
  it('adds the CLAUDE.md import for claude-code only', async () => {
    const steps = await agentsSteps(['claude-code', 'cursor']);
    expect(steps.map((s) => (s.kind === 'managed-block' ? [s.path, s.marker, s.block.slice(0, 20)] : null))).toEqual([
      ['AGENTS.md', 'izzy-ds', '## Design system: iz'],
      ['CLAUDE.md', 'izzy-ds-agents', '@AGENTS.md'],
    ]);
    expect((await agentsSteps(['cursor'])).map((s) => s.kind === 'managed-block' && s.path)).toEqual(['AGENTS.md']);
  });
  it('reads the template under the given package root', async () => {
    const root = await fakePackage({ 'templates/agents/agents-block.md': 'test block\n' });
    expect(await agentsBlock(root)).toBe('test block');
  });
  it('plans only blocks that Task 2 protects, so remove and update can regenerate them', async () => {
    expect(PROTECTED_KIT_BLOCKS).toContainEqual({ path: 'AGENTS.md', marker: AGENTS_MARKER });
    expect(PROTECTED_KIT_BLOCKS).toContainEqual({ path: 'CLAUDE.md', marker: CLAUDE_IMPORT_MARKER });
    for (const s of await agentsSteps(['claude-code', 'codex', 'cursor'])) {
      expect(s.kind).toBe('managed-block');
      if (s.kind === 'managed-block') expect(PROTECTED_KIT_BLOCKS).toContainEqual({ path: s.path, marker: s.marker });
    }
  });
});

describe('skillSteps', () => {
  it('creates every skill file once per agent folder, with identical contents and a package source', async () => {
    const root = await fakePackage({
      'skills/izzy-ds/SKILL.md': '---\nname: izzy-ds\n---\n',
      'skills/izzy-ds/playbooks/init.md': 'init playbook\n',
    });
    const steps = await skillSteps(['claude-code', 'codex'], root);
    expect(SKILL_DIRS).toEqual({ 'claude-code': '.claude/skills/izzy-ds', codex: '.agents/skills/izzy-ds', cursor: '.cursor/skills/izzy-ds' });
    expect(steps).toHaveLength(4);
    for (const dir of ['.claude/skills/izzy-ds', '.agents/skills/izzy-ds']) {
      expect(steps).toContainEqual({ kind: 'create', path: `${dir}/SKILL.md`, contents: '---\nname: izzy-ds\n---\n', owner: 'kit', source: 'skills/izzy-ds/SKILL.md' });
      expect(steps).toContainEqual({ kind: 'create', path: `${dir}/playbooks/init.md`, contents: 'init playbook\n', owner: 'kit', source: 'skills/izzy-ds/playbooks/init.md' });
    }
  });
  it('plans into exactly the folders the ownership checks protect as the kit skill folders', () => {
    expect([...Object.values(SKILL_DIRS)].sort()).toEqual([...KIT_SKILL_DIRS].sort());
  });
  it('copies the real skill folder, SKILL.md and unslop.md', async () => {
    const steps = await skillSteps(['cursor']);
    const paths = steps.map((s) => (s.kind === 'create' ? s.path : ''));
    expect(paths).toContain('.cursor/skills/izzy-ds/SKILL.md');
    expect(paths).toContain('.cursor/skills/izzy-ds/unslop.md');
  });
});
