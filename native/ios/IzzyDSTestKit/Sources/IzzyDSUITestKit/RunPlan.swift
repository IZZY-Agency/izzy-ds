import Foundation

/// The run plan the TypeScript side writes (`.izzy-ds/cache/ios/run/plan.json`) and the runner reads.
public struct RunPlan: Codable, Sendable {
    public let version: Int
    public let bundleId: String
    public let reportPath: String
    public let snapshot: SnapshotSettings
    public let units: [RunUnit]
}

public struct SnapshotSettings: Codable, Sendable {
    public let directory: String
    public let compare: Bool
    /// `never`, `missing` or `all`.
    public let record: String
    public let precision: Float
    public let perceptualPrecision: Float
}

public struct RunUnit: Codable, Sendable {
    public let id: String
    public let component: String
    public let state: String
    public let configKey: String
    public let launchArguments: [String]
    public let expectedCanvas: String
    public let minTarget: Double
}
