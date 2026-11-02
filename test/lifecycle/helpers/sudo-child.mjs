// Test-only child process for apply-sudo.test.ts: one izzy-ds run as the developer (the test spawns it with the developer's
// uid and gid while the test itself runs as root). Its one argument is JSON: { step, root, xdg, draft }. It prints the
// outcome as JSON: { ok } or { error } (the message). Every value it gets is a test input. Run with --experimental-transform-types;
// the hook maps the sources' `.js` imports to their `.ts` files.
import { register } from 'node:module';

register(new URL('./ts-resolve.mjs', import.meta.url));
const src = (p) => new URL(`../../../src/lifecycle/plan/${p}`, import.meta.url).href;
const { applyPlan, rollbackPending } = await import(src('apply.ts'));
const { finalizePlan } = await import(src('finalize.ts'));
const { recordPlan } = await import(src('consent.ts'));
const { readPlan, writePlan } = await import(src('plan-file.ts'));

const { step, root, xdg, draft } = JSON.parse(process.argv[2]);
const env = { XDG_CONFIG_HOME: xdg };
const outcome = (p) =>
  p.then(
    (ok) => ({ ok }),
    (e) => ({ error: e.message }),
  );
let result;
if (step === 'plan') {
  result = await outcome(
    (async () => {
      const plan = await finalizePlan(root, draft, undefined, env);
      await recordPlan(root, plan, env);
      await writePlan(root, plan);
      return plan.digest;
    })(),
  );
} else if (step === 'apply') {
  const plan = await readPlan(root);
  const runner = async () => ({ code: 0, stderr: '' }); // test input: no command is run
  result = await outcome(applyPlan(root, { confirmedDigest: plan.digest, consented: true, env, today: () => '2026-10-30', runner }));
} else if (step === 'rollback') {
  result = await outcome(rollbackPending(root, env));
} else {
  result = { error: `no step ${step}` };
}
process.stdout.write(JSON.stringify(result));
