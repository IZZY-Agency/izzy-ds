// Test input (see README.md): every line is a labelled fixture, not real code.
import type { ReactNode } from 'react';
import { cn } from './cn';

const gap = 13;

export function Button({ pct, props }: { pct: number; props: { gap: string }; children?: ReactNode }) {
  return (
    <div>
      <i style={{ padding: 13 }} />
      <i style={{ gap }} />
      <i style={{ color: 'var(--izzy-color-text-default)' }} />
      <i style={{ inlineSize: `${pct}%` }} />
      <i style={{ padding: props.gap }} />
      <i className="p-[13px] bg-[#777] hover:text-[var(--izzy-color-text-default)]" />
      <i className={cn('rounded-[3px]')} />
    </div>
  );
}
