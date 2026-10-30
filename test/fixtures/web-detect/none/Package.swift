// swift-tools-version:5.9
// Test input for test/adapters/web/adapter.test.ts (Plan 4 Task 16): a folder that is a Swift package and no web
// project, so the web adapter's detect gives false. Not a real package.
import PackageDescription

let package = Package(name: "TestInput")
