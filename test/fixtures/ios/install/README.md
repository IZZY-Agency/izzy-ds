# Install-step fixtures (test inputs, Plan 5 Task 10)

Six small Xcode projects, each with one iOS app target `FixtureApp` (`PRODUCT_BUNDLE_IDENTIFIER =
agency.izzy.test-input.fixture-app`, `SDKROOT = iphoneos`, `IPHONEOS_DEPLOYMENT_TARGET = 17.0`, `SWIFT_VERSION = 6.0`,
`GENERATE_INFOPLIST_FILE = YES`), a shared scheme `FixtureApp`, and two Swift files under `FixtureApp/`
(`FixtureAppApp.swift`, the `@main` entry, and `ContentView.swift`). Every file here is a test input.

| folder | what it is | why |
|---|---|---|
| `sync/` | `objectVersion = 77`, a `PBXFileSystemSynchronizedRootGroup` `FixtureApp`, no `compatibilityVersion`, a product reference without `lastKnownFileType` | the modern Xcode project; the e2e build applies the install steps to a copy of it |
| `classic/` | `objectVersion = 56`, a `PBXGroup` `FixtureApp` listing its files, sources-phase build files, `compatibilityVersion = "Xcode 14.0"` | the states file needs a file reference and a build file |
| `unsorted/` | `classic/` with the objects of `PBXBuildFile` and `PBXFileReference` out of id order | a hand-edited file: the splice keeps its order and adds at the end of the section |
| `remote-url/` | `sync/` plus a remote package `KeychainAccess` with Xcode's quoted `repositoryURL` (no hyphen), linked to the app | @bacons/xcode's writer drops those quotes; the splice must not touch that line |
| `first-target/` | `Fixture.xcodeproj` whose first target is a framework `FixtureKit`, then the app | @bacons/xcode names the project's configuration-list comment after the first target; the splice must not touch it |
| `crlf/` | `sync/` with CRLF line endings | the splice keeps the file's own line endings and final newline |

## How they were made

Written on 2026-12-15 by a throwaway Node script (not in the repository): it built each object graph by hand in
Xcode's layout (`isa` first, then keys in alphabetical order; Xcode's build settings for a new iOS app, trimmed) and
serialised it with `@bacons/xcode/json`'s `build` (1.0.0-alpha.33, a devDependency), which writes Xcode's order: sections
by isa in alphabetical order, objects sorted by id. That order was checked against a project Xcode 26.2 wrote itself.
The script then made exactly these edits to the output:

- `unsorted/`: moved the first object line of the `PBXBuildFile` and `PBXFileReference` sections to the section's end;
- `remote-url/`: put back Xcode's quotes around `repositoryURL`;
- `first-target/`: the comment `Build configuration list for PBXProject "Fixture"` (the library wrote `"FixtureKit"`);
- `crlf/`: every LF written as CRLF.

Object ids are synthetic: a two-character tag per fixture (`A1` … `F1`) and the object's role number.

Each project was then checked with Xcode 27.0 (27A266a) on a copy in a scratch folder, never here (it writes
`project.xcworkspace/xcshareddata/swiftpm/` into the project): `xcodebuild -list -project <name>.xcodeproj` exits 0 and
lists the targets, the `Debug` and `Release` configurations and the schemes, and leaves `project.pbxproj` byte for byte
unchanged. `remote-url/` resolved KeychainAccess 4.2.2 from GitHub for that check. The kit's reader and
@bacons/xcode's `parse` read each one to the same graph (`test/adapters/ios/install/plist.test.ts`).

## Who wrote them, and what judges them

None of these files was saved by Xcode itself: the library (`@bacons/xcode`'s `build`) wrote each one in Xcode's layout,
and the edits above were made by the script. A file the library and the kit's reader both accept could still share
their mistakes, so Apple's own reader is the judge of the format (review H21): on macOS, `plist.test.ts` asks `plutil`
(`-convert xml1`, `test/adapters/ios/install/plutil.ts`) about every project file in the repository and about
hand-edited inputs (a comma-less last item, a missing separator, comments in odd places), and requires the same accept
or refuse, and the same graph, as the kit's reader; `pbxproj.test.ts` requires every edited result to pass `plutil`
too. A fixture saved by Xcode itself needs Xcode's window, which no worker can drive: it is asked of the owner.
