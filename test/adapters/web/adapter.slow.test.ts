// Needs the web-react fixture installed: npm ci --prefix test/fixtures/web-react.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { webOptionsSchema } from '../../../src/adapters/web/options.js';
import { fileKinds, readWebProject } from '../../../src/adapters/web/project.js';
import { requiredTools } from '../../../src/adapters/web/tools.js';
import { loadConfig } from '../../../src/core/config.js';

describe('webAdapter.toolVersions on test/fixtures/web-react', () => {
  it('has an installed version for every tool the project needs', async () => {
    const root = realpathSync(path.join(import.meta.dirname, '../../fixtures/web-react'));
    // what the project needs, from its config (a test input): its sources and its Storybook gallery
    const web = (await loadConfig(root)).platforms.web!;
    const kinds = await fileKinds(root, web.source);
    const options = webOptionsSchema.parse(web.options ?? {});
    const tools = requiredTools(await readWebProject(root, '.'), {
      markup: kinds.markup.length > 0,
      scss: kinds.css.some((f) => f.endsWith('.scss')),
      less: kinds.css.some((f) => f.endsWith('.less')),
      rendered: options.rendered !== null,
      storybook: options.rendered?.gallery.kind === 'storybook',
    });
    const versions = await webAdapter.toolVersions(root);
    expect(Object.keys(versions).sort()).toEqual([...tools].sort());
    expect(tools).toEqual(expect.arrayContaining(['stylelint', 'impeccable', 'eslint-plugin-jsx-a11y', 'eslint-plugin-i18next', '@playwright/test']));
    for (const tool of tools) expect(versions[tool], tool).not.toBeNull();
  });
});
