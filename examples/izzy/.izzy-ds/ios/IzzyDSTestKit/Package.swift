// swift-tools-version:6.0
import Foundation
import PackageDescription

// The npm package ships this kit without Tests/, and SwiftPM refuses a target whose folder is missing: the test target
// is declared only where its folder is. After adding or removing that folder in place, SwiftPM's cached manifest may
// need a clean.
let hasTests = FileManager.default.fileExists(atPath: Context.packageDirectory + "/Tests/IzzyDSTestKitTests")

let package = Package(
    name: "IzzyDSTestKit",
    platforms: [.iOS(.v17)],
    products: [
        // Linked into the app: a debug-only state gallery opened by `-izzy-ds-gallery <component>/<state>`.
        .library(name: "IzzyDSGallery", targets: ["IzzyDSGallery"]),
        // Linked into the runner's UI tests: reads a run plan, audits each unit and writes the report.
        .library(name: "IzzyDSUITestKit", targets: ["IzzyDSUITestKit"]),
    ],
    dependencies: [
        .package(url: "https://github.com/pointfreeco/swift-snapshot-testing", exact: "1.19.7"),
    ],
    targets: [
        .target(name: "IzzyDSGallery"),
        .target(
            name: "IzzyDSUITestKit",
            dependencies: [
                .product(name: "SnapshotTesting", package: "swift-snapshot-testing"),
            ]
        ),
    ] + (hasTests ? [
        .testTarget(
            name: "IzzyDSTestKitTests",
            dependencies: ["IzzyDSGallery", "IzzyDSUITestKit"],
            resources: [.copy("Fixtures")]
        ),
    ] : [])
)
