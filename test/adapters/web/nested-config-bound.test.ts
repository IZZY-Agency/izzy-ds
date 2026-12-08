// PR #47 review W13: one package bound for a project, its command's root, through classification, the tool-version
// lookup and the tool's load. The repo: an izzy-ds config at the root selecting apps/web, a second config inside
// apps/web, and ESLint plus a small tool hoisted to the root's node_modules. Every file written here is a test input:
// the fixture app (test/fixtures/web-install-react), the two configs, and packages holding only a manifest and an entry.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importFromProject, webToolVersions } from '../../../src/adapters/web/tools.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = path.join(import.meta.dirname, '../../fixtures', 'web-install-react');
const config = (packageDir: string, source: string) => `${JSON.stringify({
  version: 1, role: 'home', prefix: 'fx', sourceLocale: 'en', locales: ['en'], a11yLevel: 'AA', core: { level: 'strict' },
  outputs: ['web'], platforms: { web: { level: 'strict', source: [source] } }, packageDir,
})}\n`;
function pkg(root: string, name: string, files: Record<string, string>): void {
  const dir = path.join(root, 'node_modules', name);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}
function nested(): string {
  const root = realpathSync(tempDir('izzy-ds-nested-'));
  cpSync(fixture, path.join(root, 'apps/web'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'mono', private: true, workspaces: ['apps/*'] }));
  mkdirSync(path.join(root, '.izzy-ds'));
  writeFileSync(path.join(root, '.izzy-ds/config.json'), config('apps/web', 'apps/web/src/**/*.{css,tsx}'));
  mkdirSync(path.join(root, 'apps/web/.izzy-ds'));
  writeFileSync(path.join(root, 'apps/web/.izzy-ds/config.json'), config('.', 'src/**/*.{css,tsx}'));
  pkg(root, 'eslint', { 'package.json': JSON.stringify({ name: 'eslint', version: '10.0.0' }) });
  pkg(root, 'eslint-plugin-jsx-a11y-x', { 'package.json': JSON.stringify({ name: 'eslint-plugin-jsx-a11y-x', version: '1.0.0' }) });
  pkg(root, 'hoisted-tool', { 'package.json': JSON.stringify({ name: 'hoisted-tool', version: '1.0.0', type: 'module', exports: './index.js' }), 'index.js': 'export const answer = 42;\n' });
  execFileSync('git', ['init', '-q'], { cwd: root });
  return root;
}

describe("a nested config under the command's root (W13)", () => {
  it('the tool-version lookup reads the package hoisted to the root, as classification does', async () => {
    const root = nested();
    // ESLint 10 in a React app implies the plugin: the lookup reads the hoisted plugin under the same bound
    expect((await webToolVersions(root))['eslint-plugin-jsx-a11y-x']).toBe('1.0.0');
  });

  it('a tool hoisted to the root loads from packageDir under the same bound', async () => {
    const root = nested();
    const mod = await importFromProject<{ answer: number }>(path.join(root, 'apps/web'), 'hoisted-tool', root);
    expect(mod.answer).toBe(42);
  });
});
