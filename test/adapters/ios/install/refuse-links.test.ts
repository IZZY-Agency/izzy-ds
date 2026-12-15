// Review H14: refuseLinks takes a repo-relative path and checks its form before it touches the file system, so a path
// that would leave the repository never reaches `lstat`. Every path here is a test input.
import { describe, expect, it, vi } from 'vitest';

const lstat = vi.hoisted(() => vi.fn());
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  lstat.mockImplementation(real.lstat);
  return { ...real, default: { ...real, lstat }, lstat };
});

const { refuseLinks } = await import('../../../../src/adapters/ios/install/entry.js');
const { IosInstallError } = await import('../../../../src/adapters/ios/install/error.js');
const { tempDir } = await import('../../../helpers/temp.js');

describe('refuseLinks (review H14)', () => {
  it.each(['../outside/App.swift', 'App/../../outside.swift', '/etc/hosts', 'App//Main.swift', '', 'App/./Main.swift', 'C:\\x.swift'])(
    'refuses %j before any file system call',
    async (rel) => {
      lstat.mockClear();
      const err = await refuseLinks(tempDir('izzy-ds-ios-links-'), rel).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IosInstallError);
      expect((err as Error).message).toMatch(/repo-relative/);
      expect(lstat).not.toHaveBeenCalled();
    },
  );

  it('walks a plain repo-relative path', async () => {
    lstat.mockClear();
    await refuseLinks(tempDir('izzy-ds-ios-links-'), 'App/Main.swift');
    expect(lstat).toHaveBeenCalled();
  });
});
