// Test input for izzy-ds tests (Plan 4 Task 22): the class helpers' string arguments. Not a real component.
import classnames from 'classnames';
import { cva } from 'class-variance-authority';
import { tv } from 'tailwind-variants';
import { twJoin, twMerge } from 'tailwind-merge';

const button = cva('p-inline-md', { variants: { size: { round: 'rounded-full' } } });
const card = tv({ base: 'p-inline-md', slots: { media: 'p-px' }, variants: { tone: { raised: { media: 'border' } } } });
const sx = (...xs: string[]) => xs.join(' ');

export function Helpers({ on }: { on: boolean }) {
  return (
    <div>
      <p className={twJoin('leading-none', on ? 'duration-150' : 'p-inline-md')} />
      <p className={twMerge(['ring', { 'p-px': on }])} />
      <p className={classnames({ 'rounded-full': on })} />
      <p className={sx('container')} />
      <p className={button({ size: 'round' })} />
      <p className={card().media()} />
    </div>
  );
}
