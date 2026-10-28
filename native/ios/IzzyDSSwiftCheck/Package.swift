// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "IzzyDSSwiftCheck",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "izzy-ds-swift-check", targets: ["izzy-ds-swift-check"]),
    ],
    dependencies: [
        .package(url: "https://github.com/swiftlang/swift-syntax", exact: "604.0.0"),
    ],
    targets: [
        .target(
            name: "IzzyDSSwiftCheckCore",
            dependencies: [
                .product(name: "SwiftSyntax", package: "swift-syntax"),
                .product(name: "SwiftParser", package: "swift-syntax"),
            ]
        ),
        .executableTarget(
            name: "izzy-ds-swift-check",
            dependencies: ["IzzyDSSwiftCheckCore"]
        ),
        .testTarget(
            name: "IzzyDSSwiftCheckCoreTests",
            // The CLI tests run the built binary, so the test target depends on it.
            dependencies: [
                "IzzyDSSwiftCheckCore",
                "izzy-ds-swift-check",
                .product(name: "SwiftSyntax", package: "swift-syntax"),
            ],
            exclude: ["Fixtures"]
        ),
    ]
)
