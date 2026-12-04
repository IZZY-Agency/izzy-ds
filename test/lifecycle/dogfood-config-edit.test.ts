// Example finding 3 (the IZZY example app, 2026-12-04), the config half. Invariant: a set-platform-config patch changes
// only the members of platforms.<platform> whose value it changes; every other byte of the config stays as the team
// wrote it. Before, the whole config was re-serialised "fully expanded" (compact arrays and objects split one value
// per line). The config texts below are test inputs, laid out the way the example app's hand-written config was.
import { describe, expect, it } from 'vitest';
import { mergePlatformPatch, PlatformPatchError } from '../../src/lifecycle/plan/platform-patch.js';

const BEFORE = `{
  "version": 1,
  "role": "both",
  "packageDir": "web",
  "prefix": "izzy",
  "locales": ["en", "fr"],
  "core": { "level": "strict", "gaps": [] },
  "platforms": {
    "web": {
      "level": "strict",
      "gaps": [],
      "source": ["web/src/**/*.astro", "web/src/**/*.css"],
      "translations": ["web/src/i18n/*.json"],
      "options": {}
    }
  },
  "outputs": ["web"]
}
`;

describe('example finding 3: a platform patch edits only what it changes', () => {
  it('replaces a changed member and adds a new one, keeping every other byte', () => {
    const after = mergePlatformPatch(BEFORE, 'web', { options: { i18n: { catalogs: [{ path: 'src/i18n/{locale}.json', keep: [] }] } }, galleries: ['web/src/izzy-ds/gallery/*'] });
    expect(JSON.parse(after).platforms.web.options).toEqual({ i18n: { catalogs: [{ path: 'src/i18n/{locale}.json', keep: [] }] } });
    expect(JSON.parse(after).platforms.web.galleries).toEqual(['web/src/izzy-ds/gallery/*']);
    const head = BEFORE.slice(0, BEFORE.indexOf('"options"'));
    expect(after.startsWith(head)).toBe(true); // compact arrays and objects above the change stay as written
    expect(after.endsWith(`  },\n  "outputs": ["web"]\n}\n`)).toBe(true);
  });

  it('leaves the text untouched when the patch holds the values the config already has', () => {
    expect(mergePlatformPatch(BEFORE, 'web', { source: ['web/src/**/*.astro', 'web/src/**/*.css'], options: {} })).toBe(BEFORE);
  });

  it('still refuses a platform the config does not configure, and text that is not JSON', () => {
    expect(() => mergePlatformPatch(BEFORE, 'ios', { translations: [] })).toThrow(PlatformPatchError);
    expect(() => mergePlatformPatch('{', 'web', { translations: [] })).toThrow(PlatformPatchError);
  });
});
