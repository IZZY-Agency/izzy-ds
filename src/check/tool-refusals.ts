// A tool an adapter refuses to load is that tool's compat error, `<platform>:compat:<tool>`, beside its other compat
// errors (missing, wrong version), with its own baseline identity (W1 ruling on the guide replay's N2).

/**
 * Thrown by an adapter's toolVersions when it refuses some of its tools, each refusal belonging to that one tool (a
 * package committed to git, one that leads outside the repo): `versions` holds the versions of the rest, `refusals`
 * one message per refused tool. The check reports each refusal under `<platform>:compat:<tool>` and compares the rest;
 * any other throw (git refusing the repo, git too old for the listing, the listing failing) belongs to no single tool
 * and stays the platform's one `<platform>:compat` error.
 */
export class ToolRefusals extends Error {
  readonly versions: Readonly<Record<string, string | null>>;
  readonly refusals: ReadonlyMap<string, string>;
  constructor(versions: Record<string, string | null>, refusals: ReadonlyMap<string, string>) {
    super(`izzy-ds refuses ${[...refusals.keys()].join(', ')}`);
    this.name = 'ToolRefusals';
    this.versions = versions;
    this.refusals = refusals;
  }
}
