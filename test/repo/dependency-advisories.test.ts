// docs/security/dependency-advisories.md accepts two advisories because of guards in izzy-ds's own code and plan.
// These tests keep the note honest: each test it cites exists, word for word, in the file it names, and each entry
// still states who is affected and what the acceptance rests on.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (repoPath: string) => fs.readFileSync(new URL(`../../${repoPath}`, import.meta.url), 'utf8');
const doc = read('docs/security/dependency-advisories.md');
// One advisory's entry: from its heading to the next one.
const entry = (id: string) => {
  const start = doc.indexOf(`## ${id}`);
  expect(start, id).toBeGreaterThan(-1);
  const end = doc.indexOf('\n## ', start + 1);
  return doc.slice(start, end === -1 ? undefined : end);
};
const GUARD_TEST = 'rejects __proto__, constructor and prototype keys anywhere, including inside $value and $extensions';

describe('dependency advisories', () => {
  it('cites only tests that exist', () => {
    const cites = [...doc.matchAll(/`(test\/[^`]+\.test\.ts)`, test "([^"]+)"/g)];
    expect(cites.length).toBeGreaterThan(0);
    for (const [, file, name] of cites) expect(read(file!), `${file}: ${name}`).toContain(`it('${name}'`);
  });

  it('rests the deepmerge acceptance on the key guard in dtcg.ts, and says who is affected', () => {
    const text = entry('GHSA-gcqx-w48m-w2h4');
    expect(text).toContain('`src/tokens/dtcg.ts`');
    expect(text).toContain(`\`test/tokens/dtcg.test.ts\`, test "${GUARD_TEST}"`);
    expect(text).toMatch(/pull request/i);
    expect(text).toMatch(/maintainer/i);
  });

  it('makes the zod acceptance depend on Task 13 capping the linter input, and says who is affected', () => {
    const text = entry('GHSA-mrhx-c7xc-m3w5');
    expect(text).toContain('Plan 1 Task 13');
    expect(text).toMatch(/cap/i);
    expect(text).toMatch(/pull request/i);
    expect(text).toMatch(/maintainer/i);
  });
});
