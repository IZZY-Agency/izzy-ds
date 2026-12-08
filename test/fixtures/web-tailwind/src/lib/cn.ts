// Test input for izzy-ds tests (Plan 4 Task 22): a class helper, as projects write one.
export const cn = (...classes: (string | false | null | undefined)[]): string => classes.filter(Boolean).join(' ');
