// What a program prints, kept whole in a file: a device's log is longer than what runProcess holds of an output, whose middle
// it drops (issue #244: the part of the log in which the device lost its focus was gone).
import { spawn } from 'node:child_process';
import { appendFileSync, closeSync, fstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

const END = 64 * 1024; // bytes of the file's end that are given back
const SAID = 2000; // characters of what the program said on its error stream

function endOf(file: string): string {
  const fd = openSync(file, 'r');
  try {
    const { size } = fstatSync(fd);
    const end = Buffer.alloc(Math.min(size, END));
    return end.toString('utf8', 0, readSync(fd, end, 0, end.length, size - end.length));
  } finally {
    closeSync(fd);
  }
}

/**
 * Runs `cmd`, whose output goes straight into `file`, and gives the end of that file. It never rejects for what the program
 * does: one that can't start, ends with an error or is not done after `timeoutMs`, which ends it, leaves a last line in the
 * file that says so.
 */
export async function keepOutput(cmd: string, args: string[], { file, timeoutMs }: { file: string; timeoutMs: number }): Promise<string> {
  mkdirSync(path.dirname(file), { recursive: true });
  const fd = openSync(file, 'w');
  let wrong: string | null;
  try {
    wrong = await new Promise<string | null>((resolve) => {
      let said = '';
      let late = false;
      const child = spawn(cmd, args, { stdio: ['ignore', fd, 'pipe'] });
      const timer = setTimeout(() => {
        late = true;
        child.kill('SIGKILL');
      }, timeoutMs);
      child.stderr!.setEncoding('utf8').on('data', (text: string) => {
        said = (said + text).slice(-SAID);
      });
      child.on('error', (e) => {
        clearTimeout(timer);
        resolve(`could not run: ${e.message}`);
      });
      child.on('close', (code, signal) => {
        clearTimeout(timer);
        resolve(late ? `did not end within ${timeoutMs / 1000} s: what is above is all it gave` : code === 0 ? null : `ended with ${code ?? signal}: ${said.trim()}`);
      });
    });
  } finally {
    closeSync(fd);
  }
  if (wrong !== null) appendFileSync(file, `izzy-ds: ${path.basename(cmd)} ${wrong}\n`);
  return endOf(file);
}
