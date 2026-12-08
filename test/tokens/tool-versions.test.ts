import { describe, expect, it } from 'vitest';
import { tokenToolIssues, tokenToolVersions } from '../../src/tokens/tool-versions.js';

describe('token tool versions', () => {
  it('reports the installed versions', async () => {
    expect(await tokenToolVersions()).toEqual({ 'style-dictionary': '5.7.1', '@google/design.md': '0.4.0' });
  });
  it('matches compat.json', async () => {
    expect(await tokenToolIssues()).toEqual([]);
  });
});
