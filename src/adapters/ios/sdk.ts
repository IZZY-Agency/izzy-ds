// The one rule for "this Xcode build setting builds for iOS" (review H15), shared by detection (detect.ts) and the
// install steps (install/steps.ts): `SDKROOT` is `iphoneos` or `iphonesimulator`, or `auto` (Xcode 27's Multiplatform
// template) with `iphoneos` or `iphonesimulator` among the space-separated `SUPPORTED_PLATFORMS`. The install steps
// apply it to a target's effective Debug settings (the target's, else the project's); detection to a file's settings.
const IOS_SDKS: ReadonlySet<string> = new Set(['iphoneos', 'iphonesimulator']);

export function isIosSdk(sdkroot: string | undefined, supportedPlatforms: string | undefined): boolean {
  const sdk = sdkroot?.trim();
  if (sdk === undefined) return false;
  if (IOS_SDKS.has(sdk)) return true;
  return sdk === 'auto' && (supportedPlatforms ?? '').split(/\s+/).some((p) => IOS_SDKS.has(p));
}
