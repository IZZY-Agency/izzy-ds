// The one error the iOS install steps throw (Plan 5 Task 10). Plan 3 surfaces it to the developer, so its message names
// the file and says what to do by hand. `reason` is the message without the file, for callers that add their advice.
export class IosInstallError extends Error {
  readonly file?: string;
  readonly reason: string;

  constructor(file: string | undefined, message: string) {
    super(file === undefined ? message : `${file}: ${message}`);
    this.name = 'IosInstallError';
    this.reason = message;
    if (file !== undefined) this.file = file;
  }
}
