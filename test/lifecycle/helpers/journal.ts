// A journal a test puts there as its input: nothing else writes beside it, so there is nothing to compare with (saveJournal in
// src asks for the comparison every write of izzy-ds's own makes, issue #234).
import { saveJournal as save, type Journal } from '../../../src/lifecycle/plan/journal.js';

export const saveJournal = (root: string, j: Journal): Promise<void> => save(root, j, async () => undefined);
