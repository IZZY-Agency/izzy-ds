// Which attributes put a page in an appearance. Browser-safe: this module imports nothing, so the Astro states page,
// Base.astro and the Storybook globals can bundle it (package export `izzy-ds/web/appearance`) without Style
// Dictionary or Node. tokens.css (output.ts) is written from the same axes, so the two can't disagree.

export interface AppearanceAxes {
  theme: 'light' | 'dark';
  contrast: 'more' | null;
}

// The appearances of the izzy-ds resolver profile (Plan 1 APPEARANCES), each split into a theme and a contrast.
const AXES: Readonly<Record<string, AppearanceAxes>> = Object.freeze(
  Object.assign(Object.create(null) as Record<string, AppearanceAxes>, {
    light: { theme: 'light', contrast: null },
    dark: { theme: 'dark', contrast: null },
    'high-contrast': { theme: 'light', contrast: 'more' },
    'dark-high-contrast': { theme: 'dark', contrast: 'more' },
  } satisfies Record<string, AppearanceAxes>),
);

/** The theme and contrast of an appearance. Throws for a name outside the resolver profile. */
export function appearanceAxes(appearance: string): AppearanceAxes {
  if (!Object.hasOwn(AXES, appearance)) {
    throw new Error(`${JSON.stringify(appearance)} is not an appearance; the izzy-ds profile has ${Object.keys(AXES).join(', ')}`);
  }
  const { theme, contrast } = AXES[appearance]!;
  return { theme, contrast };
}

/** What a gallery sets on <html> to render an appearance: data-theme always, data-contrast only for high contrast. */
export function appearanceAttributes(appearance: string): { 'data-theme': 'light' | 'dark'; 'data-contrast'?: 'more' } {
  const { theme, contrast } = appearanceAxes(appearance);
  return contrast === null ? { 'data-theme': theme } : { 'data-theme': theme, 'data-contrast': contrast };
}
