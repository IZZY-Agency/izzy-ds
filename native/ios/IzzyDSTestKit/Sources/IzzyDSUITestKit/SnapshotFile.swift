import Foundation

/// One part of a snapshot path: every UTF-8 byte outside `A-Z a-z 0-9 _ , -` becomes `%` and two upper-case
/// hex digits. One-to-one, ordinary names stay readable, and no part can be `.`, `..`, or hold a `/`.
/// Task 8 computes the same in TypeScript; it is not `encodeURIComponent`, which leaves `. ! ~ * ' ( )` alone.
public func snapshotPathComponent(_ name: String) -> String {
    var out = ""
    for byte in name.utf8 {
        switch byte {
        case UInt8(ascii: "A")...UInt8(ascii: "Z"), UInt8(ascii: "a")...UInt8(ascii: "z"), UInt8(ascii: "0")...UInt8(ascii: "9"),
             UInt8(ascii: "_"), UInt8(ascii: ","), UInt8(ascii: "-"):
            out.unicodeScalars.append(Unicode.Scalar(byte))
        default:
            out += String(format: "%%%02X", byte)
        }
    }
    return out
}

/// `<component>/<state>.<configKey>.png`, each part encoded by `snapshotPathComponent`.
public func snapshotRelativePath(component: String, state: String, configKey: String) -> String {
    "\(snapshotPathComponent(component))/\(snapshotPathComponent(state)).\(snapshotPathComponent(configKey)).png"
}

/// The unit's reference image: `<snapshot.directory>/<relative path>`.
public func snapshotPath(directory: String, unit: RunUnit) -> String {
    (directory as NSString).appendingPathComponent(snapshotRelativePath(component: unit.component, state: unit.state, configKey: unit.configKey))
}

/// Where a unit's actual image is kept when its snapshot has an issue:
/// `<directory of reportPath>/failed-snapshots/<relative path>`, beside the report Task 8 reads.
public func failedSnapshotPath(reportPath: String, unit: RunUnit) -> String {
    let runDir = (reportPath as NSString).deletingLastPathComponent
    return ((runDir as NSString).appendingPathComponent("failed-snapshots") as NSString)
        .appendingPathComponent(snapshotRelativePath(component: unit.component, state: unit.state, configKey: unit.configKey))
}
