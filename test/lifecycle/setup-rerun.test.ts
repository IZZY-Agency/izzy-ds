// Issues #75 and #83: what a re-run of setup does to what is already there. The hook group a team tuned stays (update's own
// rule), and an impeccable hook file that was deleted comes back, by init's re-run and by update. Every repo, package.json,
// lockfile, PRODUCT.md and owner here is a labelled test input; the repo is set up by the real wire and setup plans, applied
// by the real apply engine with a fake runner (no command runs), whose impeccable install writes what the real one writes.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { CONFIG_PATH } from '../../src/core/config.js';
import { IMPECCABLE_SKILL_FILES, checkImpeccableRecord, installOf } from '../../src/lifecycle/impeccable.js';
import { runDoctor } from '../../src/lifecycle/doctor.js';
import { kitVersion } from '../../src/lifecycle/package.js';
import { applyPlan } from '../../src/lifecycle/plan/apply.js';
import { recordPlan } from '../../src/lifecycle/plan/consent.js';
import { loadManifest, saveManifest } from '../../src/lifecycle/plan/manifest.js';
import { readPlan, writePlan } from '../../src/lifecycle/plan/plan-file.js';
import type { AgentId, Plan } from '../../src/lifecycle/plan/types.js';
import { planSetup, type SetupOptions } from '../../src/lifecycle/setup.js';
import { planUpdate } from '../../src/lifecycle/update.js';
import { hookConfigStep, updateHookStep } from '../../src/lifecycle/wire/hooks.js';
import { planWire } from '../../src/lifecycle/wire/wire.js';
import { tempDir } from '../helpers/temp.js';
import { limit } from '../helpers/limits.js';
import { copyFixture } from '../helpers/tokens-fixture.js';
import { fakeIO } from '../support/repo.js';
import { fakeRunner } from './helpers/apply-fixture.js';
import { DECLINED_CONFIG, SHARED_CONFIG, capturedHooks, impeccableHookDoc, impeccableHookFile, replayInstaller, writeImpeccableHooks } from './helpers/impeccable-hooks.js';
import { installKit } from './helpers/install-kit.js';

const DATE = '2026-12-05'; // test input
const AT = `${DATE}T09:00:00.000Z`; // test input: a planning run's time
const HOST = '.claude/settings.json';
const SKILL = IMPECCABLE_SKILL_FILES['claude-code'];
const LOCAL = impeccableHookFile('claude-code');
const AGENTS: AgentId[] = ['claude-code'];
const SLOW = limit(120_000); // each test plans and applies whole wire and setup plans

interface Repo {
  root: string;
  env: NodeJS.ProcessEnv;
}
const write = (root: string, rel: string, data: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), data);
};
const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const isInstall = (argv: readonly string[]) => argv.some((a) => a.startsWith('impeccable@'));

// The impeccable install leaves the hook file a real run left over the same file (captured, 2026-12-27), and doesn't touch
// the skill, as the real one doesn't touch an intact bundle.
async function applied(r: Repo, plan: Plan): Promise<void> {
  expect(plan.conflicts).toEqual([]);
  await recordPlan(r.root, plan, r.env);
  await writePlan(r.root, plan);
  const runner = fakeRunner(async (argv) => {
    for (const agent of installOf(argv)?.agents ?? []) replayInstaller(r.root, agent);
    return 0;
  });
  const result = await applyPlan(r.root, { confirmedDigest: plan.digest, consented: true, env: r.env, today: () => DATE, runner: runner.runner });
  expect(result.status).toBe('applied');
}

const wire = (r: Repo, agents = AGENTS) => planWire(r.root, 'init', { createdAt: AT, agents }, { adapters: [], env: r.env });
const update = (r: Repo, _agents = AGENTS) => planUpdate(r.root, { createdAt: AT }, { adapters: [], env: r.env });
const setup = (r: Repo, over: Partial<SetupOptions> = {}) =>
  planSetup(r.root, { createdAt: AT, mode: 'init', role: 'both', locales: ['en'], sourceLocale: 'en', a11y: 'AA', owners: ['@octo-org/design-system'], prefix: 'fx', agents: AGENTS, platforms: [], ...over }, { adapters: [], env: r.env });

