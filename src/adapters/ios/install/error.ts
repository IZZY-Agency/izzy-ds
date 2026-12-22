// The one error the iOS install steps throw (Plan 5 Task 10). Plan 3 surfaces it to the developer, so its message names
// the file and says what to do by hand. `reason` is the message without the file, for callers that add their advice.
// One that an option of platforms.ios.options settles names it (`option`) and is worded for a first setup too, where
// there is no config to edit yet (issue #143): `firstSetup`, and `firstSetupReason` without the file.
import { worded, type OptionRefusal, type RefusedOption, type Wording } from '../../../core/option-refusal.js';

export class IosInstallError extends Error implements OptionRefusal {
  readonly file?: string;
  readonly reason: string;
  readonly firstSetupReason: string;
  readonly firstSetup: string;
  readonly option?: RefusedOption;

  constructor(file: string | undefined, message: string | Wording, option?: RefusedOption) {
    const text = worded(message);
    const at = (m: string) => (file === undefined ? m : `${file}: ${m}`);
    super(at(text.onDisk));
    this.name = 'IosInstallError';
    this.reason = text.onDisk;
    this.firstSetupReason = text.firstSetup;
    this.firstSetup = at(text.firstSetup);
    if (file !== undefined) this.file = file;
    if (option !== undefined) this.option = option;
  }
}
