import Foundation
import Testing
import IzzyDSSwiftCheckCore

@Suite struct ContractTests {
    @Test func responseMatchesTheContractFixtureByteForByte() throws {
        let contract = URL(fileURLWithPath: Fixtures.dir).appendingPathComponent("contract")
        var request = try decodeRequest(Data(contentsOf: contract.appendingPathComponent("request.json")))
        #expect(request.root == "/test-input/root")
        #expect(request.rules == "/test-input/rules.json")
        request.root = Fixtures.dir
        request.rules = Fixtures.rules

        let encoded = try encodeResponse(runCheck(request))
        let expected = try Data(contentsOf: contract.appendingPathComponent("response.json"))
        #expect(encoded == expected, "\(String(decoding: encoded, as: UTF8.self))")
    }
}
