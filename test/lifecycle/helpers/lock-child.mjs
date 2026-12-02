// Test-only child process for apply-lock.test.ts: takes and releases the apply lock `cycles` times, retrying while another
// process holds it, and appends `<pid> in` / `<pid> out` to a shared log around each hold. Every value it gets is a
// test input. Run with --experimental-strip-types; the hook maps the sources' `.js` imports to their `.ts` files.
import { appendFileSync } from 'node:fs';
import { register } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

register(new URL('./ts-resolve.mjs', import.meta.url));
const { withApplyLock } = await import(new URL('../../../src/lifecycle/user-dir.ts', import.meta.url).href);
const [realRoot, xdg, cycles, log] = process.argv.slice(2);
const env = { XDG_CONFIG_HOME: xdg };
for (let done = 0; done < Number(cycles); ) {
  try {
    await withApplyLock(realRoot, env, async () => {
      appendFileSync(log, `${process.pid} in\n`);
      await sleep(Math.floor(Math.random() * 3));
      appendFileSync(log, `${process.pid} out\n`);
    });
    done += 1;
  } catch (e) {
    if (e?.code !== 'locked') throw e;
    await sleep(Math.floor(Math.random() * 3));
  }
}
