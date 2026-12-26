// test inputs: a fake adb stands for the device
import { describe, expect, it } from 'vitest';
import type { Runner } from '../../src/adapters/android/exec.js';
import { keepRemoteSettingsOut } from './remote-settings.js';

// a device that answers a read of the switch with `mode`; `set` is how the write of it ends
function device(mode: string, set: { code: number; stderr: string } = { code: 0, stderr: '' }): { run: Runner; asked: string[] } {
  const asked: string[] = [];
  const run: Runner = async (cmd, args) => {
    asked.push([cmd, ...args].join(' '));
    return args.includes('get_sync_disabled_for_tests') ? { code: 0, stdout: mode, stderr: '', timedOut: false, cut: [] } : { ...set, stdout: '', timedOut: false, cut: [] };
  };
  return { run, asked };
}

// Issue #244: settings that Google sends a device while the tests run make its launcher start again, which can hide every app
describe('the settings a device takes over the network', () => {
  it('are switched off until the device starts again, and the switch is read back', async () => {
    const { run, asked } = device('until_reboot\n');
    await keepRemoteSettingsOut({ run, env: { ANDROID_SERIAL: 'emulator-5554' } });
    expect(asked.map((a) => a.slice(a.indexOf(' ') + 1))).toEqual([
      '-s emulator-5554 shell device_config set_sync_disabled_for_tests until_reboot',
      '-s emulator-5554 shell device_config get_sync_disabled_for_tests',
    ]);
  });

  it('name no device when the environment names none', async () => {
    const { run, asked } = device('until_reboot\r\n');
    await keepRemoteSettingsOut({ run, env: {} });
    expect(asked.map((a) => a.slice(a.indexOf(' ') + 1))[0]).toBe('shell device_config set_sync_disabled_for_tests until_reboot');
  });

  it('stop the run when the device did not take the switch', async () => {
    await expect(keepRemoteSettingsOut({ run: device('none\n').run, env: {} })).rejects.toThrow(/set_sync_disabled_for_tests.*"none"/s);
  });

  it('stop the run, with what the device said, when it knows no such switch', async () => {
    await expect(keepRemoteSettingsOut({ run: device('', { code: 255, stderr: 'Invalid command: set_sync_disabled_for_tests' }).run, env: {} })).rejects.toThrow(/Invalid command/);
  });
});
