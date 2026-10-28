import Foundation
import Testing
import IzzyDSSwiftCheckCore

/// A class in the test image, to find the test bundle (`Bundle.allBundles` doesn't list it under Swift Testing).
private final class TestBundleToken {}

/// Runs the built `izzy-ds-swift-check` binary, which sits next to the test bundle.
private struct CLIRun {
    let status: Int32
    let stdout: Data
    let stderr: String

    init(_ arguments: [String], stdin: Data = Data()) throws {
        let bundle = Bundle(for: TestBundleToken.self)
        try #require(bundle.bundlePath.hasSuffix(".xctest"), "test bundle not found: \(bundle.bundlePath)")
        let process = Process()
        process.executableURL = bundle.bundleURL.deletingLastPathComponent().appendingPathComponent("izzy-ds-swift-check")
        process.arguments = arguments
        let input = Pipe(), output = Pipe(), error = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = error
        try process.run()
        input.fileHandleForWriting.write(stdin)
        try input.fileHandleForWriting.close()
        stdout = output.fileHandleForReading.readDataToEndOfFile()
        stderr = String(decoding: error.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        process.waitUntilExit()
        status = process.terminationStatus
    }
}

@Suite struct CLITests {
    private func request(_ files: [String] = ["PaddingLiteral.swift"]) throws -> Data {
        try JSONEncoder().encode(CheckRequest(
            version: 1, root: Fixtures.dir, files: files, contextFiles: files,
            registry: Fixtures.registry, rules: Fixtures.rules
        ))
    }

    @Test func versionPrintsTheProtocolVersion() throws {
        let run = try CLIRun(["--version"])
        #expect(run.status == 0)
        #expect(String(decoding: run.stdout, as: UTF8.self) == "1\n")
    }

    @Test func checkReadsTheRequestFromStdin() throws {
        let run = try CLIRun(["check", "--request", "-"], stdin: request())
        #expect(run.status == 0)
        #expect(run.stderr == "")
        let response = try JSONDecoder().decode(CheckResponse.self, from: run.stdout)
        #expect(response.findings.map { RuleLine($0.rule, $0.line) } == [
            RuleLine("ios/registry-only", 7),
            RuleLine("ios/registry-only", 11),
        ])
    }

    @Test func checkReadsTheRequestFromAnAbsolutePath() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("izzy-ds-swift-check-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let path = dir.appendingPathComponent("request.json")
        try request().write(to: path)

        let run = try CLIRun(["check", "--request", path.path])
        #expect(run.status == 0)
        #expect(try JSONDecoder().decode(CheckResponse.self, from: run.stdout).findings.count == 2)
    }

    @Test func malformedRequestWritesOneStderrLineAndExitsTwo() throws {
        let run = try CLIRun(["check", "--request", "-"], stdin: Data("{".utf8))
        #expect(run.status == 2)
        #expect(run.stdout.isEmpty)
        #expect(run.stderr.hasSuffix("\n"))
        #expect(run.stderr.dropLast().contains("\n") == false)
        #expect(run.stderr.contains("malformed request"))
    }

    @Test func unreadableFilesExitTwo() throws {
        let missingRequest = try CLIRun(["check", "--request", "/test-input/missing/request.json"])
        #expect(missingRequest.status == 2)
        #expect(missingRequest.stderr.split(separator: "\n").count == 1)

        let missingSource = try CLIRun(["check", "--request", "-"], stdin: request(["Missing.swift"]))
        #expect(missingSource.status == 2)
        #expect(missingSource.stdout.isEmpty)
        #expect(missingSource.stderr.split(separator: "\n").count == 1)
    }

    @Test(arguments: [[String](), ["check"], ["check", "--request"], ["lint"]])
    func usageErrorsExitTwo(arguments: [String]) throws {
        let run = try CLIRun(arguments)
        #expect(run.status == 2)
        #expect(run.stderr.split(separator: "\n").count == 1)
    }
}
