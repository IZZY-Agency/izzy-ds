import { createTwoFilesPatch } from 'diff';
import { CONFIG_PATH } from '../../core/config.js';
import { readTextSafe } from '../../core/safe-fs.js';
import { upsertBlock } from './blocks.js';
import { mergePlatformPatch } from './platform-patch.js';
import type { Plan } from './types.js';
import { isMissing } from '../errno.js';

// Visible escapes for C0 controls except LF and TAB, DEL, C1 and bidi controls, so plan text can't move the
// cursor, erase lines or reorder what the reader sees.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;
export function escapeControls(s: string): string {
  return s.replace(UNSAFE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function lineCount(s: string): number {
  return s.split('\n').length;
}

function filePatch(path: string, before: string | null, after: string | null, full = false): string {
  const oldName = before === null ? '/dev/null' : `a/${path}`;
  const newName = after === null ? '/dev/null' : `b/${path}`;
  const context = full ? Math.max(lineCount(before ?? ''), lineCount(after ?? '')) + 1 : 3;
  const patch = createTwoFilesPatch(escapeControls(oldName), escapeControls(newName), escapeControls(before ?? ''), escapeControls(after ?? ''), undefined, undefined, { context });
  return patch.replace(/^=+\n/, '').replace(/^Index: .*\n/, '').replace(/^=+\n/, '');
}

export async function renderPlanDiff(root: string, plan: Plan): Promise<string> {
  // contents earlier steps of this plan produce; null = deleted
  const virtual = new Map<string, string | null>();
  async function current(path: string): Promise<string | null> {
    if (virtual.has(path)) return virtual.get(path)!;
    try {
      return await readTextSafe(root, path);
    } catch (e) {
      if (isMissing(e)) return null; // ENOENT or ENOTDIR, as finalizePlan reads it
      throw e;
    }
  }

  const out: string[] = [`# izzy-ds ${plan.command} (${plan.phase}), plan ${plan.digest}`, ''];
  if (plan.notes.length > 0) out.push('## Notes', ...plan.notes.map((n) => `- ${n}`), '');

  out.push('## Changes', '');
  if (plan.steps.length === 0) out.push('(no file changes)', '');
  for (const s of plan.steps) {
    switch (s.kind) {
      case 'create': {
        const before = await current(s.path);
        out.push(filePatch(s.path, before, s.contents));
        virtual.set(s.path, s.contents);
        break;
      }
      case 'integrate': {
        const before = s.before === '' ? null : s.before;
        const after = s.after === '' ? null : s.after; // an empty after removes the file, as finalizePlan and apply read it
        out.push(`# ${s.description}`, filePatch(s.path, before, after));
        virtual.set(s.path, after);
        break;
      }
      case 'delete': {
        const before = (await current(s.path)) ?? '';
        out.push(`# ${s.description}`, filePatch(s.path, before, null));
        virtual.set(s.path, null);
        break;
      }
      case 'run':
        // round 9, row 4: what changes while it runs can't be told from what it changes
        out.push(`$ ${s.command.join(' ')}`, `# ${s.description}`, "# don't edit files while it runs: izzy-ds counts every change made meanwhile as the command's", '');
        break;
      case 'managed-block': {
        const before = await current(s.path);
        const after = upsertBlock(before ?? '', s.path, s.marker, s.block);
        out.push(filePatch(s.path, before, after, true));
        virtual.set(s.path, after);
        break;
      }
      case 'set-platform-config': {
        const before = await current(CONFIG_PATH);
        if (before === null) {
          out.push(`# set platforms.${s.platform} in ${CONFIG_PATH}: the file does not exist yet`, '');
          break;
        }
        const after = mergePlatformPatch(before, s.platform, s.patch);
        out.push(filePatch(CONFIG_PATH, before, after, true));
        virtual.set(CONFIG_PATH, after);
        break;
      }
    }
  }

  if (plan.hooks.length > 0) {
    out.push('## Hooks this plan installs', '');
    for (const h of plan.hooks) {
      out.push(`- ${h.agent} (${h.owner}) ${h.file}: ${h.event}${h.matcher === null ? '' : ` [${h.matcher}]`}, timeout ${h.timeout}`, `  ${h.command}`);
    }
    out.push('');
  }
  if (plan.conflicts.length > 0) {
    out.push('## Conflicts (not applied)', '', ...plan.conflicts.map((c) => `${c.path}: ${c.reason}`), '');
  }
  if (plan.next.length > 0) out.push('## After apply', ...plan.next.map((n) => `- ${n}`), '');
  return escapeControls(out.join('\n'));
}
