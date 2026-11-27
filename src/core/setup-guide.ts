// The web adapter's not-built errors name the W1 setup guide by URL, so the pointer works from any project (W1 Next.js
// run, M1). The missing-config error names `izzy-ds init` (Plan 3 Task 12), printed as a command that runs from there.
import { printedCli } from '../lifecycle/package.js';

export const SETUP_GUIDE_URL = 'https://github.com/IZZY-Agency/izzy-ds/blob/main/docs/guides/web-w1-setup.md';
export const SET_UP_BY_HAND = `set the project up by hand (${SETUP_GUIDE_URL})`;

/**
 * What the missing-config error says to do: run init, through the command that works in `root` (Global Constraints), as
 * printedCli prints it: the local install, else the neutral pinned npx form naming `root` (Codex re-check 4 T3-10 ruling).
 */
export async function setUpWithInit(root: string): Promise<string> {
  return `set the project up with ${await printedCli(root, '.', undefined, undefined)} init`;
}
