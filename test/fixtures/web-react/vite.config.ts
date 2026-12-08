// Test input (Plan 4 Task 13; README.md): the fixture project's own Vite config. Storybook's Vitest run extends it, which is
// where the React plugin comes from.
import react from '@vitejs/plugin-react';

export default { plugins: [react()] };
