#!/usr/bin/env node
import { CommanderError } from 'commander';
import { escapeControls } from '../check/format.js';
import { buildProgram } from './program.js';

try {
  await buildProgram().parseAsync(process.argv);
} catch (err) {
  if (err instanceof CommanderError) {
    // commander already printed its own message
    process.exitCode = err.exitCode === 0 ? 0 : 2;
  } else {
    // escaped: the message may carry repo text, which must not reach the terminal as control sequences
    process.stderr.write(`error: ${escapeControls(err instanceof Error ? err.message : String(err))}\n`);
    process.exitCode = 2;
  }
}
