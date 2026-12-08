// The izzy-ds skill folder (Plan 3 Task 18): its front matter, its credits line, its five playbooks, the commands it
// tells an agent to run, and the proposal reference. test/repo/plugin.test.ts checks that the plugin's copy equals it.
// The test fails if SKILL.md links a file that doesn't exist, or a playbook sends the reader to a command, a flag or a
// platform step this version doesn't have.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Command } from 'commander';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { NOT_BUILT } from '../../src/cli/commands/not-built.js';
import { CLUSTER_KEYS, MEMBER_KEYS, PROPOSAL_KEYS } from '../../src/lifecycle/adopt/proposal.js';

const SKILL = path.resolve(import.meta.dirname, '../../skills/izzy-ds');
const PLAYBOOKS = ['init', 'adopt', 'new-component', 'token-change', 'migration-wave'].map((n) => `playbooks/${n}.md`);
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
// a `## <title>` section of a Markdown text, up to the next `## `
const section = (text: string, title: string) => text.split(/^## /m).find((s) => s.startsWith(`${title}\n`));

// Every izzy-ds invocation a Markdown text writes, as the words after the izzy-ds prefix: in a fenced block (a line that
// ends in a backslash goes on in the next), in an inline code span (which may run over a line break), and in prose up to
// the end of its line. The prefix is any form the skill writes: `npx izzy-ds`, `npx --prefix=/ izzy-ds@<version>` with
// or without `--root <root>`, and `node_modules/.bin/izzy-ds`. A placeholder (`<command>`) is not a command.
const PREFIX = /(?:\bnpx (?:--prefix=\/ )?|node_modules\/\.bin\/)izzy-ds(?:@[^\s`]+)?(?: --root [^\s`]+)? (?=[a-z])/g;
function invocations(markdown: string): string[] {
  const pieces: string[] = [];
  const outsideFences = markdown.replace(/^(```|~~~)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm, (_m, _fence, block: string) => {
    pieces.push(...block.replace(/\\\n/g, ' ').split('\n'));
    return '';
  });
  const prose = outsideFences.replace(/`([^`]+)`/g, (_m, span: string) => {
    pieces.push(span.replace(/\n/g, ' '));
    return ' ';
  });
  pieces.push(...prose.split('\n'));
  return pieces.flatMap((piece) => piece.split(PREFIX).slice(1).map((rest) => rest.trim()));
}

// The command a step names and the flags it passes that the command doesn't have.
const longs = (c: Command) => [...c.options.map((o) => o.long!), '--help'];
function stepProblems(step: string): string[] {
  const words = step.split(/\s+/);
  let command: Command | undefined = program.commands.find((c) => c.name() === words[0]);
  if (command === undefined) return [`npx izzy-ds ${step}: no such command`];
  if (!builtCommands.includes(words[0]!)) return [`npx izzy-ds ${step}: that command is not built`];
  let used = 1;
  // a command with subcommands (`web update-screenshots`): the flags belong to the subcommand
  while (command!.commands.length > 0 && command!.commands.some((c) => c.name() === words[used])) {
    command = command!.commands.find((c) => c.name() === words[used]);
    used++;
  }
  const allowed = [...longs(command!), '--root'];
  return [...step.matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*)/g)].map((m) => m[1]!).filter((f) => !allowed.includes(f)).map((f) => `npx izzy-ds ${step}: ${f}`);
}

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

  it('has the five playbooks and the proposal reference, and the routing table links each of them', () => {
    const routing = section(body, 'Which playbook');
    expect(routing, 'a "## Which playbook" section').toBeDefined();
    for (const rel of [...PLAYBOOKS, 'reference/proposal.md', 'unslop.md']) {
      expect(existsSync(path.join(SKILL, rel)), rel).toBe(true);
      expect(routing, rel).toContain(`](${rel})`);
    }
    // the slice's interim lines are gone: every playbook is written
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/Not written in this version|There is no new-component playbook/);
  });

  it('links only files that exist', () => {
    for (const f of files.filter((x) => x.endsWith('.md'))) {
      for (const [, target] of readFileSync(f, 'utf8').matchAll(/\]\(((?!https?:|#|mailto:)[^)\s]+)\)/g)) {
        expect(existsSync(path.resolve(path.dirname(f), target!.split('#')[0]!)), `${path.relative(SKILL, f)} links ${target}`).toBe(true);
      }
    }
  });

  it('reads an invocation in a fenced block, over a line break, after a pinned prefix, and in prose', () => {
    // test inputs: each form a playbook may write, with a wrong flag where the parser must see it
    const text = [
      'Run `npx izzy-ds check',
      '--no-such-flag` over the whole repository.',
      '```sh',
      'npx izzy-ds attest Button --impeccable 4.7.0 \\',
      '  --wrong-after-break 1',
      '```',
      'Then `npx --prefix=/ izzy-ds@0.1.0 --root /work/app adopt --wrong-pinned`.',
      'In prose: npx izzy-ds sync --wrong-prose, and ./node_modules/.bin/izzy-ds apply --plan <digest>.',
      'A placeholder is no command: `npx izzy-ds <command>`.',
    ].join('\n');
    const steps = invocations(text);
    expect(steps.map((s) => s.split(/\s+/)[0]).sort()).toEqual(['adopt', 'apply', 'attest', 'check', 'sync']);
    expect(steps.flatMap(stepProblems).map((p) => p.split(': ').at(-1)).sort()).toEqual(['--no-such-flag', '--wrong-after-break', '--wrong-pinned', '--wrong-prose']);
  });

  it('names a built command, and only its options, in every izzy-ds step of every file', () => {
    const steps = files.filter((x) => x.endsWith('.md')).flatMap((f) => invocations(readFileSync(f, 'utf8')).map((s) => ({ f, s })));
    // every playbook names its commands
    for (const rel of PLAYBOOKS) expect(steps.some(({ f }) => f === path.join(SKILL, rel)), rel).toBe(true);
    expect(steps.flatMap(({ f, s }) => stepProblems(s).map((p) => `${path.relative(SKILL, f)}: ${p}`))).toEqual([]);
  });

  // No iOS or Android adapter is in this version: a playbook names no native review, linter or build tool as a step, and
  // says SwiftUI and Jetpack Compose are not in this version wherever it names a platform other than web.
  it('names no platform step this version does not have', () => {
    for (const rel of PLAYBOOKS) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/audit\.native|swiftlint|detekt|xcodebuild|gradle/i);
      for (const line of text.split('\n').filter((l) => /SwiftUI|Jetpack Compose|\biOS\b|\bAndroid\b/.test(l))) {
        expect(line, rel).toMatch(/not in this version/);
      }
    }
  });

  // The definition of done is written twice: the new-component playbook's and the AGENTS.md block's list, which init
  // installs into every project. The items and the review sequence must agree; only the block's native alternative,
  // `audit.native` (iOS, Android), is left out of the playbook, which covers the web only.
  it("states the same definition of done as the AGENTS.md block's list", () => {
    const TERMS = ['izzy-ds check', 'spec', 'tokens', 'harden', 'audit', 'unslop', 'polish', 'attest', 'screenshots', 'light', 'dark', 'left-to-right', 'right-to-left', 'largest text'];
    const items = (list: string) => [...list.matchAll(/^\d+\. (.*)$/gm)].map((m) => m[1]!);
    const terms = (item: string) =>
      TERMS.flatMap((t) => [...item.replace(/`audit\.native` \(iOS, Android\)/g, '').toLowerCase().matchAll(new RegExp(`\\b${t.replace('.', '\\.')}\\b`, 'g'))].map((m) => [m.index, t] as const))
        .sort((a, b) => a[0] - b[0])
        .map(([, t]) => t);
    const block = readFileSync(path.resolve(SKILL, '../../templates/agents/agents-block.md'), 'utf8');
    const blockList = /^Before calling a component or screen done:\n\n((?:\d+\. .*\n)+)/m.exec(block)?.[1];
    const playbookList = section(read('playbooks/new-component.md'), 'Definition of done');
    expect(blockList).toBeDefined();
    expect(playbookList).toBeDefined();
    const want = items(blockList!).map(terms);
    expect(want).toHaveLength(4);
    expect(items(playbookList!).map(terms)).toEqual(want);
  });

  // The attest row of the command table holds the sequence as built; the playbook's attest step passes the same flags.
  it("passes attest the flags of the command table's attest row, in its order", () => {
    const row = body.split('\n').find((l) => l.startsWith('| `attest'))!;
    const flags = (t: string) => [...t.matchAll(/(?<![\w-])(--[a-z][a-z0-9-]*)/g)].map((m) => m[1]);
    const attest = invocations(read('playbooks/new-component.md')).filter((s) => s.startsWith('attest '));
    expect(attest.length).toBeGreaterThan(0);
    for (const step of attest) expect(flags(step)).toEqual(flags(row));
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
