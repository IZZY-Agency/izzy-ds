// The izzy-ds skill folder (Plan 3 Task 18, the cut A slice): its front matter, its credits line, the commands it
// tells an agent to run, and the proposal reference. test/repo/plugin.test.ts checks that the plugin's copy equals it.
// The slice has one playbook (init.md); the test fails if SKILL.md links a file that doesn't exist.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { CLUSTER_KEYS, MEMBER_KEYS, PROPOSAL_KEYS } from '../../src/lifecycle/adopt/proposal.js';

const SKILL = path.resolve(import.meta.dirname, '../../skills/izzy-ds');
const read = (rel: string) => readFileSync(path.join(SKILL, rel), 'utf8');

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? filesUnder(full) : [full];
  });
}
const files = filesUnder(SKILL);

const program = buildProgram();
const notBuilt = Object.keys(NOT_BUILT).sort();
// `hook` is registered outside NOT_BUILT: it exits 0 and prints nothing, so an agent never runs it as a step either.
const builtCommands = program.commands.map((c) => c.name()).filter((n) => !notBuilt.includes(n) && n !== 'hook').sort();

const body = read('SKILL.md');
const front = /^---\n([\s\S]*?)\n---\n/.exec(body);
const field = (name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(front?.[1] ?? '')?.[1];

describe('the skill folder', () => {
  it('has front matter that meets the agentskills.io limits', () => {
    expect(front).not.toBeNull();
    const name = field('name')!;
    expect(name).toBe('izzy-ds');
    expect(name).toBe(path.basename(SKILL));
    expect(name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(name.length).toBeLessThanOrEqual(64);
    const description = field('description')!;
    expect(description.length).toBeGreaterThan(0);
    expect(description.length).toBeLessThanOrEqual(1024);
    expect(field('license')).toBe('MIT AND CC-BY-4.0');
  });

  it('keeps SKILL.md under 500 lines and ends on the credits line', () => {
    expect(body.split('\n').length).toBeLessThan(500);
    const last = body.split('\n').filter((l) => l.trim() !== '').at(-1)!;
    expect(last).toContain('https://github.com/heydamir/unslop');
    expect(last).toContain('CC BY 4.0');
  });

  it('contains no @latest', () => {
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toContain('@latest');
  });

  it('links only files that exist, and the init playbook and the proposal reference are there', () => {
    expect(existsSync(path.join(SKILL, 'playbooks/init.md'))).toBe(true);
    expect(existsSync(path.join(SKILL, 'reference/proposal.md'))).toBe(true);
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      for (const [, target] of readFileSync(f, 'utf8').matchAll(/\]\(((?!https?:|#|mailto:)[^)\s]+)\)/g)) {
        expect(existsSync(path.resolve(path.dirname(f), target!.split('#')[0]!)), `${path.relative(SKILL, f)} links ${target}`).toBe(true);
      }
    }
  });

  it('names a built command, and only its options, in every `npx izzy-ds <cmd>` step', () => {
    const steps: string[] = [];
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      for (const [, rest] of readFileSync(f, 'utf8').matchAll(/npx izzy-ds ([a-z][^`\n]*)/g)) steps.push(rest!);
    }
    expect(steps.length).toBeGreaterThan(0);
    const longs = (c: Command) => [...c.options.map((o) => o.long!), '--help'];
    for (const step of steps) {
      const words = step.split(/\s+/);
      let command: Command | undefined = program.commands.find((c) => c.name() === words[0]);
      expect(command, `npx izzy-ds ${step}`).toBeDefined();
      expect(builtCommands, `npx izzy-ds ${step}: that command is not built`).toContain(words[0]);
      let used = 1;
      // a command with subcommands (`web update-screenshots`): the flags belong to the subcommand
      while (command!.commands.length > 0 && command!.commands.some((c) => c.name() === words[used])) {
        command = command!.commands.find((c) => c.name() === words[used]);
        used++;
      }
      const allowed = [...longs(command!), ...longs(program).filter((o) => o === '--root')];
      for (const flag of step.matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*)/g)) expect(allowed, `npx izzy-ds ${step}: ${flag[1]}`).toContain(flag[1]);
    }
  });

  it('lists every built command in the table, and the not-built line names exactly NOT_BUILT', () => {
    for (const name of builtCommands) expect(body, name).toMatch(new RegExp(`^\\| \`${name}[ \`]`, 'm'));
    const line = body.split('\n').find((l) => l.startsWith('Not built in this version:'));
    // with every command built there is no such line; with any left, it names exactly those
    if (notBuilt.length === 0) expect(line).toBeUndefined();
    else {
      expect(line).toBeDefined();
      const named = [...line!.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]!).sort();
      expect(named).toEqual(notBuilt);
    }
    // a not-built command never appears as a table row an agent would run
    for (const name of notBuilt) expect(body).not.toMatch(new RegExp(`^\\| \`${name}[ \`]`, 'm'));
  });

  it('documents every key of the proposal types in its section of reference/proposal.md', () => {
    const doc = read('reference/proposal.md');
    const sections = doc.split(/^## /m).slice(1);
    const sectionOf = (title: string) => sections.find((s) => s.startsWith(`${title}\n`) || s.startsWith(`${title} `));
    const expected: [string, readonly string[]][] = [
      ['Proposal', PROPOSAL_KEYS],
      ['ProposalCluster', CLUSTER_KEYS],
      ['ProposalMember', MEMBER_KEYS],
    ];
    for (const [title, keys] of expected) {
      const section = sectionOf(title);
      expect(section, `a "## ${title}" section`).toBeDefined();
      for (const key of keys) expect(section, `${title}.${key}`).toContain(`\`${key}\``);
    }
  });
});
