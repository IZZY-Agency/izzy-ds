// Global Constraints, "Printed commands" (PR #21 fix round 2d): every command the CLI prints names a pinned izzy-ds through
// cliCommand (`<packageDir>/node_modules/.bin/izzy-ds` at the running version, else `npx izzy-ds@<kitVersion>`). This scan
// fails when code in src/ (comments left out) names a bare `izzy-ds <subcommand>` as a command to run: after `run`, `then`
// or `or`, with a flag after it, as an unversioned `npx izzy-ds`, or (PR #37 review G03) assembled from a piece: a string
// literal that is exactly `izzy-ds <subcommand>`, which code later puts into a message (`const cmd = … 'izzy-ds build'`,
// then `run \`${cmd}\``), as it is assigned, returned, listed or chosen. What it still can't see: such a literal passed
// as a call's last argument (`nextLines(…, 'izzy-ds init')` is a label there), and a subcommand joined at run time to a
// variable that holds a bare `izzy-ds` (`${bin} build` with `bin = 'izzy-ds'`); src was searched by hand for both
// (pinned2 report, review round 1).
// A label (`izzy-ds apply: …`, `izzy-ds apply --rollback:
// restored …`) and prose (`izzy-ds init would replace …`) are not commands. The documented shorthand places (the AGENTS.md
// block and the skill) live in templates/ and skills/, outside this scan.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildProgram } from '../../src/cli/program.js';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const sources = (): string[] =>
  readdirSync(path.join(REPO, 'src'), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.ts'))
    .map((d) => path.join(d.parentPath, d.name));

// The code of a line: none for a comment line, and a trailing `// …` dropped when no quote follows it.
function codeOf(line: string): string {
  const t = line.trimStart();
  if (t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return '';
  const at = line.search(/\s\/\/ [^'"`]*$/);
  return at === -1 ? line : line.slice(0, at);
}

function bareCommands(text: string, subcommands: readonly string[]): string[] {
  const sub = subcommands.join('|');
  const patterns = [
    new RegExp(String.raw`\b(?:run|then|or)\s+izzy-ds\s+(?:${sub})\b`, 'g'),
    new RegExp(String.raw`(?<![\w./@'-])izzy-ds\s+(?:${sub})(?: --[a-z][\w-]*)+(?![\w-]*:)`, 'g'),
    /\bnpx izzy-ds(?!@)\b/g,
    // a JS string literal (delimited where code puts one) holding exactly a bare command: an assembled piece
    new RegExp(String.raw`(?<=^|[\s(\[=?:,])(['"\`])izzy-ds (?:${sub})\1(?=[\s,;\]:]|$)`, 'g'),
  ];
  const found: string[] = [];
  text.split('\n').forEach((line, i) => {
    const code = codeOf(line);
    for (const re of patterns) for (const m of code.matchAll(re)) found.push(`${i + 1}: ${m[0]}`);
  });
  return found;
}

describe('printed commands', () => {
  const subcommands = buildProgram().commands.map((c) => c.name());

  it('the scan finds the bare forms and leaves labels, prose and pinned forms alone', () => {
    const bad = [
      "throw new PlanError('pending', 'an apply is pending; run izzy-ds apply --rollback');",
      'const way = `${head}; then izzy-ds sync`;',
      'io.err(`usage: izzy-ds apply --rollback --adopt`);',
      "io.out('try npx izzy-ds init');",
      "const cmd = input.config.role === 'consumer' ? 'izzy-ds sync' : 'izzy-ds build';",
    ];
    for (const line of bad) expect(bareCommands(line, subcommands).length, line).toBeGreaterThan(0);
    const fine = [
      'io.out(line(`izzy-ds apply: ${s}`));',
      "io.out(line(`izzy-ds apply --rollback: restored ${n}`));",
      'const m = `izzy-ds init would replace edited text in ${p}`;',
      'const m = `run ${cli()} apply --rollback`;',
      'const m = `run npx izzy-ds@${version} apply`;',
      '// run izzy-ds apply --rollback (a comment)',
      "const m = 'run izzy-ds with HOME or XDG_CONFIG_HOME set to a folder you own';",
      "refuse(command, step, 'migrate-build', \"migrate runs only 'izzy-ds build'\");", // the argv a plan step may hold, quoted in prose
      "const BUILD: readonly string[] = ['izzy-ds', 'build'];", // a plan step's argv, never printed as a command
      "for (const l of await nextLines(root, plan, deps.pkgRoot, deps.cwd, 'izzy-ds init')) io.out(line(l));", // a label
    ];
    for (const line of fine) expect(bareCommands(line, subcommands), line).toEqual([]);
  });

  it('no file in src/ names a bare izzy-ds subcommand to run', () => {
    const found: string[] = [];
    for (const file of sources()) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      const hits = bareCommands(readFileSync(file, 'utf8'), subcommands);
      found.push(...hits.map((h) => `${rel}:${h}`));
    }
    expect(found).toEqual([]);
  });
});
