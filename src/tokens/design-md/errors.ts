// DesignMdError lives apart from files.ts so projection.ts can throw it: files.ts imports projection.ts (for
// plainNumber), and importing files.ts back would make a cycle. files.ts re-exports it under the same name.

/** DESIGN.md can't be written as the kit would: its frontmatter block is malformed, or a value can't be read back. */
export class DesignMdError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesignMdError';
  }
}