async function setUp(agents = AGENTS): Promise<Repo> {
  const root = await copyFixture('basic');
  fs.rmSync(path.join(root, CONFIG_PATH));
  write(root, 'PRODUCT.md', '# Product (test input)\n\nA fixture product for the re-run tests.\n');
  write(root, 'package.json', JSON.stringify({ name: '@acme/web-app', version: '1.0.0', private: true }, null, 2) + '\n');
  write(root, 'package-lock.json', '{ "lockfileVersion": 3 }\n');
  const r: Repo = { root, env: { XDG_CONFIG_HOME: path.join(tempDir('izzy-ds-user-'), 'config') } };
  await applied(r, await wire(r, agents));
  await applied(r, await setup(r, { agents }));
  installKit(root, kitVersion());
  for (const agent of agents) {
    write(root, IMPECCABLE_SKILL_FILES[agent], '---\nname: impeccable\nversion: 4.11.1\n---\n# impeccable (test input)\n');
    writeImpeccableHooks(root, agent);
  }
  await saveManifest(root, { ...(await loadManifest(root)), impeccable: { installer: '4.7.0', bundles: Object.fromEntries(agents.map((a) => [a, '4.11.1'])) } });
  return r;
}

interface Group {
  matcher: string;
  hooks: { command: string; args: string[]; timeout: number }[];
}
const change = (r: Repo, edit: (group: Group) => void) => {
  const doc = JSON.parse(read(r.root, HOST)) as { hooks: { PostToolUse: Group[] } };
  edit(doc.hooks.PostToolUse[0]!);
  write(r.root, HOST, JSON.stringify(doc, null, 2) + '\n');
};
// test input: the command of another package folder
const stale = (g: Group) => void (g.hooks[0]!.args[0] = g.hooks[0]!.args[0]!.replace('node_modules/', 'old/node_modules/'));
const hostStep = (plan: Plan) => plan.steps.find((s) => s.kind === 'integrate' && s.path === HOST);
const hostNotes = (plan: Plan) => plan.notes.filter((n) => n.startsWith(`${HOST}: `));
const byHand = () => {
  const { args } = (JSON.parse((hookConfigStep('claude-code', null) as { after: string }).after) as { hooks: { PostToolUse: Group[] } }).hooks.PostToolUse[0]!.hooks[0]!;
  return `set it by hand to "command": "node", "args": ${JSON.stringify(args)}`;
};

