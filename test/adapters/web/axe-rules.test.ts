// The axe-core rule ids the kit ships (src/adapters/web/rendered/axe-rules.ts) are those of the axe-core that the
// kit's pinned @axe-core/playwright brings, read with axe.getRules() (no browser needed). The file is never edited by
// hand: UPDATE_AXE_RULES=1 npx vitest run test/adapters/web/axe-rules.test.ts writes it again.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadCompat } from '../../../src/core/compat.js';
import { writeFileSafe } from '../../../src/core/safe-fs.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FILE = 'src/adapters/web/rendered/axe-rules.ts';
const require = createRequire(import.meta.url);

/** The file's text for axe-core `version` with rule `ids`. */
function render(version: string, ids: readonly string[]): string {
  return [
    `// The rule ids of axe-core ${version}, the axe-core the kit's pinned @axe-core/playwright brings (compat.json): the`,
    "// only ids a spec's rendered exception may name after web/axe/ (issue #160). Read with axe.getRules(), never edited by",
    '// hand: UPDATE_AXE_RULES=1 npx vitest run test/adapters/web/axe-rules.test.ts writes it again after a pin changes.',
    `export const AXE_VERSION = '${version}';`,
    '',
    'export const AXE_RULE_IDS: ReadonlySet<string> = new Set([',
    ...ids.map((id) => `  '${id}',`),
    ']);',
    '',
  ].join('\n');
}

describe('the axe rule ids the kit ships', () => {
  it(`${FILE} lists axe.getRules() of the axe-core at the compat.json pin`, async () => {
    // as the wrapper resolves it, not from the repository root: an install can nest another axe-core under the wrapper
    const axe = createRequire(require.resolve('@axe-core/playwright'))('axe-core') as { version: string; getRules(): { ruleId: string }[] };
    const ids = axe.getRules().map((r) => r.ruleId).sort();
    const expected = render(axe.version, ids);
    if (process.env.UPDATE_AXE_RULES === '1') {
      await writeFileSafe(ROOT, FILE, expected);
      return;
    }
    // the installed @axe-core/playwright is the pinned one, so its axe-core is the one the rendered stage runs
    const playwright = JSON.parse(readFileSync(`${ROOT}node_modules/@axe-core/playwright/package.json`, 'utf8')) as { version: string };
    expect(playwright.version).toBe((await loadCompat()).tools['@axe-core/playwright']);
    expect(readFileSync(`${ROOT}${FILE}`, 'utf8'), 'run UPDATE_AXE_RULES=1 npx vitest run test/adapters/web/axe-rules.test.ts').toBe(expected);
    expect(ids).toContain('color-contrast');
  });
});
