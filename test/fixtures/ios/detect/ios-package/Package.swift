// swift-tools-version: 6.0
// test input: the smallest SwiftPM package that declares iOS (izzy-ds detect)
import PackageDescription

let package = Package(
    name: "Feature",
    platforms: [.iOS(.v17)],
    products: [.library(name: "Feature", targets: ["Feature"])],
    targets: [.target(name: "Feature")]
)
