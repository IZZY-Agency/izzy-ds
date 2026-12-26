// Issue #121, on `izzy-ds check` with the registered web adapter and core checks: a source folder that can't be listed, or
// a name no repo path can hold, is an error that names it; before, the check passed as if the files were not there. The
// token documents are the test/fixtures/tokens/basic test inputs (prefix fx); the web files below are test inputs too.
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runBuild } from '../../../src/build/run-build.js';
import type { CheckReport } from '../../../src/check/report.js';
import { runCheck } from '../../../src/check/run.js';
import { checkCommand } from '../../../src/cli/commands/check.js';
import { loadConfig } from '../../../src/core/config.js';
import { packageRoot } from '../../../src/core/package-root.js';
import type { RunCheckOptions } from '../../../src/core/seams.js';
import { copyFixture } from '../../helpers/tokens-fixture.js';
import { initRepo, isolateGit } from '../../support/git.js';
import { fakeIO } from '../../support/repo.js';

const modesHold = process.platform !== 'win32' && process.getuid?.() !== 0; // chmod 000 keeps a non-root user out
let root: string;
const write = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const configure = (web: Record<string, unknown>) => {
  const file = path.join(root, '.izzy-ds/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as { core: { level: string }; platforms: { web: Record<string, unknown> } };
  Object.assign(config.platforms.web, web);
  writeFileSync(file, JSON.stringify(config, null, 2));
};
const check = (over: Partial<RunCheckOptions> = {}): Promise<CheckReport> =>
  runCheck({ root, tier: 'pr', scope: { all: true }, stages: ['source'], platforms: ['web'], ...over }, { readOnly: true, env: {} });
const errors = (r: CheckReport) => r.results.filter((x) => x.outcome === 'error').map((x) => [x.unit, x.detail]);
const units = (r: CheckReport) => r.results.map((x) => x.unit);
// Runs `fn` with these folders at chmod 000.
async function locked<T>(dirs: string[], fn: () => Promise<T>): Promise<T> {
  for (const d of dirs) chmodSync(path.join(root, d), 0o000);
  try {
    return await fn();
  } finally {
    for (const d of dirs) chmodSync(path.join(root, d), 0o755);
  }
}
const unlisted = (dir: string, globs: string) =>
  `${dir} can't be listed (EACCES), so what it holds was not checked; make the folder readable (run chmod u+rx ${dir} from the repository root) or narrow ${globs}, then check again`;

beforeAll(async () => {
  root = await copyFixture('basic');
  write('package.json', JSON.stringify({ name: 'izzy-ds-test-unread', private: true, type: 'module' }));
  symlinkSync(path.join(packageRoot(), 'node_modules'), path.join(root, 'node_modules'), 'dir');
  configure({ source: ['src/**/*.css'], components: ['src/components/**/*.tsx'] });
  write('src/a.css', '/* Test input */\n.a {\n  color: var(--fx-color-text-default);\n}\n');
  write('src/locked/bad.css', '/* Test input */\n.b {\n  color: #ff0000;\n}\n');
  write('src/components/locked/B.tsx', '// Test input\nexport const B = () => null;\n');
  write('data/db/pages', 'test input\n');
  await runBuild(root, await loadConfig(root));
}, 120_000);
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe.skipIf(!modesHold)('a source folder that cannot be listed', () => {
  it('is an error that names it, beside the units of the files that were checked, and exits 2, also at observe', async () => {
    for (const level of ['strict', 'observe']) {
      configure({ level });
      const r = await locked(['src/locked'], () => check());
      expect(errors(r), level).toEqual([['web:source:unread:src/locked', unlisted('src/locked', 'platforms.web.source')]]);
      expect(units(r), level).toContain('web:source:stylelint:src/a.css');
      expect(r.evaluation.exitCode, level).toBe(2);
    }
    configure({ level: 'strict' });
  }, 120_000);

  it('outside the source globs fails nobody; a root-wide glob counts it, and the message offers narrowing', async () => {
    rmSync(path.join(root, 'src/locked'), { recursive: true });
    try {
      const outside = await locked(['data/db'], () => check());
      expect(outside.results.filter((x) => x.outcome !== 'pass')).toEqual([]);
      expect(outside.evaluation.exitCode).toBe(0);
      configure({ source: ['**/*.css'] });
      const wide = await locked(['data/db'], () => check());
      expect(errors(wide)).toEqual([['web:source:unread:data/db', unlisted('data/db', 'platforms.web.source')]]);
    } finally {
      configure({ source: ['src/**/*.css'] });
      write('src/locked/bad.css', '/* Test input */\n.b {\n  color: #ff0000;\n}\n');
    }
  }, 120_000);

  it('taken out by a generated glob is no error', async () => {
    configure({ generated: ['tokens-dist/**', 'src/locked/**'] });
    try {
      const r = await locked(['src/locked'], () => check());
      expect(r.results.filter((x) => x.outcome !== 'pass')).toEqual([]);
    } finally {
      configure({ generated: ['tokens-dist/**'] });
    }
  }, 120_000);

  // review 1 of #255, finding 1: such a glob takes no dotfile out, and the readable run checks it
  it('under a generated glob that is no whole folder is still an error', async () => {
    configure({ source: ['src/**/.hidden.css', 'src/a.css'], generated: ['tokens-dist/**', 'src/*/**'] });
    write('src/locked/.hidden.css', '/* Test input */\n.h {\n  color: #ff0000;\n}\n');
    try {
      expect(units(await check())).toContain('web:source:stylelint:src/locked/.hidden.css');
      expect(errors(await locked(['src/locked'], () => check())).map(([u]) => u)).toEqual(['web:source:unread:src/locked']);
    } finally {
      rmSync(path.join(root, 'src/locked/.hidden.css'));
      configure({ source: ['src/**/*.css'], generated: ['tokens-dist/**'] });
    }
  }, 120_000);

  it('as the start folder of a glob is the same error, and the files of the other globs are still checked', async () => {
    configure({ source: ['src/locked/**/*.css', 'src/*.css'] });
    try {
      const r = await locked(['src/locked'], () => check());
      expect(errors(r)).toEqual([['web:source:unread:src/locked', unlisted('src/locked', 'platforms.web.source')]]);
      expect(units(r)).toContain('web:source:stylelint:src/a.css');
    } finally {
      configure({ source: ['src/**/*.css'] });
    }
  }, 120_000);

  it('at the edit tier is an error only for an edit in it', async () => {
    const edit = (file: string) => check({ tier: 'edit', scope: { all: false, files: [file], components: [] } });
    const elsewhere = await locked(['src/locked'], () => edit('src/a.css'));
    expect(errors(elsewhere)).toEqual([]);
    expect(elsewhere.evaluation.exitCode).toBe(0);
    expect(errors(await locked(['src/locked'], () => edit('src/locked/bad.css'))).map(([u]) => u)).toEqual(['web:source:unread:src/locked']);
    // a file in it that the source globs don't take is no edit the check answers for (review 1 of #255, finding 11)
    const files = ['src/a.css', 'src/locked/notes.md'];
    expect(errors(await locked(['src/locked'], () => check({ tier: 'edit', scope: { all: false, files, components: [] } })))).toEqual([]);
  }, 120_000);

  // once in the stage (review 1 of #255, finding 14): the dependency graph says it when an input could be there too
  it('of the components globs is one error of the spec stage, which found every readable component with a spec', async () => {
    const unread = (r: CheckReport) => errors(r).filter(([u]) => u!.includes(':unread:'));
    const both = await locked(['src/components/locked'], () => check({ stages: ['spec'] }));
    expect(unread(both)).toEqual([['web:dependencies:unread:src/components/locked', unlisted('src/components/locked', 'platforms.web.components and platforms.web.source')]]);
    expect(both.evaluation.exitCode).toBe(2);
    configure({ source: ['src/*.css'] });
    try {
      const alone = await locked(['src/components/locked'], () => check({ stages: ['spec'] }));
      expect(unread(alone)).toEqual([['web:spec:coverage:unread:src/components/locked', unlisted('src/components/locked', 'platforms.web.components')]]);
    } finally {
      configure({ source: ['src/**/*.css'] });
    }
  }, 120_000);

  // review 1 of #255, finding 4: only the import reaches the folder, and the check exited 0
  it('that only an import.meta.glob reaches is an error of the spec stage', async () => {
    configure({ source: ['src/**/*.css', 'app/**/*.ts'] });
    write('app/entry.ts', "export const plugins = import.meta.glob('../plugins/**/*.ts');\n"); // test input
    write('plugins/locked/p.ts', 'export {};\n');
    try {
      const r = await locked(['plugins/locked'], () => check({ stages: ['spec'] }));
      expect(errors(r).map(([u]) => u)).toContain('web:dependencies:unread:plugins/locked');
      expect(r.evaluation.exitCode).toBe(2);
      // the components globs reach it too: still once
      configure({ components: ['plugins/**/*.tsx'] });
      const both = await locked(['plugins/locked'], () => check({ stages: ['spec'] }));
      expect(errors(both).filter(([u]) => u!.includes(':unread:'))).toEqual([['web:dependencies:unread:plugins/locked', unlisted('plugins/locked', 'platforms.web.components')]]);
    } finally {
      for (const d of ['app', 'plugins']) rmSync(path.join(root, d), { recursive: true });
      configure({ source: ['src/**/*.css'], components: ['src/components/**/*.tsx'] });
    }
  }, 120_000);
});

describe.skipIf(process.platform === 'win32')('a source name no repo path can hold', () => {
  it('is an error that names it, for a file and for a folder; a file no check reads is none', async () => {
    rmSync(path.join(root, 'src/locked'), { recursive: true });
    configure({ source: ['src/**/*'] });
    write('src/bad\u0001name.css', '.b { color: #ff0000; }\n');
    write('src/back\\slash/bad.css', '.b { color: #ff0000; }\n');
    write('src/note\u0001.txt', 'test input\n');
    try {
      const r = await check();
      expect(errors(r)).toEqual([
        ['web:source:unread:"src/back\\\\slash"', '"src/back\\\\slash" has a backslash in its name, so izzy-ds can\'t check what it holds; rename it, then check again'],
        ['web:source:unread:"src/bad\\u0001name.css"', '"src/bad\\u0001name.css" has a control character in its name, so izzy-ds can\'t check it; rename it, then check again'],
      ]);
      expect(r.evaluation.exitCode).toBe(2);
    } finally {
      for (const f of ['src/bad\u0001name.css', 'src/back\\slash', 'src/note\u0001.txt']) rmSync(path.join(root, f), { recursive: true, force: true });
      write('src/locked/bad.css', '/* Test input */\n.b {\n  color: #ff0000;\n}\n');
      configure({ source: ['src/**/*.css'] });
    }
  }, 120_000);

  it('of the Finder (`Icon\\r`), in the source and in public, fails no stage', async () => {
    configure({ source: ['src/**'] });
    write('src/Icon\r', '');
    write('public/Icon\r', '');
    try {
      const r = await check({ stages: ['source', 'spec'] });
      expect(errors(r).filter(([u]) => u!.includes(':unread:'))).toEqual([]);
    } finally {
      for (const f of ['src/Icon\r', 'public']) rmSync(path.join(root, f), { recursive: true, force: true });
      configure({ source: ['src/**/*.css'] });
    }
  }, 120_000);
});

// Review 2 of #255, finding 1: git lists a changed file whose name the scope can't hold, so the scope leaves it out. The
// last test of the file: it makes the project a git repository.
it.skipIf(process.platform === 'win32')('check --tier edit --changed: a changed file whose name no path can hold is an error where the source stage would check it, and nothing where it would not', async () => {
  isolateGit();
  try {
    configure({ source: ['src/**'], generated: ['src/gen/**'] });
    write('src/gone\\too.css', '.gone {}\n');
    initRepo(root);
    const run = async (...files: string[]) => {
      for (const f of files) write(f, '/* Test input */\n.b {\n  color: #ff0000;\n}\n');
      try {
        const io = fakeIO(root, { CI: 'false' });
        const code = await checkCommand({ tier: 'edit', changed: true, stage: ['source'], platform: ['web'], json: true }, io, { readOnly: true });
        const report = JSON.parse(io.stdout.join('')) as CheckReport;
        expect(io.stderr).toEqual(files.map((f) => `skipping ${JSON.stringify(f)}: not a repo-relative POSIX path\n`));
        expect(report.scope).toEqual({ all: false, files: [], components: [] });
        return { code, bad: report.results.filter((r) => r.outcome !== 'pass').map((r) => [r.unit, r.outcome]) };
      } finally {
        for (const f of files) rmSync(path.join(root, f));
      }
    };
    const error = (name: string) => [`web:source:unread:${JSON.stringify(name)}`, 'error'];
    expect(await run('src/we\\ird.css')).toEqual({ code: 2, bad: [error('src/we\\ird.css')] });
    // a file under the source globs that no check of the stage reads, one the config excludes, one outside the globs
    for (const f of ['src/no\\tes.md', 'src/gen/we\\ird.css', 'docs/we\\ird.css']) expect(await run(f), f).toEqual({ code: 0, bad: [] });
    // each file for itself: the one that counts is named, the other is not
    expect(await run('src/no\\tes.md', 'src/we\\ird.css')).toEqual({ code: 2, bad: [error('src/we\\ird.css')] });
    // one that is gone leaves nothing to check
    rmSync(path.join(root, 'src/gone\\too.css'));
    const io = fakeIO(root, { CI: 'false' });
    expect(await checkCommand({ tier: 'edit', changed: true, platform: ['web'] }, io, { readOnly: true }), io.stdout.join('')).toBe(0);
    expect(io.stderr.join('')).toBe('skipping "src/gone\\\\too.css": not a repo-relative POSIX path\n');
  } finally {
    vi.unstubAllEnvs();
  }
}, 120_000);
