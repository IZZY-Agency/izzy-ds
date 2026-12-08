// Moved to src/check/tool-paths.ts (both adapters use it; no adapter imports another). Re-exported so that code which
// still imports it from here keeps compiling.
export { reportedToAbsolute, resolveToolPath } from '../../check/tool-paths.js';
export type { Absolute, ReportedPath } from '../../check/tool-paths.js';
