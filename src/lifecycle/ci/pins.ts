// The two actions every generated workflow uses, each pinned by the commit its release tag points at (spec §9.6).
// Verified 2026-10-26 with `gh api repos/<repo>/git/ref/tags/<tag>`: both refs point at commit objects, and both tags
// were still the latest release of their repository on 2026-11-26. Change a pin only after the same check.
export const ACTION_PINS = {
  checkout: { uses: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', tag: 'v7.0.1' },
  setupNode: { uses: 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1', tag: 'v7.1.0' },
  uploadArtifact: { uses: 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9', tag: 'v7.0.2' },
} as const;
