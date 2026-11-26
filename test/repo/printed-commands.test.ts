// Global Constraints, "Printed commands" (PR #21 fix round 2d): every command the CLI prints names a pinned izzy-ds through
// cliCommand (`<packageDir>/node_modules/.bin/izzy-ds` at the running version, else `npx izzy-ds@<kitVersion>`). This scan
// fails when code in src/ (comments left out) names a bare `izzy-ds <subcommand>` as a command to run: after `run`, `then`
// or `or`, with a flag after it, or as an unversioned `npx izzy-ds`. A label (`izzy-ds apply: …`, `izzy-ds apply --rollback:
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
  ];
  const found: string[] = [];
  text.split('\n').forEach((line, i) => {
    const code = codeOf(line);
    for (const re of patterns) for (const m of code.matchAll(re)) found.push(`${i + 1}: ${m[0]}`);
  });
  return found;
}

// Plans 0-2's messages (build, check, spec, the web adapter) predate the constraint and have no packageDir to hand to
// cliCommand. Each file with how many bare forms it holds today, so a new one anywhere fails; reported in PR #21 fix round
// 2d for a ruling (route them through cliCommand, or name them as shorthand in the constraint).
const PLANS_0_2: Record<string, number> = {
  'src/build/freshness.ts': 2,
  'src/check/baseline-ops.ts': 2,
  'src/spec/index-md.ts': 1,
  'src/spec/integrity.ts': 1,
  'src/spec/parse.ts': 1,
  'src/adapters/web/index.ts': 2,
  'src/tokens/design-md/mirror.ts': 2,
  'src/adapters/web/rendered/run-rendered.ts': 1,
  'src/adapters/web/source/impeccable-run.ts': 4,
  'src/adapters/web/source/run-source.ts': 2,
  'src/adapters/web/source/stylelint-editor.ts': 1,
};

describe('printed commands', () => {
  const subcommands = buildProgram().commands.map((c) => c.name());

  it('the scan finds the bare forms and leaves labels, prose and pinned forms alone', () => {
    const bad = [
      "throw new PlanError('pending', 'an apply is pending; run izzy-ds apply --rollback');",
      'const way = `${head}; then izzy-ds sync`;',
      'io.err(`usage: izzy-ds apply --rollback --adopt`);',
      "io.out('try npx izzy-ds init');",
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
    ];
    for (const line of fine) expect(bareCommands(line, subcommands), line).toEqual([]);
  });

  it('no file in src/ names a bare izzy-ds subcommand to run', () => {
    const found: string[] = [];
    for (const file of sources()) {
      const rel = path.relative(REPO, file).split(path.sep).join('/');
      const hits = bareCommands(readFileSync(file, 'utf8'), subcommands);
      if (hits.length !== (PLANS_0_2[rel] ?? 0)) found.push(...(hits.length === 0 ? [`${rel}: none left; drop it from PLANS_0_2`] : hits.map((h) => `${rel}:${h}`)));
    }
    expect(found).toEqual([]);
  });
});
