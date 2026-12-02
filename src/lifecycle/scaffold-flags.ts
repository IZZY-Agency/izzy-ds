// The flags `izzy-ds init --scaffold` requires, in one list (guide finding 2, cut A): init.ts checks them, setup.ts's
// re-run check offers their configured values as the way out, and the wire plan's scaffold line prints each with its
// placeholder. Invariant: a flag added here is required by init --scaffold and printed in the line at once, so the line
// never hides a required flag (test/lifecycle/init.test.ts, "the scaffold line").

export const ROLES = ['home', 'consumer', 'both'] as const;
export const A11Y_LEVELS = ['AA', 'AAA'] as const;

export interface ScaffoldFlag {
  /** the flag as typed */
  flag: string;
  /** commander's option name for it */
  option: 'role' | 'locales' | 'sourceLocale' | 'a11y';
  /** what the scaffold line prints in place of its value: the allowed values where the list is fixed */
  placeholder: string;
}

export const SCAFFOLD_REQUIRED: readonly ScaffoldFlag[] = [
  { flag: '--role', option: 'role', placeholder: `<${ROLES.join('|')}>` },
  { flag: '--locales', option: 'locales', placeholder: '<locale,locale>' },
  { flag: '--source-locale', option: 'sourceLocale', placeholder: '<locale>' },
  { flag: '--a11y', option: 'a11y', placeholder: `<${A11Y_LEVELS.join('|')}>` },
];

/** The required flags with their placeholders, as the scaffold line prints them. */
export const scaffoldFlagPlaceholders = (): string => SCAFFOLD_REQUIRED.map((f) => `${f.flag} ${f.placeholder}`).join(' ');
