import Foundation
import Testing
import IzzyDSSwiftCheckCore

@Suite struct RequestTests {
    private func requestJSON(files: [String] = ["PaddingLiteral.swift"], version: Int = 1) throws -> Data {
        try JSONEncoder().encode(CheckRequest(
            version: version,
            root: Fixtures.dir,
            files: files,
            contextFiles: files,
            registry: Fixtures.registry,
            rules: Fixtures.rules
        ))
    }

    @Test func validRequestDataRoundTrips() throws {
        let output = try runCheck(requestData: requestJSON())
        let response = try JSONDecoder().decode(CheckResponse.self, from: output)
        #expect(response.version == 1)
        #expect(response.findings.count == 2)
    }

    @Test(arguments: [
        "{",
        "[]",
        #"{"version": 1}"#,
    ])
    func malformedRequestThrowsAOneLineError(json: String) throws {
        let error = try #require(throws: CheckError.self) { try runCheck(requestData: Data(json.utf8)) }
        #expect(error.message.hasPrefix("malformed request"))
        #expect(!error.message.contains("\n"))
    }

    @Test func unsupportedVersionIsMalformed() throws {
        let error = try #require(throws: CheckError.self) { try runCheck(requestData: requestJSON(version: 2)) }
        #expect(error.message == "malformed request: version 2 isn't supported (expected 1)")
    }

    @Test func unreadableSourceFileThrowsAOneLineError() throws {
        let error = try #require(throws: CheckError.self) {
            try runCheck(requestData: requestJSON(files: ["Missing.swift"]))
        }
        #expect(error.message.hasPrefix("can't read Missing.swift"))
        #expect(!error.message.contains("\n"))
    }
}
