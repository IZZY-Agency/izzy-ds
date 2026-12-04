// What the missing-config error says to do: it names `izzy-ds init` (Plan 3 Task 12), printed as a command that runs
// from any folder (W1 Next.js run, M1).
import { runnableCli } from '../lifecycle/package.js';

/**
 * What the missing-config error says to do: run init on `root` (Global Constraints). The error is made before any config
 * exists, where the reader's folder isn't known (loadConfig, the walk up), and check, build and web print it as it is, so
 * it is a form that runs from any folder (PR #37 review G02): runnableCli's, the local install by its absolute path with
 * --root naming `root`, else the neutral pinned npx form naming it (Codex re-check 4 T3-10 ruling). A relative
 * `./node_modules/.bin/izzy-ds` typed in another checkout would run that checkout's izzy-ds on that checkout.
 */
export async function setUpWithInit(root: string): Promise<string> {
  return `set the project up with ${await runnableCli(root, '.', undefined, { selectRoot: true })} init`;
}
