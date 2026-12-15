// A test-only stand-in for Plan 3's apply (Plan 5 Task 10), for the plan steps an adapter returns:
//   create — writes an absent file, leaves an identical one, and throws on different bytes (never overwrites);
//   integrate — `before` must equal the file, then `after` is written;
//   managed-block — upsertBlock(<disk text or ''>, path, marker, block);
//   set-platform-config — merges the patch into .izzy-ds/config.json platforms.<p>, creating the platform at level
//     'observe' with no gaps (a first install's level, which the kit SwiftLint config step assumes) and adding it to
//     `outputs` when absent.
// It skips `run` steps, which the caller runs, and throws on any other kind.
import { CONFIG_PATH, parseConfig } from '../../src/core/config.js';
import { readTextSafe, writeFileSafe } from '../../src/core/safe-fs.js';
import type { PlanStep } from '../../src/core/seams.js';
import { upsertBlock } from '../../src/lifecycle/plan/blocks.js';

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await readTextSafe(root, rel);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export async function applyStepsForTest(root: string, steps: PlanStep[]): Promise<void> {
  for (const step of steps) {
    switch (step.kind) {
      case 'create': {
        const disk = await readOrNull(root, step.path);
        if (disk === null) await writeFileSafe(root, step.path, step.contents);
        else if (disk !== step.contents) throw new Error(`${step.path}: a create collides with a different file`);
        break;
      }
      case 'integrate': {
        const disk = await readOrNull(root, step.path);
        if (disk !== step.before) throw new Error(`${step.path}: the file changed since the plan was made`);
        await writeFileSafe(root, step.path, step.after);
        break;
      }
      case 'managed-block':
        await writeFileSafe(root, step.path, upsertBlock((await readOrNull(root, step.path)) ?? '', step.path, step.marker, step.block));
        break;
      case 'set-platform-config': {
        const doc = JSON.parse(await readTextSafe(root, CONFIG_PATH)) as Record<string, unknown>;
        const platforms = (doc.platforms ?? {}) as Record<string, Record<string, unknown>>;
        const current = platforms[step.platform] ?? { level: 'observe', gaps: [], source: [], generated: [], components: [], galleries: [], translations: [] };
        platforms[step.platform] = { ...current, ...step.patch };
        doc.platforms = platforms;
        const outputs = (doc.outputs ?? []) as string[];
        if (!outputs.includes(step.platform)) doc.outputs = [...outputs, step.platform];
        const text = `${JSON.stringify(doc, null, 2)}\n`;
        parseConfig(text); // a patch that breaks the config fails here, as Plan 3's validation would
        await writeFileSafe(root, CONFIG_PATH, text);
        break;
      }
      case 'run':
        break;
      default:
        throw new Error(`applyStepsForTest: unknown step kind ${JSON.stringify((step as { kind: unknown }).kind)}`);
    }
  }
}
