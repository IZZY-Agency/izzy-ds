import { describe, expect, it } from 'vitest';
import { HOME_DIR, homeLayout } from '../../src/core/layout.js';

const rootLayout = {
  specs: 'specs',
  foundations: 'specs/foundations',
  product: 'PRODUCT.md',
  design: 'DESIGN.md',
  registryRoot: '.',
  tokens: 'tokens',
  sidecar: '.impeccable/design.json',
};

const consumerLayout = {
  specs: '.izzy-ds/home/specs',
  foundations: '.izzy-ds/home/specs/foundations',
  product: '.izzy-ds/home/PRODUCT.md',
  design: '.izzy-ds/home/DESIGN.md',
  registryRoot: '.izzy-ds/home',
  tokens: '.izzy-ds/home/tokens',
  sidecar: '.izzy-ds/home/.impeccable/design.json',
};

describe('homeLayout', () => {
  it('role both lives at the repo root', () => {
    expect(homeLayout({ role: 'both' })).toEqual(rootLayout);
  });
  it('role home equals role both', () => {
    expect(homeLayout({ role: 'home' })).toEqual(rootLayout);
  });
  it('role consumer lives under .izzy-ds/home', () => {
    expect(homeLayout({ role: 'consumer' })).toEqual(consumerLayout);
    expect(HOME_DIR).toBe('.izzy-ds/home');
  });
});
