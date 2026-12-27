import { chmod, mkdir, realpath, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyProject, fileKinds, findWebPackageDirs, readWebProject } from '../../../src/adapters/web/project.js';
import { isRepoPath } from '../../../src/core/safe-fs.js';
import { tempDir } from '../../helpers/temp.js';

// Test inputs: literal package.json shapes and installed versions, not real projects.
describe('classifyProject', () => {
  it('detects astro and tailwind 4', () => {
    const t = classifyProject({ dependencies: { astro: '^7.4.2' }, devDependencies: { tailwindcss: '^4.3.3' } }, { tailwindcss: '4.3.3' });
    expect(t.frameworks).toEqual(['astro']);
    expect(t.tailwind4).toBe(true);
  });

  it('tells whether package.json lists tailwindcss (Task 22)', () => {
    expect(classifyProject({ devDependencies: { tailwindcss: '4.3.3' } }, {}).tailwindListed).toBe(true);
    expect(classifyProject({ dependencies: { tailwindcss: '^4' } }, {}).tailwindListed).toBe(true);
    expect(classifyProject({ dependencies: { react: '19.3.1' } }, { tailwindcss: '4.3.3' }).tailwindListed).toBe(false);
  });

  it('is not tailwind4 on tailwind 3', () => {
    expect(classifyProject({ dependencies: { tailwindcss: '3.4.0' } }, { tailwindcss: '3.4.0' }).tailwind4).toBe(false);
  });

  it('reads the eslint major and i18next', () => {
    const t = classifyProject({ dependencies: { react: '19.0.0', i18next: '25.0.0' } }, { eslint: '9.39.5' });
    expect(t.frameworks).toEqual(['react']);
    expect(t.eslintMajor).toBe(9);
    expect(t.i18nLibrary).toBe('i18next');
  });

  it('prefers lingui over i18next', () => {
    const t = classifyProject({ dependencies: { '@lingui/core': '5.0.0', i18next: '25.0.0' } }, {});
    expect(t.i18nLibrary).toBe('lingui');
  });

  it('lists css-in-js packages sorted', () => {
    const t = classifyProject({ dependencies: { 'styled-components': '6.0.0', '@emotion/react': '11.0.0' } }, {});
    expect(t.cssInJs).toEqual(['@emotion/react', 'styled-components']);
  });

  it('reads storybook with both addons', () => {
    const t = classifyProject({}, { storybook: '10.6.4', '@storybook/addon-a11y': '10.6.4', '@storybook/addon-vitest': '10.6.4' });
    expect(t.storybook).toEqual({ major: 10, a11y: true, vitest: true });
  });

  it('has no storybook when it is not installed', () => {
    expect(classifyProject({}, {}).storybook).toBeNull();
  });

  it('prefers typescript-eslint as the tsx parser', () => {
    expect(classifyProject({}, { 'typescript-eslint': '8.0.0' }).tsxParser).toBe('typescript-eslint');
    expect(classifyProject({}, { '@typescript-eslint/parser': '8.0.0' }).tsxParser).toBe('@typescript-eslint/parser');
    expect(classifyProject({}, {}).tsxParser).toBeNull();
  });
});

describe('on disk', () => {
  let root: string;
  beforeEach(async () => { root = tempDir('izzy-web-project-'); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });
  const put = async (rel: string, body = '') => {
    await mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await writeFile(path.join(root, rel), body);
  };

  it('fileKinds sorts files into the three kinds', async () => {
    for (const f of ['a.css', 'b.scss', 'C.vue', 'd.tsx', 'e.md']) await put(`src/${f}`);
    const kinds = await fileKinds(root, ['src/**/*']);
    expect(kinds).toEqual({ css: ['src/a.css', 'src/b.scss'], markup: ['src/C.vue'], scripts: ['src/d.tsx'] });
    for (const f of [...kinds.css, ...kinds.markup, ...kinds.scripts]) expect(isRepoPath(f)).toBe(true);
  });

  it('fileKinds lists nothing outside the root', async () => {
    for (const f of ['a.css', 'b.scss', 'C.vue', 'd.tsx', 'e.md']) await put(`src/${f}`);
    const kinds = await fileKinds(root, ['{/etc,src}/**/*']);
    expect(kinds).toEqual({ css: ['src/a.css', 'src/b.scss'], markup: ['src/C.vue'], scripts: ['src/d.tsx'] });
  });

  it('fileKinds handles .less, .astro, .svelte, .html, .jsx, .js and .ts', async () => {
    for (const f of ['a.less', 'b.astro', 'c.svelte', 'd.html', 'e.jsx', 'f.js', 'g.ts']) await put(f);
    const kinds = await fileKinds(root, ['*']);
    expect(kinds).toEqual({
      css: ['a.less'], markup: ['b.astro', 'c.svelte', 'd.html'], scripts: ['e.jsx', 'f.js', 'g.ts'],
    });
  });

  it('findWebPackageDirs finds framework packages to depth 2 and skips node_modules, dist and .git', async () => {
    await put('package.json', JSON.stringify({ dependencies: { astro: '7.0.0' } }));
    await put('apps/web/package.json', JSON.stringify({ devDependencies: { react: '19.0.0' } }));
    await put('apps/api/package.json', JSON.stringify({ dependencies: { express: '5.0.0' } }));
    await put('a/b/c/package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    await put('node_modules/x/package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    await put('dist/package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    await put('.git/package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
    expect(await findWebPackageDirs(root)).toEqual({ dirs: ['.', 'apps/web'], gaps: [] });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'findWebPackageDirs goes on past a subdirectory it cannot read, and says it', async () => {
      await put('package.json', JSON.stringify({ dependencies: { astro: '7.0.0' } }));
      await put('apps/web/package.json', JSON.stringify({ devDependencies: { react: '19.0.0' } }));
      await put('locked/x/package.json', JSON.stringify({ dependencies: { vue: '3.5.0' } }));
      await chmod(path.join(root, 'locked'), 0o000);
      try {
        expect(await findWebPackageDirs(root)).toEqual({ dirs: ['.', 'apps/web'], gaps: [{ path: 'locked', kind: 'folder', why: 'unreadable', code: 'EACCES' }] });
      } finally {
        await chmod(path.join(root, 'locked'), 0o755);
      }
    });

  it('findWebPackageDirs rethrows other readdir errors', async () => {
    await expect(findWebPackageDirs(path.join(root, 'missing'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('readWebProject reads the package in packageDir', async () => {
    await put('web/package.json', JSON.stringify({ dependencies: { svelte: '5.0.0' } }));
    const p = await readWebProject(root, 'web');
    expect(p.frameworks).toEqual(['svelte']);
    expect(p.root).toBe(root);
    expect(p.dir).toBe(await realpath(path.join(root, 'web')));
  });
});
