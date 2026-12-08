// Test input (see README.md): registry values only, so no finding.
export const Card = ({ children }) => (
  <section style={{ padding: 'var(--izzy-space-inline-md)', color: 'var(--izzy-color-text-default)' }} className="p-4 grid-cols-[1fr_2fr] bg-(--izzy-color-surface-page)">{children}</section>
);
