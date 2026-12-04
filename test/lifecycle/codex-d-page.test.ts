// Codex review A4-2: `init --page` writes only under a plain `.izzy-ds/adoption/`. A folder on that path that is a link
// (to a documentation folder in the repository, say) is refused before the proposal is read, so a team page it reaches is
// never replaced.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initCommand } from '../../src/cli/commands/init.js';
import { clusterValues, PAGE_PATH, PROPOSAL_PATH, type Proposal, type ProposalMember } from '../../src/lifecycle/adopt/proposal.js';
import { tempDir } from '../helpers/temp.js';
import { fakeIO } from '../support/repo.js';
import { lifecycleStub } from './helpers/adapter-stub.js';

// An approved proposal (test input built from IZZY's real colours, spec §10, as in init.test.ts).
function approvedProposal(): Proposal {
  const web = (type: ProposalMember['type'], value: string, name: string): ProposalMember => ({ type, value, name, file: 'src/styles.css', platform: 'web' });
  const p = clusterValues([web('color', '#101219', '--color-ink'), web('color', '#ffffff', '--color-card')]);
  p.name = 'IZZY';
  p.brand = 'izzy';
  for (const c of p.clusters) c.approved = true;
  return p;
}

function repo(): string {
  const root = fs.realpathSync.native(tempDir('izzy-ds-codex-d-page-'));
  fs.writeFileSync(path.join(root, 'package.json'), '{ "name": "page-test", "version": "0.0.0" }\n'); // test input
  fs.writeFileSync(path.join(root, 'package-lock.json'), '{ "lockfileVersion": 3, "packages": {} }\n'); // test input
  return root;
}
const TEAM_PAGE = '<!doctype html><title>The team’s own page (test input)</title>\n';
const userEnv = () => ({ XDG_CONFIG_HOME: tempDir('izzy-ds-user-') });

describe.skipIf(process.platform === 'win32')('init --page through a linked folder (A4-2)', () => {
  for (const linked of ['.izzy-ds/adoption', '.izzy-ds'] as const) {
    it(`refuses a linked ${linked} and keeps the page it reaches`, async () => {
      const root = repo();
      const docs = path.join(root, 'docs');
      const target = linked === '.izzy-ds' ? path.join(docs, 'adoption') : docs;
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'proposal.json'), JSON.stringify(approvedProposal(), null, 2) + '\n');
      fs.writeFileSync(path.join(target, 'proposal.html'), TEAM_PAGE);
      if (linked === '.izzy-ds/adoption') fs.mkdirSync(path.join(root, '.izzy-ds'));
      fs.symlinkSync(linked === '.izzy-ds' ? 'docs' : '../docs', path.join(root, linked));
      const io = fakeIO(root, userEnv());
      expect(await initCommand({ page: true }, io, { adapters: [lifecycleStub('web', { detect: true })] })).toBe(2);
      expect(fs.readFileSync(path.join(target, 'proposal.html'), 'utf8')).toBe(TEAM_PAGE);
      expect(io.stderr.join('')).toContain(`${linked} is a symbolic link`);
      expect(fs.readFileSync(path.join(root, PROPOSAL_PATH), 'utf8')).toContain('"IZZY"'); // reached only through the link
      expect(PAGE_PATH).toBe('.izzy-ds/adoption/proposal.html');
    });
  }

  // review D01: the same rule for the spelling, on every file system
  it('refuses another spelling of the page, and keeps it', async () => {
    const root = repo();
    fs.mkdirSync(path.join(root, '.izzy-ds', 'adoption'), { recursive: true });
    fs.writeFileSync(path.join(root, PROPOSAL_PATH), JSON.stringify(approvedProposal(), null, 2) + '\n');
    fs.writeFileSync(path.join(root, '.izzy-ds/adoption/Proposal.html'), TEAM_PAGE);
    const io = fakeIO(root, userEnv());
    expect(await initCommand({ page: true }, io, { adapters: [lifecycleStub('web', { detect: true })] })).toBe(2);
    expect(io.stderr.join('')).toContain('.izzy-ds/adoption/Proposal.html is spelled otherwise than .izzy-ds/adoption/proposal.html');
    expect(fs.readdirSync(path.join(root, '.izzy-ds/adoption'))).toEqual(['Proposal.html', 'proposal.json']);
    expect(fs.readFileSync(path.join(root, '.izzy-ds/adoption/Proposal.html'), 'utf8')).toBe(TEAM_PAGE);
  });

  it('still writes the page in plain folders', async () => {
    const root = repo();
    fs.mkdirSync(path.join(root, '.izzy-ds', 'adoption'), { recursive: true });
    fs.writeFileSync(path.join(root, PROPOSAL_PATH), JSON.stringify(approvedProposal(), null, 2) + '\n');
    const io = fakeIO(root, userEnv());
    expect(await initCommand({ page: true }, io, { adapters: [lifecycleStub('web', { detect: true })] })).toBe(0);
    expect(fs.readFileSync(path.join(root, PAGE_PATH), 'utf8')).toContain('<');
  });
});
