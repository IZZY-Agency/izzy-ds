// Test input for izzy-ds tests (Plan 4 Task 22): each line's classes are a labelled case in README.md. Not a real component.
import { cn } from '../lib/cn';

export function Card({ on }: { on: boolean }) {
  return (
    <div>
      <div className="rounded-full border p-px leading-none duration-150 transition" />
      <p className="p-inline-md bg-action-primary text-text-default rounded-control shadow-raised md:p-inline-md max-w-inline-md" />
      <span className={cn('md:p-px', on && 'hover:p-px', 'dark:p-px', '[&>*]:p-px')} />
      <i className="p-[13px] text-[13px]/[20px]" />
      <b className="card my-pad" />
      <u className="ring" />
      <s className="max-w-3xl container @md:max-w-3xl" />
      <a className="bg-action-primary/50" />
      {/* stylelint-disable-next-line izzy-ds/tailwind-utility-value -- test input */}
      <q className="p-px" />
    </div>
  );
}
