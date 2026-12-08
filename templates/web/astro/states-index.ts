// izzy-ds (kit file): the states index the rendered stage reads, { v: 1, entries: [{ component, state }] }, one entry per
// state that src/izzy-ds/gallery/<Component>.states.ts default-exports, sorted by component then state.
import type { APIRoute } from 'astro';

const states = import.meta.glob('/src/izzy-ds/gallery/*.states.ts', { eager: true }) as Record<string, { default?: Record<string, unknown> }>;

export const GET: APIRoute = () => {
  const entries: { component: string; state: string }[] = [];
  for (const [file, mod] of Object.entries(states)) {
    const component = file.slice('/src/izzy-ds/gallery/'.length, -'.states.ts'.length);
    for (const state of Object.keys(mod.default ?? {})) entries.push({ component, state });
  }
  const key = (e: { component: string; state: string }) => `${e.component}\u0000${e.state}`;
  entries.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  return new Response(`${JSON.stringify({ v: 1, entries }, null, 2)}\n`, { headers: { 'content-type': 'application/json' } });
};
