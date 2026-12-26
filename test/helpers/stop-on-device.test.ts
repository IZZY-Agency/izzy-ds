// test inputs: a fake adb stands for the device
import { describe, expect, it } from 'vitest';
import type { ProcessResult } from '../../src/adapters/android/exec.js';
import { stopOnDevice } from './stop-on-device.js';

const APP = 'agency.izzy.ds.example';
const said = (stdout: string, over: Partial<ProcessResult> = {}): ProcessResult => ({ code: 0, stdout, stderr: '', timedOut: false, cut: [], ...over });

/** An adb whose device answers `pidof` with the next of [pids] (the last one again and again), and what it was asked. */
function device(pids: string[]) {
  const asked: string[][] = [];
  const run = (_cmd: string, args: string[]) => {
    asked.push(args);
    if (!args.join(' ').includes('pidof')) return Promise.resolve(said(''));
    return Promise.resolve(said(`${pids.length > 1 ? pids.shift()! : pids[0]!}\nasked\n`));
  };
  return { asked, run };
}
const quick = { everyMs: 1, withinMs: 200, env: { ANDROID_SERIAL: 'emulator-5554' } };

describe('stopOnDevice', () => {
  it('stops each package on the named device until none of their processes is seen for three checks in a row', async () => {
    const d = device(['4211', '', '4300', '', '', '']); // the second one started while Gradle's daemon was still shutting down
    expect(await stopOnDevice([APP, `${APP}.test`], { ...quick, run: d.run })).toBe(`on emulator-5554 no process of ${APP}, ${APP}.test is left`);
    const stops = d.asked.filter((a) => a.includes('force-stop'));
    expect(stops.slice(0, 2)).toEqual([APP, `${APP}.test`].map((p) => ['-s', 'emulator-5554', 'shell', 'am', 'force-stop', p]));
    expect(stops).toHaveLength(12); // both packages again before each of the six checks
  });

  it('says that it did not work when a process stays', async () => {
    expect(await stopOnDevice([APP], { ...quick, run: device(['4211']).run }))
      .toBe(`on emulator-5554 ${APP} could NOT be stopped (process 4211 is still there): stop it before the device is used again`);
  });

  it('says that it did not work when adb gives no answer, which is not the same as no process', async () => {
    const run = () => Promise.resolve(said('', { code: 1, stderr: 'error: device offline' }));
    expect(await stopOnDevice([APP], { ...quick, run }))
      .toBe(`on emulator-5554 ${APP} could NOT be stopped (adb: error: device offline): stop it before the device is used again`);
  });

  it('a reply that was cut tells neither that a process is there nor that none is', async () => {
    const cut = said('4211\n[izzy-ds: 9 bytes of this output were dropped here]\nasked\n', { cut: ['stdout'] });
    const never = await stopOnDevice([APP], { ...quick, run: () => Promise.resolve(cut) });
    expect(never).toBe(`on emulator-5554 ${APP} could NOT be stopped (it cannot be told: adb's answer was cut): stop it before the device is used again`);
    // it starts the count of quiet checks again
    const replies = ['', '', 'cut', '', '', ''];
    let checks = 0;
    const run = (_cmd: string, args: string[]) => {
      if (!args.join(' ').includes('pidof')) return Promise.resolve(said(''));
      const reply = replies[Math.min(checks++, replies.length - 1)]!;
      return Promise.resolve(reply === 'cut' ? { ...said('asked\n'), cut: ['stdout' as const] } : said('asked\n'));
    };
    expect(await stopOnDevice([APP], { ...quick, run })).toBe(`on emulator-5554 no process of ${APP} is left`);
    expect(checks).toBe(6);
  });

  it('without ANDROID_SERIAL it asks the only device there is', async () => {
    const d = device(['']);
    expect(await stopOnDevice([APP], { ...quick, env: {}, run: d.run })).toBe(`on the device no process of ${APP} is left`);
    expect(d.asked[0]).toEqual(['shell', 'am', 'force-stop', APP]);
  });
});
