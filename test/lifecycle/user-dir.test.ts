import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pendingRecordPath, userStateDir } from '../../src/lifecycle/user-dir.js';

// Every directory below is a test input; nothing is read or written.
describe('userStateDir and pendingRecordPath', () => {
  it('prefers XDG_CONFIG_HOME on every platform', () => {
    expect(userStateDir({ XDG_CONFIG_HOME: '/x/config', HOME: '/home/u' }, 'linux')).toBe('/x/config/izzy-ds');
    expect(userStateDir({ XDG_CONFIG_HOME: 'C:\\x\\config', APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32')).toBe('C:\\x\\config\\izzy-ds');
  });
  it('uses APPDATA on Windows and ~/.config elsewhere', () => {
    expect(userStateDir({ APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32')).toBe('C:\\u\\AppData\\Roaming\\izzy-ds');
    expect(userStateDir({ HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds');
    expect(userStateDir({ HOME: '/Users/u' }, 'darwin')).toBe('/Users/u/.config/izzy-ds');
  });
  it('ignores a relative XDG_CONFIG_HOME, and throws with no usable directory', () => {
    expect(userStateDir({ XDG_CONFIG_HOME: 'rel/config', HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds');
    expect(() => userStateDir({}, 'linux')).toThrow(/XDG_CONFIG_HOME/);
    expect(() => userStateDir({ HOME: '/home/u' }, 'win32')).toThrow(/APPDATA/);
  });
  it('keeps the pending record beside the trust file', () => {
    expect(pendingRecordPath({ HOME: '/home/u' }, 'linux')).toBe('/home/u/.config/izzy-ds/pending.json');
    expect(path.win32.basename(pendingRecordPath({ APPDATA: 'C:\\u\\AppData\\Roaming' }, 'win32'))).toBe('pending.json');
  });
});
