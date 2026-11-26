// PR #21 review (ruling 2): every subcommand that a plan's hook entry runs, a plan's next line names, or a message in
// src/lifecycle (or a template the plans write) names is registered in buildProgram(), built or not, so following it
// never ends in commander's "unknown command".
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';
import { izzyHookListing } from '../../src/lifecycle/wire/hooks.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const filesUnder = (rel: string, ext: string): string[] =>
  readdirSync(path.join(REPO, rel), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith(ext))
    .map((d) => path.join(d.parentPath, d.name));

// A command line as the CLI prints it: `${cli} <word>` (cli, cliCommand(…), localCli(…), await cli()), and the literal
// `npx izzy-ds[@v] <word>`, `run izzy-ds <word>` and `izzy-ds <word> --flag`; in a template, a backticked `izzy-ds <word>`
// too (in a .ts file a backtick opens a template string of prose: `izzy-ds is running as root…`).
const SOURCE_PATTERNS = [
  /\$\{(?:await )?[\w.]*[cC]li[\w.]*(?:\([^)]*\))?\} ([a-z][a-z-]*)/g,
  /\b(?:npx|run) izzy-ds(?:@[^\s`'"]+)? ([a-z][a-z-]*)/g,
  /\bizzy-ds ([a-z][a-z-]*) --/g,
];
const TEMPLATE_PATTERNS = [...SOURCE_PATTERNS, /`izzy-ds ([a-z][a-z-]*)/g];
// prose after `run izzy-ds`, never a command: "run izzy-ds as that user", "run izzy-ds with HOME … set"
const PROSE = new Set(['as', 'with']);
function namedIn(file: string): Set<string> {
  const text = readFileSync(file, 'utf8');
  const words = new Set<string>();
  for (const re of file.endsWith('.md') ? TEMPLATE_PATTERNS : SOURCE_PATTERNS) for (const m of text.matchAll(re)) if (!PROSE.has(m[1]!)) words.add(m[1]!);
  return words;
}

describe('the subcommands izzy-ds names', () => {
  const registered = new Set(buildProgram().commands.map((c) => c.name()));

  it('are all registered: the hook entries, the next lines and the messages of src/lifecycle and the templates', () => {
    const named = new Map<string, string>();
    for (const file of [...filesUnder('src/lifecycle', '.ts'), ...filesUnder('src/cli/commands', '.ts'), ...filesUnder('templates', '.md')]) {
      for (const w of namedIn(file)) if (!named.has(w)) named.set(w, path.relative(REPO, file));
    }
    for (const agent of ['claude-code', 'codex'] as const) {
      const command = izzyHookListing(agent, '.').command;
      const word = /\bnode "?\S*?(?:index\.js|\$F)"? ([a-z][a-z-]*)/.exec(command)?.[1]; // the word after the script node runs
      expect(word, command).toBeDefined();
      named.set(word!, `the ${agent} hook entry`);
    }
    // the scan finds what the plans are known to name (setup's next lines, the wire's, sync's, finalizePlan's, the hooks)
    for (const known of ['init', 'build', 'sync', 'apply', 'check', 'trust', 'update', 'adopt', 'hook']) expect([...named.keys()]).toContain(known);
    const missing = [...named].filter(([w]) => !registered.has(w)).map(([w, at]) => `${w} (${at})`);
    expect(missing).toEqual([]);
  });

  it('include the not-built ones the plans and the AGENTS.md block name', () => {
    for (const name of ['hook', 'trust', 'update', 'adopt', 'migrate', 'remove', 'doctor', 'attest']) expect(registered).toContain(name);
  });
});
