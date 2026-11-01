// izzy-ds/eslint/editor (built, through the fixtures' izzy-ds link) loaded by each fixture's own ESLint, run in the
// fixture as an editor runs it (W1 Next.js run, M2). The fixtures and their configs are test inputs (their README.md).
// Needs `npm run build`, `npm ci --prefix test/fixtures/web-react` and `npm ci --omit=optional --prefix
// test/fixtures/web-next-eslint`.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const fixture = (name: string) => path.join(import.meta.dirname, '../../fixtures', name);

// An editor's ESLint: the project's own ESLint Node.js API, which (unlike its CLI) applies no suppressions file by
// default, run in the project with `config` as its config file.
const EDITOR = [
  "import { ESLint } from 'eslint';",
  'const eslint = new ESLint({ overrideConfigFile: process.env.IZZY_TEST_CONFIG });',
  'const results = await eslint.lintFiles([process.env.IZZY_TEST_FILE]);',
  "process.stdout.write(JSON.stringify(results.flatMap((r) => r.messages.map((m) => m.ruleId ?? '(none)'))));",
].join('\n');

/** The rule ids an editor's ESLint reports on `file` with `config`, or the error that stopped it (stderr). */
function lint(dir: string, config: string, file: string): { status: number | null; rules: string[]; stderr: string } {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', EDITOR], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 120_000,
    env: { ...process.env, IZZY_TEST_CONFIG: config, IZZY_TEST_FILE: file },
  });
  return { status: r.status, rules: r.status === 0 ? (JSON.parse(r.stdout) as string[]) : [], stderr: r.stderr };
}

describe('the editor ESLint config beside eslint-config-next (web-next-eslint)', () => {
  const dir = fixture('web-next-eslint');

  it('loads spread after eslint-config-next, and reports <img> without alt', () => {
    const r = lint(dir, 'eslint.config.mjs', 'src/Page.tsx');
    expect(r.stderr).not.toContain('Cannot redefine plugin');
    expect(r.status).toBe(0);
    expect(r.rules).toContain('jsx-a11y/alt-text');
  }, 120_000);

  it('loads through withConfigs after a config that registers jsx-a11y by hand', () => {
    const r = lint(dir, 'hand.eslint.config.mjs', 'src/Page.tsx');
    expect(r.stderr).not.toContain('Cannot redefine plugin');
    expect(r.status).toBe(0);
    expect(r.rules).toContain('jsx-a11y/alt-text');
  }, 120_000);

  it('loads alone when eslint-config-next is installed but unused', () => {
    const r = lint(dir, 'alone.eslint.config.mjs', 'src/Page.tsx');
    expect(r.status).toBe(0);
    expect(r.rules).toEqual(['jsx-a11y/alt-text']);
  }, 120_000);
});

describe('the editor ESLint config in a project without eslint-config-next (web-react)', () => {
  it('loads alone, and reports <img> without alt', () => {
    const r = lint(fixture('web-react'), 'editor.eslint.config.js', 'src/App.tsx');
    expect(r.status).toBe(0);
    expect(r.rules).toContain('jsx-a11y/alt-text');
  }, 120_000);
});
