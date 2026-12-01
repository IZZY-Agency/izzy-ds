// izzy-ds (kit file): renders the component and state izzy-ds-states.html's query names. The project owns the galleries it
// reads: src/izzy-ds/gallery/<Component>.tsx default-exports the component, and src/izzy-ds/gallery/<Component>.states.ts
// default-exports { <state>: <its props> }.
import type { ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { appearanceAttributes } from 'izzy-ds/web/appearance';

const galleries = import.meta.glob<{ default: ComponentType<Record<string, unknown>> }>('./gallery/*.tsx', { eager: true });
const states = import.meta.glob<{ default: Record<string, Record<string, unknown>> }>('./gallery/*.states.ts', { eager: true });

const query = new URLSearchParams(location.search);
const html = document.documentElement;
const theme = query.get('theme');
if (theme !== null) for (const [name, value] of Object.entries(appearanceAttributes(theme))) html.setAttribute(name, value);
const brand = query.get('brand');
if (brand !== null) html.setAttribute('data-brand', brand);
const dir = query.get('dir');
if (dir === 'ltr' || dir === 'rtl') html.setAttribute('dir', dir);
const locale = query.get('locale');
if (locale !== null) html.setAttribute('lang', locale);

const component = query.get('component') ?? '';
const state = query.get('state') ?? '';
const Gallery = galleries[`./gallery/${component}.tsx`]?.default;
const props = states[`./gallery/${component}.states.ts`]?.default?.[state];
if (Gallery === undefined || props === undefined) throw new Error(`izzy-ds states: no state ${JSON.stringify(state)} of ${JSON.stringify(component)} in src/izzy-ds/gallery`);
createRoot(document.getElementById('izzy-ds-state')!).render(<Gallery {...props} />);
