# Adoption-scan test inputs

Test inputs for `test/adapters/ios/scan.test.ts` and `scan.e2e.test.ts` (Plan 5 Task 9). No app is built from them.

- `App/Assets.xcassets`: colour sets in the shapes Xcode writes. The keys (`colors`, `idiom`, `appearances` with
  `luminosity`/`contrast`, `color-space`, `components`, `locale`, `properties.provides-namespace`) and the folder
  layout are the ones the token output writes (`src/adapters/ios/tokens/values.ts`, `formats.ts`) and Apple's Asset
  Catalog Format Reference (Named Color Type) describes. How each component form is read was measured on Xcode 27.0
  (27A266a) by compiling such sets with `actool` and reading the `.car` back with `assetutil --info`:
  - a string with a dot (`"0.500"`) is 0-1; a string of digits (`"168"`, and `"1"`, which is 1/255) or `"0xA8"` /
    `"0X23"` is 0-255; a JSON number (`0.5`, `255`) is 0-1 as written, unclamped;
  - a set without `color-space` compiles as Display P3; `extended-srgb` stays extended sRGB.
  Each set here is one case: `Brand/Accent` (namespace, hex form, dark and high-contrast variants), `Brand/Deep/Ink`
  (a folder without a namespace, 0-255 form), `Glass` (alpha 0.5), `Faint` (alpha `"1"`), `P3Grey` / `P3Red` (Display
  P3 inside and outside sRGB), `NoSpace`, `Extended`, `System` (a system-colour reference), `PhoneOnly` (idiom
  `iphone` only), `Wide` (`"256"`), `Numbers` (JSON number 255), `Themed` (a light-appearance entry), `Localised`
  (a `locale` entry) and `Broken` (not JSON).
- `App/App.xcodeproj/project.pbxproj` and `Tools/My Tool.xcodeproj/project.pbxproj`: copies of
  `test/fixtures/ios/detect/ios-app/ios/App.xcodeproj/project.pbxproj`. `xcshareddata/xcschemes/*.xcscheme` files and
  `contents.xcworkspacedata` are minimal: the scan lists them by path only.
- `App/*.swift`, `App/Legacy/CardView.swift`: the Swift literals the checker's `scan` reads; `App/Écran Test.swift`
  (written with a precomposed `É`) is a name with a space and a non-ASCII letter; `App/Legacy/Latin1.swift` is saved
  as Latin-1 (the byte 0xE9), so it is not valid UTF-8 and the checker answers it with `error`.
- `App/Localizable.xcstrings`, `App/Legacy/en.lproj/Localizable.strings`, `.swiftlint.yml`: listed in the markdown or
  in `unsupported`.

`../scan-recorded/checker-scan.json` is the real checker's `scan` answer for the four Swift files above (built from
this branch with `swift build -c release`, run with `scan --request -`), keys and values unchanged, non-ASCII escaped.
Excluded folders (`.build`, `DerivedData`, `Pods`, `node_modules`, `.izzy-ds`), a linked folder, a file over 16 MiB and
1203 generated files are made by the tests in their temp copies, because `.gitignore` keeps some of them out of git.
