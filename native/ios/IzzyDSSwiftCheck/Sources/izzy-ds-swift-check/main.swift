import Foundation
import IzzyDSSwiftCheckCore

// izzy-ds-swift-check: the iOS adapter's syntax-tree checker. Subcommands: `check` (Task 3);
// `scan` and `entry` come with Tasks 9 and 10, and `registry` with Task 10's review L02. Every error is one stderr line and exit code 2.

let usage = "usage: izzy-ds-swift-check --version | check --request <absolute path | -> | scan --request <absolute path | -> | entry --request <absolute path | -> | registry --request <absolute path | ->"

func fail(_ message: String) -> Never {
    let line = message.split(whereSeparator: \.isNewline).joined(separator: " ")
    FileHandle.standardError.write(Data("izzy-ds-swift-check: \(line)\n".utf8))
    exit(2)
}

/// `--request <absolute path>` reads a file; `--request -` reads stdin to its end.
func readRequest(_ arguments: ArraySlice<String>) -> Data {
    guard arguments.count == 2, arguments.first == "--request", let source = arguments.last else { fail(usage) }
    if source == "-" { return FileHandle.standardInput.readDataToEndOfFile() }
    guard source.hasPrefix("/") else { fail("--request needs an absolute path or -") }
    do {
        return try Data(contentsOf: URL(fileURLWithPath: source))
    } catch {
        fail("can't read request \(source): \(error.localizedDescription)")
    }
}

let arguments = CommandLine.arguments.dropFirst()
switch arguments.first {
case "--version" where arguments.count == 1:
    print(protocolVersion)
case "check":
    let request = readRequest(arguments.dropFirst())
    do {
        FileHandle.standardOutput.write(try runCheck(requestData: request))
    } catch let error as CheckError {
        fail(error.message)
    } catch {
        fail(error.localizedDescription)
    }
case "scan":
    let request = readRequest(arguments.dropFirst())
    do {
        FileHandle.standardOutput.write(try runScan(requestData: request))
    } catch let error as CheckError {
        fail(error.message)
    } catch {
        fail(error.localizedDescription)
    }
case "entry":
    let request = readRequest(arguments.dropFirst())
    do {
        FileHandle.standardOutput.write(try runEntry(requestData: request))
    } catch let error as CheckError {
        fail(error.message)
    } catch {
        fail(error.localizedDescription)
    }
case "registry":
    let request = readRequest(arguments.dropFirst())
    do {
        FileHandle.standardOutput.write(try runRegistry(requestData: request))
    } catch let error as CheckError {
        fail(error.message)
    } catch {
        fail(error.localizedDescription)
    }
default:
    fail(usage)
}
