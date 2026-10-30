// Test input for test/adapters/web/eslint-run.slow.test.ts (Plan 4 Task 6); README.md lists what it holds.
export function Logo() {
  return <img src="logo.svg" />;
}

export function SaveButton() {
  return <button>Save</button>;
}

export const Divider = () => {
  // eslint-disable-next-line jsx-a11y-x/alt-text -- decorative, test input
  return <img src="divider.svg" />;
};

export function logStartup(): void {
  console.log('test input');
}

export default function () {
  return <img src="hero.svg" />;
}
