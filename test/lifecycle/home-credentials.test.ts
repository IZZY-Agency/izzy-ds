// Review codex-2 H12: a --home value that was rejected never appears in a diagnostic, in whole or in part. The message
// names the rule it broke, not what was typed: a user and a password in an https URL, and one with a raw space in the
// user information (which a redaction pattern stopping at whitespace would let through), through `init --scaffold` and
// `adopt --home`. Nothing of either reaches stdout, stderr, a plan or the last report.
// Test inputs: the web-install-react fixture as the project; every URL, user and password below is made up.
import { cpSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { adoptCommand } from '../../src/cli/commands/adopt.js';
import { initCommand } from '../../src/cli/commands/init.js';
import { tempDir } from '../helpers/temp.js';
import { git, isolateGit } from '../support/git.js';
import { fakeIO } from '../support/repo.js';

const fixture = realpathSync.native(path.join(import.meta.dirname, '../fixtures/web-install-react'));
const SETUP = { prefix: 'fx', locales: 'en', sourceLocale: 'en', a11y: 'AA' }; // test inputs

// test inputs: [the --home value, the parts that must never be printed]
const HOMES: [string, string, string[]][] = [
  ['a user and a password', 'https://zq-user:zq-pass-71@example.invalid/org/home.git#izzy-ds-home@0.1.0', ['zq-user', 'zq-pass-71']],
  ['a raw space in the user information', 'https://zq user:zq pass-71@example.invalid/org/home.git#izzy-ds-home@0.1.0', ['zq user', 'zq pass', 'pass-71', 'user:']],
  ['credentials and a ref that is not a tag', 'https://zq-user:zq-pass-71@example.invalid/org/home.git#not a tag', ['zq-user', 'zq-pass-71', 'not a tag']],
  ['a ref that is not a tag', 'https://example.invalid/org/home.git#zq ref-71', ['zq ref-71', 'ref-71']],
  ['a path that leaves the repository', '../zq-outside-71#izzy-ds-home@0.1.0', ['zq-outside-71']],
];

function project(): { root: string; env: NodeJS.ProcessEnv } {
  const root = realpathSync.native(tempDir('izzy-ds-home-credentials-'));
  cpSync(fixture, root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  return { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
}

// every file under `dir` (the project, and the per-user folder where a plan record would go), as text
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === 'node_modules' || name === '.git') continue;
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(readFileSync(p, 'utf8'));
    }
  };
  walk(dir);
  return out;
}

beforeEach(() => isolateGit());

describe('a rejected --home is never printed', () => {
  const COMMANDS: [string, (home: string, io: ReturnType<typeof fakeIO>) => Promise<0 | 1 | 2>][] = [
    ['init --scaffold --role consumer', (home, io) => initCommand({ scaffold: true, role: 'consumer', home, ...SETUP }, io)],
    ['adopt --home', (home, io) => adoptCommand({ home, ...SETUP }, io)],
  ];
  for (const [command, run] of COMMANDS) {
    it.each(HOMES)(`${command} with %s names the rule it broke, and nothing of the value`, async (_what, home, secrets) => {
      const p = project();
      const before = filesUnder(p.root);
      const io = fakeIO(p.root, p.env);
      const code = await run(home, io);
      const said = [...io.stdout, ...io.stderr].join('');
      expect(code, said).toBe(2);
      expect(said).toMatch(/the home/);
      for (const s of secrets) expect(said).not.toContain(s);
      const written = [...filesUnder(p.root), ...(statSync(p.env.XDG_CONFIG_HOME!, { throwIfNoEntry: false }) ? filesUnder(p.env.XDG_CONFIG_HOME!) : [])];
      for (const s of secrets) expect(written.filter((t) => t.includes(s) && !before.includes(t))).toEqual([]);
    });
  }
});
