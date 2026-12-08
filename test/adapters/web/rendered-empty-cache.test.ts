// Codex review of PR #29, F03: an empty rendered answer is never cached as a pass. A strict project with rendered
// options, a source file, and no web spec or route: a check scoped to that file and then a full check share one cache,
// and the full check still says there is nothing to render (web:rendered:specs), never `web:rendered:unaffected`.
// The project is a test input: a temp copy of test/fixtures/web-static (its README labels it) without its specs and
// routes, plus one CSS file. Nothing here starts a server or a browser: the stage stops before either.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { webAdapter } from '../../../src/adapters/web/index.js';
import { canonicalJson, createDigester } from '../../../src/check/digest.js';
import { getGraph, type DigestExtras } from '../../../src/check/graph.js';
import { prepareAdapters } from '../../../src/check/prepare.js';
import { runRenderedStage } from '../../../src/check/rendered.js';
import { loadConfig } from '../../../src/core/config.js';
import { loadRegistry } from '../../../src/core/registry.js';
import { sha256 } from '../../../src/core/safe-fs.js';
import type { CheckScope } from '../../../src/core/seams.js';
import { loadSpecs } from '../../../src/spec/load.js';
import { tempDir } from '../../helpers/temp.js';

const fixture = path.join(import.meta.dirname, '../../fixtures/web-static');
const TOOLS = { '@playwright/test': '1.64.1' }; // test input: the digest's tool versions
const EXTRAS: DigestExtras = { tier: 'pr', tools: TOOLS, compat: sha256(canonicalJson({ izzyDs: '0.0.0', tools: TOOLS })) };

function project(): string {
  const root = tempDir('izzy-f03-');
  cpSync(fixture, root, { recursive: true });
  rmSync(path.join(root, 'specs'), { recursive: true, force: true });
  const file = path.join(root, '.izzy-ds/config.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as { platforms: { web: { options: { rendered: { routes: string[] } } } } };
  config.platforms.web.options.rendered.routes = [];
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src/app.css'), '.app { color: red; }\n');
  return root;
}

async function stage(root: string, scope: CheckScope) {
  const config = await loadConfig(root);
  const { specs } = await loadSpecs(root);
  const registry = await loadRegistry(root);
  const { ready } = prepareAdapters({ root, cli: 'npx izzy-ds@0.0.0', config, registry, specs, tier: 'pr', scope, adapters: [webAdapter], platforms: ['web'], host: 'linux' });
  const graph = await getGraph({ root, config, specs, prepared: ready });
  return runRenderedStage({ root, tier: 'pr', scope, graph, specs, prepared: ready, digester: createDigester(root), extras: { web: EXTRAS }, readOnly: false });
}

describe('F03: a file-scoped call to a project with nothing to render', () => {
  it('answers web:rendered:specs, as the full call does, so the cache never turns it into a pass', async () => {
    const root = project();
    const scoped = await stage(root, { all: false, files: ['src/app.css'], components: [] });
    const full = await stage(root, { all: true }); // the same cache folder, after the scoped call
    const answer = (r: typeof scoped) => r.results.map((u) => [u.unit, u.outcome]);
    expect({ scoped: answer(scoped), full: answer(full) }).toEqual({
      scoped: [['web:rendered:specs', 'not-run']],
      full: [['web:rendered:specs', 'not-run']],
    });
  });
});
