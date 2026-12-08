# String Catalog test inputs

Test inputs for `test/adapters/ios/catalog/*.test.ts`; no app reads them.

- `App.stringsdata`: real output of Xcode 27.0's `swiftc -emit-localized-strings` for a two-line test-input Swift file
  (`String(localized: "services.title", defaultValue: "Services")` and `String(localized: "items.count \(c)")`).
  The gate tests rewrite its `source` to absolute paths, as Xcode passes them.
- `synced.xcstrings`: real output of `xcrun xcstringstool sync` on an empty catalog with that `.stringsdata` (Xcode 27.0),
  byte for byte. It shows that the source-language unit of a key extracted with a value has `state: "new"`.
- `cases.xcstrings`: written by hand in the same format, one key per `untranslated` / `staleKeys` case; the keys and
  French strings are test inputs. `xcrun xcstringstool print` (Xcode 27.0) reads it and lists all ten keys.
- `build-log.txt`: lines 38-46 of the real stdout of Xcode 27.0's (27A266a) `xcodebuild build -project Probe.xcodeproj
  -scheme App -destination 'generic/platform=iOS Simulator' -derivedDataPath "<probe space>/DD-both-empty"
  -clonedSourcePackagesDirPath … SWIFT_EMIT_LOC_STRINGS=YES CODE_SIGNING_ALLOWED=NO` on a test-input project (an app `App`
  and a framework `Kit`, each with a `Localizable.xcstrings`) in a folder whose name holds a space, 2026-12-08. The two
  `xcstringstool compile --dry-run` lines are what the catalog gate reads a catalog's owner targets from: Xcode does not
  escape the spaces, and it prints `/private/tmp` as `/tmp`.
  The machine's scratch folder above `probe space/` is replaced by `/tmp/` with one `sed`; nothing else is changed.
