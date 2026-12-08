# String Catalog test inputs

Test inputs for `test/adapters/ios/catalog/*.test.ts`; no app reads them.

- `App.stringsdata`: real output of Xcode 27.0's `swiftc -emit-localized-strings` for a two-line test-input Swift file
  (`String(localized: "services.title", defaultValue: "Services")` and `String(localized: "items.count \(c)")`).
  The gate tests rewrite its `source` to absolute paths, as Xcode passes them.
- `synced.xcstrings`: real output of `xcrun xcstringstool sync` on an empty catalog with that `.stringsdata` (Xcode 27.0),
  byte for byte. It shows that the source-language unit of a key extracted with a value has `state: "new"`.
- `cases.xcstrings`: written by hand in the same format, one key per `untranslated` / `staleKeys` case; the keys and
  French strings are test inputs. `xcrun xcstringstool print` (Xcode 27.0) reads it and lists all ten keys.
