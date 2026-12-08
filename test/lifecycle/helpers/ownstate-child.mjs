// Test-only child process for codex-b-ownstate.test.ts's two-uid job (Codex re-check 3, S2-9): assertOwnState run as
// whoever spawns it (the unprivileged checkout owner), over a checkout root provisioned. Its one argument is JSON:
// { root, xdg }. It prints { ok: true } or { error, code }. Every value it gets is a test input. Run with
// --experimental-transform-types; the hook maps `.js` imports to `.ts` files.
import { register } from 'node:module';

register(new URL('./ts-resolve.mjs', import.meta.url));
const { assertOwnState } = await import(new URL('../../../src/lifecycle/plan/apply.ts', import.meta.url).href);
const { root, xdg } = JSON.parse(process.argv[2]);
const out = await assertOwnState(root, { XDG_CONFIG_HOME: xdg }).then(
  () => ({ ok: true }),
  (e) => ({ error: e.message, code: e.code }),
);
process.stdout.write(JSON.stringify(out));