describe("setup's re-run and the izzy-ds hook group already there (issue #75)", { timeout: SLOW }, () => {
  it('plans nothing over the planned command, untouched or tuned, and says what the team set', async () => {
    const r = await setUp();
    const untouched = await setup(r);
    expect(untouched.steps).toEqual([]);
    expect(hostNotes(untouched)).toEqual([]);

    change(r, (g) => {
      g.matcher = 'Edit'; // the team's matcher and timeout (test inputs)
      g.hooks[0]!.timeout = 60;
    });
    const tuned = await setup(r);
    expect(tuned.steps).toEqual([]); // no step, so nothing to confirm and no plan written
    expect(tuned.conflicts).toEqual([]);
    expect(tuned.hooks).toEqual([]); // the plan installs no hook
    expect(hostNotes(tuned)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (matcher, timeout)`]);

    const io = fakeIO(r.root, r.env);
    expect(await initCommand({ scaffold: true, role: 'both', locales: 'en', sourceLocale: 'en', a11y: 'AA', owners: '@octo-org/design-system', agents: 'claude-code', platforms: '' }, io, { adapters: [] })).toBe(0);
    expect(io.stdout.join('')).toContain('izzy-ds init: the setup is already in place; nothing to apply.');
    expect(io.stdout.join('')).toContain(`${HOST}: the izzy-ds hook is kept as the team set it (matcher, timeout)`);
  });

  it("leaves another command in a group the team tuned, and names init and the exact fields to set by hand", async () => {
    const r = await setUp();
    change(r, (g) => {
      stale(g);
      g.hooks[0]!.timeout = 60;
    });
    const plan = await setup(r);
    expect(hostStep(plan)).toBeUndefined();
    expect(hostNotes(plan)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (timeout), so init doesn't change its command; ${byHand()}`]);
    const adopt = await setup(r, { mode: 'adopt' });
    expect(hostNotes(adopt)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (timeout), so adopt doesn't change its command; ${byHand()}`]);
    // update decides the same, by the same function
    expect(hostNotes(await update(r))).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (timeout), so update doesn't change its command; ${byHand()}`]);
  });

  it("leaves a group that holds a team handler beside the kit's, and adds no second izzy-ds hook", async () => {
    const r = await setUp();
    change(r, (g) => void g.hooks.push({ command: 'echo team' } as never)); // the team's handler (test input)
    const current = await setup(r);
    expect(current.steps).toEqual([]);
    expect(hostNotes(current)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (its other handlers)`]);
    change(r, stale);
    const plan = await setup(r);
    expect(hostStep(plan)).toBeUndefined();
    expect(hostNotes(plan)).toEqual([`${HOST}: the izzy-ds hook is kept as the team set it (its other handlers), so init doesn't change its command; ${byHand()}`]);
  });

  it("replaces another command in a group that is otherwise the kit's default, and lists the hook it installs", async () => {
    const r = await setUp();
    const kit = read(r.root, HOST);
    change(r, stale);
    const plan = await setup(r);
    expect(hostStep(plan)).toEqual(expect.objectContaining({ after: kit }));
    expect(plan.hooks.map((h) => [h.owner, h.file])).toEqual([['izzy-ds', HOST]]);
    expect(hostNotes(plan)).toEqual([]);
    await applied(r, plan);
    expect(read(r.root, HOST)).toBe(kit);
  });

  it('still merges the hook into a host without it, and still reports a host it cannot merge', async () => {
    const r = await setUp();
    write(r.root, HOST, '{\n  "permissions": {}\n}\n'); // a team file (test input)
    expect(hostStep(await setup(r))).toBeDefined();
    write(r.root, HOST, '{ // a comment (test input)\n}\n');
    expect((await setup(r)).conflicts).toEqual([expect.objectContaining({ path: HOST })]);
    expect(updateHookStep('claude-code', null)).toEqual({ made: hookConfigStep('claude-code', null) });
  });
});

// Issue #77 (V03): two of the kit's own groups run the check twice on each edit.
describe('repeated izzy-ds hook groups', { timeout: SLOW }, () => {
  type Handler = Record<string, unknown>;
  const stock = (agent: 'claude-code' | 'codex') => (JSON.parse((hookConfigStep(agent, null) as { after: string }).after) as { hooks: { PostToolUse: { matcher: string; hooks: Handler[] }[] } }).hooks.PostToolUse[0]!;
  const text = (...groups: unknown[]) => JSON.stringify({ permissions: {}, hooks: { PostToolUse: groups, Stop: [] } }, null, 2) + '\n';
  const team = { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo team' }] }; // test input

  for (const agent of ['claude-code', 'codex'] as const) {
    it(`${agent}: exact copies are collapsed to one, and what differs in a field of the team's stays`, () => {
      const g = stock(agent);
      const tuned = { ...g, hooks: [{ ...g.hooks[0], timeout: 60 }] };
      const matched = { ...g, matcher: 'Write' };
      const after = (current: string) => {
        const { made } = updateHookStep(agent, current);
        return made !== undefined && 'kind' in made && made.kind === 'integrate' ? made.after : null;
      };
      expect(after(text(g, team, g))).toBe(text(g, team));
      expect(after(text(g, g, g))).toBe(text(g));
      expect(after(text({ ...g, hooks: [g.hooks[0], g.hooks[0]] }))).toBe(text(g));
      expect(after(text(tuned, g, team, g))).toBe(text(tuned, g, team));
      expect(updateHookStep(agent, text(tuned, g, g)).note).toContain('as the team set it (timeout)');
      for (const kept of [text(g), text(g, tuned), text(tuned, tuned), text(g, matched), text(matched, matched)]) expect(after(kept), kept).toBeNull();
    });
  }

  it('init --scaffold and update each remove the copy, and plan nothing after it', async () => {
    const r = await setUp();
    const one = read(r.root, HOST);
    for (const plan of [setup, update]) {
      const doc = JSON.parse(one) as { hooks: { PostToolUse: unknown[] } };
      doc.hooks.PostToolUse.push(doc.hooks.PostToolUse[0]);
      write(r.root, HOST, JSON.stringify(doc, null, 2) + '\n');
      const repair = await plan(r);
      expect(hostStep(repair)).toMatchObject({ after: one });
      expect(repair.hooks).toEqual([]); // a removal installs none
      await applied(r, repair);
      expect(read(r.root, HOST)).toBe(one);
      for (const next of [setup, update]) expect(hostStep(await next(r))).toBeUndefined();
    }
  });
});

describe('an impeccable hook file deleted while the skill is in place (issue #83)', { timeout: SLOW }, () => {
  const installs = (plan: Plan) => plan.steps.flatMap((s) => (s.kind === 'run' && isInstall(s.command) ? [s.command] : []));
  const missing = `impeccable's hooks are missing from ${LOCAL}`;

  for (const [name, plan] of [['init', wire], ['update', update]] as const) {
    it(`${name} plans the install alone, its apply puts the file back, and the next run plans nothing`, async () => {
      const r = await setUp();
      const intact = await plan(r);
      expect(intact.steps).toEqual([]); // with the hooks there: no install
      expect(intact.notes.filter((n) => n.includes('impeccable'))).toEqual([]);
      const kit = read(r.root, LOCAL);
      const skill = read(r.root, SKILL);
      fs.rmSync(path.join(r.root, LOCAL));

      const repair = await plan(r);
      expect(repair.steps).toHaveLength(1);
      expect(installs(repair)).toEqual([['npx', 'impeccable@4.7.0', 'install', '-y', '--providers=claude', '--scope=project']]);
      expect(repair.hooks.map((h) => [h.owner, h.file, h.event])).toEqual(['SessionStart', 'PostToolUse', 'Stop'].map((e) => ['impeccable', LOCAL, e])); // what the person confirms
      expect(repair.notes).toContainEqual(expect.stringContaining(missing));
      await applied(r, repair);
      expect(read(r.root, LOCAL)).toBe(kit);
      expect(read(r.root, SKILL)).toBe(skill);
      expect((await loadManifest(r.root)).impeccable).toEqual({ installer: '4.7.0', bundles: { 'claude-code': '4.11.1' } });
      expect((await plan(r)).steps).toEqual([]);
    });
  }

  // A plan that changed nothing would be planned again by every later run. Each file is one a real run was captured over.
  const found: [AgentId, string, string | null][] = [
    ...(['claude-code', 'codex', 'cursor'] as const).flatMap((a): [AgentId, string, string | null][] => [[a, 'no file', null], [a, '{}', '{}\n']]),
    ['codex', 'only the izzy-ds hook', capturedHooks('codex.izzy-ds-only.json')],
  ];
  for (const [agent, name, text] of found) {
    it(`${agent}, ${name}: once the install ran, neither init nor update plans it again`, async () => {
      const r = await setUp([agent]);
      for (const plan of [wire, update]) {
        if (text === null) fs.rmSync(path.join(r.root, impeccableHookFile(agent)));
        else write(r.root, impeccableHookFile(agent), text);
        const repair = await plan(r, [agent]);
        expect(installs(repair)).toHaveLength(1);
        await applied(r, repair);
        const doc = JSON.parse(read(r.root, impeccableHookFile(agent))) as { hooks: Record<string, unknown[]> };
        for (const [event, entries] of Object.entries(impeccableHookDoc(agent).hooks)) expect(doc.hooks[event]).toEqual(expect.arrayContaining(entries));
        for (const next of [wire, update]) expect(installs(await next(r, [agent])), next.name).toEqual([]);
      }
      expect((await wire(r, [agent])).steps).toEqual([]);
    });
  }

  it("the captured runs over an izzy-ds hook were over the files the kit writes", () => {
    expect((hookConfigStep('codex', '{}\n') as { after: string }).after).toBe(capturedHooks('codex.izzy-ds-in-empty.json'));
    expect((hookConfigStep('codex', null) as { after: string }).after).toBe(capturedHooks('codex.izzy-ds-only.json'));
  });

  // the installer asked "Install the design hook?" and a person said no: it writes no hook from then on (captured)
  for (const agent of ['claude-code', 'codex', 'cursor'] as const) {
    it(`${agent}: hooks the team declined in impeccable's own config are not planned, by init or update`, async () => {
      const r = await setUp([agent]);
      fs.rmSync(path.join(r.root, impeccableHookFile(agent)));
      write(r.root, DECLINED_CONFIG, capturedHooks('declined.config.local.json'));
      for (const plan of [wire, update]) {
        const next = await plan(r, [agent]);
        expect(installs(next), plan.name).toEqual([]);
        expect(next.notes.filter((n) => n.includes('impeccable'))).toEqual([]);
      }
      fs.rmSync(path.join(r.root, DECLINED_CONFIG));
      expect(installs(await wire(r, [agent]))).toHaveLength(1);
    });
  }

  it("declined in both config files: doctor's line, followed as printed, brings the hooks back", async () => {
    const r = await setUp();
    fs.rmSync(path.join(r.root, LOCAL));
    for (const at of [DECLINED_CONFIG, SHARED_CONFIG]) write(r.root, at, capturedHooks('declined.config.local.json'));
    const items = await runDoctor(r.root, { rendered: false, offline: true }, { adapters: [], env: r.env });
    const line = items.find((i) => i.area === 'hooks' && i.message.includes('declined'))!;
    expect(line.status).toBe('info');
    const [, named] = /remove "consent" from "hook" (in .*), then run /.exec(line.message)!;
    expect(named).toBe(`in ${DECLINED_CONFIG} and in ${SHARED_CONFIG}`);
    for (const at of named!.replace(/^in /, '').split(' and in ')) {
      const config = JSON.parse(read(r.root, at)) as { hook: { consent?: string } };
      delete config.hook.consent;
      write(r.root, at, JSON.stringify(config));
    }
    const repair = await wire(r);
    expect(installs(repair)).toHaveLength(1);
    await applied(r, repair);
    expect(read(r.root, LOCAL)).toBe(capturedHooks('claude-code.fresh.json'));
    for (const next of [wire, update]) expect((await next(r)).steps, next.name).toEqual([]);
  });

  it('an install where the hooks were declined lists none of them, and a note says why', async () => {
    const ours = (plan: Plan) => plan.hooks.filter((h) => h.owner === 'impeccable');
    const why = (config: string) => `impeccable's hooks are not installed: ${config} records that they were declined`;
    const r = await setUp();
    // a new agent, by init; a skill that is gone, by update
    for (const [plan, agents, damage] of [[wire, ['claude-code', 'codex'], () => {}], [update, AGENTS, () => fs.rmSync(path.join(r.root, SKILL))]] as [typeof wire, AgentId[], () => void][]) {
      damage();
      expect(ours(await plan(r, agents)).length, plan.name).toBeGreaterThan(0);
      write(r.root, SHARED_CONFIG, capturedHooks('declined.config.local.json'));
      const declined = await plan(r, agents);
      expect(installs(declined), plan.name).toHaveLength(1);
      expect(ours(declined)).toEqual([]);
      expect(declined.notes.filter((n) => n.includes('declined'))).toEqual([why(SHARED_CONFIG)]);
      fs.rmSync(path.join(r.root, SHARED_CONFIG));
    }
  });

  it('init writes the plan and names the file', async () => {
    const r = await setUp();
    fs.rmSync(path.join(r.root, LOCAL));
    const io = fakeIO(r.root, r.env);
    expect(await initCommand({ agents: 'claude-code' }, io, { adapters: [] })).toBe(0);
    expect(io.stdout.join('')).toContain('(1 steps, 0 conflicts)');
    expect(io.stdout.join('')).toContain(missing);
    expect(installs(await readPlan(r.root))).toHaveLength(1);
  });

  // The installer writes its hooks only for an agent that has none (real runs, 2026-12-27): planned over any other state, the
  // install would change nothing and be planned again by every later run.
  const state = async (files: Record<string, string>, agent: AgentId = 'claude-code', installer = '4.7.0') => {
    const root = tempDir('izzy-ds-imp-');
    write(root, IMPECCABLE_SKILL_FILES[agent], '---\nname: impeccable\nversion: 4.11.1\n---\n');
    for (const [p, text] of Object.entries(files)) write(root, p, text);
    const [finding] = await checkImpeccableRecord(root, { version: 1, kit: '0.0.0', files: {}, blocks: {}, impeccable: { installer, bundles: { [agent]: '4.11.1' } } }, 'izzy-ds');
    return finding!.state;
  };
  const doc = (agent: AgentId = 'claude-code') => impeccableHookDoc(agent);
  const json = JSON.stringify;

  it('takes the hooks for missing where the file is gone or holds nothing of impeccable, for each agent', async () => {
    for (const agent of ['claude-code', 'codex', 'cursor'] as const) {
      const file = impeccableHookFile(agent);
      expect(await state({}, agent), agent).toBe('no-hooks');
      expect(await state({ [file]: '{}' }, agent), agent).toBe('no-hooks');
      expect(await state({ [file]: json(doc(agent)) }, agent), agent).toBe('ok');
    }
    // a team's own hook, and a permission that names impeccable's script, are no hook of impeccable's (test inputs)
    expect(await state({ [LOCAL]: json({ permissions: { allow: ['Bash(.claude/skills/impeccable/scripts/impeccable:*)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo team' }] }] } }) })).toBe('no-hooks');
  });

  it("takes them for there where the installer would write nothing: one event removed, an edited command, the shared settings", async () => {
    const { Stop: _, ...rest } = doc().hooks;
    expect(await state({ [LOCAL]: json({ hooks: rest }) })).toBe('ok');
    expect(await state({ [LOCAL]: json(doc()).replaceAll('impeccable\\" hook"', 'impeccable\\" hook --quiet"') })).toBe('ok');
    expect(await state({ [HOST]: json(doc()) })).toBe('ok');
    const windows = { hooks: { Stop: [{ hooks: [{ type: 'command', commandWindows: 'cmd /c ".agents\\skills\\impeccable\\scripts\\impeccable.cmd" hook' }] }] } };
    expect(await state({ '.codex/hooks.json': json(windows) }, 'codex')).toBe('ok');
  });

  // What the installer did over a file holding only this, for each line: a real run of 4.7.0 on 2026-12-27.
  it("takes for impeccable's hook exactly what its installer takes for one", async () => {
    const at = '.claude/skills/impeccable/scripts/';
    const stock = (doc().hooks['Stop'] as { hooks: { command: string }[] }[])[0]!.hooks[0]!.command;
    const stop = (h: Record<string, unknown>) => ({ hooks: { Stop: [{ hooks: [{ type: 'command', ...h }] }] } });
    const wroteItsHooks = [
      stop({ command: 'echo .claude/skills/impeccable/SKILL.md' }),
      stop({ command: `echo ${at}impeccable` }),
      stop({ command: `${at}impeccable detect` }),
      stop({ command: 'sh', args: [`${at}impeccable`, 'hook'] }),
      { note: stock },
      { hooks: {} },
    ];
    const wroteNone = [
      stop({ command: stock }),
      stop({ command: `${stock} --quiet` }),
      stop({ command: `my-wrapper ${at}impeccable hook` }),
      stop({ command: `cat ${at}hook.mjs` }),
      stop({ command: 'true', statusMessage: stock }),
      { hooks: { Stop: [{ type: 'command', command: stock }] } },
      { hooks: { PreCompact: [{ hooks: [{ type: 'command', command: stock }] }] } },
    ];
    for (const d of wroteItsHooks) expect(await state({ [LOCAL]: json(d) }), json(d)).toBe('no-hooks');
    for (const d of wroteNone) expect(await state({ [LOCAL]: json(d) }), json(d)).toBe('ok');
    const codex = (impeccableHookDoc('codex').hooks['Stop'] as { hooks: { command: string; commandWindows: string }[] }[])[0]!.hooks[0]!;
    expect(await state({ '.codex/hooks.json': json(stop({ command: 'echo .agents/skills/impeccable/SKILL.md' })) }, 'codex')).toBe('no-hooks');
    expect(await state({ '.codex/hooks.json': json(stop({ command: 'true', commandWindows: codex.commandWindows })) }, 'codex')).toBe('ok');
    expect(await state({ '.codex/hooks.json': json(stop({ command: codex.command, commandWindows: 'my.cmd' })) }, 'codex')).toBe('ok');
    const cursor = (command: string) => json({ version: 1, hooks: { postToolUse: [{ command }] } });
    expect(await state({ '.cursor/hooks.json': cursor('echo .cursor/skills/impeccable/SKILL.md') }, 'cursor')).toBe('no-hooks');
    expect(await state({ '.cursor/hooks.json': cursor(`${(impeccableHookDoc('cursor').hooks['postToolUse'] as { command: string }[])[0]!.command} --quiet`) }, 'cursor')).toBe('ok');
  });

  it("takes for a space what the installer's regex does (Unicode White_Space)", async () => {
    const line = (space: string) => ({ [LOCAL]: json({ hooks: { description: `.claude/skills/impeccable/scripts/impeccable${space}hook` } }) });
    const after = (space: string) => ({ [LOCAL]: json({ hooks: { description: `.claude/skills/impeccable/scripts/impeccable hook${space}x` } }) });
    for (const text of [line, after]) {
      expect(await state(text('\u0085'))).toBe('ok');
      expect(await state(text('\ufeff'))).toBe('no-hooks');
    }
  });

  it('reads the recorded answer as the installer does: the local config over the shared one, and nothing from a file it cannot read', async () => {
    const answer = (consent: string) => json({ hook: { consent } });
    expect(await state({ [SHARED_CONFIG]: answer('declined') })).toBe('ok');
    expect(await state({ [SHARED_CONFIG]: answer('declined'), [DECLINED_CONFIG]: answer('accepted') })).toBe('no-hooks');
    expect(await state({ [SHARED_CONFIG]: answer('accepted'), [DECLINED_CONFIG]: answer('declined') })).toBe('ok');
    expect(await state({ [SHARED_CONFIG]: answer('declined'), [DECLINED_CONFIG]: '{ (test input)' })).toBe('ok');
    for (const unread of ['{ (test input)', '[]', '{"hook":[]}', answer('other')]) expect(await state({ [DECLINED_CONFIG]: unread }), unread.slice(0, 40)).toBe('no-hooks');
    expect(await state({ [`${DECLINED_CONFIG}/x`]: '' })).toBe('no-hooks'); // a folder at the path
    // the installer reads a file of any size, so past the bound the answer isn't known, and an install could be planned for ever
    const big = `${answer('declined')}${' '.repeat(1024 * 1024)}`;
    for (const at of [DECLINED_CONFIG, SHARED_CONFIG]) expect(await state({ [at]: big }), at).toBe('ok');
    expect(await state({ [SHARED_CONFIG]: big, [DECLINED_CONFIG]: answer('accepted') })).toBe('no-hooks'); // the local answer wins
  });

  it("leaves a hook file it can't read, and a release it has no hook table for, to doctor", async () => {
    expect(await state({ [LOCAL]: '{ // a comment (test input)\n}' })).toBe('ok');
    expect(await state({ [LOCAL]: '{"hooks": []}' })).toBe('ok');
    expect(await state({ [`${LOCAL}/x`]: '' })).toBe('ok'); // a folder at the path
    expect(await state({ [LOCAL]: `{}${' '.repeat(1024 * 1024)}` })).toBe('ok'); // over the size a hook file is read at
    expect(await state({ [HOST]: '{ // a comment (test input)\n}' })).toBe('ok');
    expect(await state({ [HOST]: '{"hooks": {"Stop": {}}}' })).toBe('ok'); // the shared settings, by the local file's rules
    expect(await state({}, 'claude-code', '4.6.0')).toBe('ok');
  });
});
