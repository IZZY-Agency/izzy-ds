// swift-tools-version: 6.0
// test input: a copy of the tools package izzy-ds generates (Plan 5 Task 10 step 2). It has no targets; resolving it
// downloads the checksum-pinned SwiftLint binary to .build/artifacts/.
import PackageDescription

let package = Package(
    name: "IzzyDSTools",
    dependencies: [
        .package(url: "https://github.com/SimplyDanny/SwiftLintPlugins", exact: "0.65.1"),
    ]
)
