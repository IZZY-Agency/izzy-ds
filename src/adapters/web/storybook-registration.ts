// PR #29 review F06: the one place that says how a project registers the kit's Storybook decorator, which `init` copies
// beside the project's preview but can't add to it safely. The setup plan names it as a next step; the rendered suite names
// it when a story's page isn't in the brand, appearance, direction and language its unit asked for. Browser-free and
// Node-free: plain text only.

/** The kit's decorator file name, in the project's Storybook config folder. */
export const DECORATOR_FILE = 'izzy-ds.decorator.tsx';

/** What to add to the project's Storybook preview so every story gets the izzy-ds globals. */
export function decoratorRegistration(configDir: string): string {
  return (
    `register the izzy-ds decorator in ${configDir}/preview (.ts, .tsx, .js or .jsx): add \`import izzyDsDecorator from './izzy-ds.decorator';\` ` +
    `and add izzyDsDecorator to its \`decorators\` array (\`decorators: [izzyDsDecorator, …]\`), so each story's page takes the brand, ` +
    'appearance, direction and language its izzy-ds globals name (izzyBrand, izzyTheme, izzyDir, locale)'
  );
}
