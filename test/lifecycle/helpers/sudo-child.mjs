// Test-only child process for apply-sudo.test.ts: one izzy-ds run as whoever spawns it (the developer's uid and gid, or a
// real `sudo` from them). Its one argument is JSON: { step, root, xdg?, draft?, killed? }. With `xdg`, the per-user folder is
// <xdg>/izzy-ds; without it, the environment is used as it comes (so a real `sudo` decides HOME and SUDO_UID). Steps: `plan`
// (finalizePlan, recordPlan, writePlan), `apply`, `rollback`, and `killed`: an apply stopped after its first `killed` steps
// wrote (beginTransaction and applyStepAt, as a killed run leaves it). It prints the outcome as JSON: { ok } or { error }.
// Every value it gets is a test input. Run with --experimental-transform-types; the hook maps `.js` imports to `.ts` files.
import { register } from 'node:module';

register(new URL('./ts-resolve.mjs', import.meta.url));
const src = (p) => new URL(`../../../src/lifecycle/plan/${p}`, import.meta.url).href;
const { applyPlan, applyStepAt, beginTransaction, rollbackPending } = await import(src('apply.ts'));
const { finalizePlan } = await import(src('finalize.ts'));
const { recordPlan } = await import(src('consent.ts'));
const { readPlan, writePlan } = await import(src('plan-file.ts'));

const { step, root, xdg, draft, killed } = JSON.parse(process.argv[2]);
const env = typeof xdg === 'string' ? { XDG_CONFIG_HOME: xdg } : process.env;
const runner = async () => ({ code: 0, stderr: '' }); // test input: no command is run
const opts = (plan) => ({ confirmedDigest: plan.digest, consented: true, env, today: () => '2026-10-30', runner });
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
  result = await outcome((async () => applyPlan(root, opts(await readPlan(root))))());
} else if (step === 'rollback') {
  result = await outcome(rollbackPending(root, env));
} else if (step === 'killed') {
  result = await outcome(
    (async () => {
      const plan = await readPlan(root);
      await beginTransaction(root, plan, env);
      for (let i = 0; i < killed; i++) await applyStepAt(root, plan, i, opts(plan));
      return `stopped after ${killed} step(s)`;
    })(),
  );
} else {
  result = { error: `no step ${step}` };
}
process.stdout.write(JSON.stringify(result));
