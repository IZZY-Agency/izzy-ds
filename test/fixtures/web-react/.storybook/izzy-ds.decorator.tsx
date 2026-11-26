// izzy-ds: puts a story in the brand, appearance, direction and language its globals name (the same four globals the rendered
// stage's URLs and Storybook's Vitest run set). Add it to `decorators` in .storybook/preview.
import type { ComponentType } from 'react';
import { applyIzzyDsGlobals } from 'izzy-ds/web/storybook';

export default function izzyDsDecorator(Story: ComponentType, context: { globals: Record<string, unknown> }) {
  applyIzzyDsGlobals(context.globals);
  return <Story />;
}
