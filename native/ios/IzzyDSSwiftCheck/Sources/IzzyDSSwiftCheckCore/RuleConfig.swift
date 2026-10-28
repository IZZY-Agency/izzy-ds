import Foundation

/// The constrained-property categories of spec §5.2.
enum Category: String, Decodable, CaseIterable {
    case spacing, size, typography, color, radius, shadow, motion
}

/// `rules.json` as written: the kit data that says which arguments are constrained.
struct RuleConfig: Decodable {
    struct ArgumentRule: Decodable {
        /// Which unlabeled argument a rule checks.
        enum Unlabeled: String, Decodable {
            /// The first unlabeled argument, unless it is a closure.
            case first
            /// `.padding`'s length: the second unlabeled argument, or the only one unless it is an `Edge.Set`.
            case length
        }

        let label: String?
        let unlabeled: Unlabeled?
        let category: Category
    }

    struct Constraint: Decodable {
        enum Kind: String, Decodable { case modifier, call }

        let kind: Kind
        /// Callee names. A leading `.` (`.rect`) marks a static member and is ignored for matching.
        let names: [String]
        let arguments: [ArgumentRule]
    }

    let version: Int
    /// Types whose `let`/`var` declarations the declaration rule checks. Calls rooted in any other
    /// capitalised type (shapes, views) are skipped in colour arguments.
    let rawTypes: [String]
    /// Literal texts accepted in a category's arguments, keyed by `Category` raw value.
    let allowedLiterals: [String: [String]]
    let constrained: [Constraint]
}

/// What an argument or declaration is checked against.
struct ValueContext {
    let literals: Set<String>
    /// Colour arguments skip an expression rooted in a call to a non-raw capitalised type (acceptance rule 5).
    let skipsShapeRoots: Bool
}

/// `rules.json`, loaded, validated and indexed by callee name.
struct Rules {
    let rawTypes: Set<String>
    /// Declarations take any category's literals: the annotation's type already rules out the others.
    let declarationContext: ValueContext
    private let literals: [Category: Set<String>]
    private let argumentsByName: [String: [RuleConfig.ArgumentRule]]

    init(_ config: RuleConfig) throws {
        guard config.version == 1 else {
            throw CheckError("malformed rules.json: version \(config.version) isn't supported (expected 1)")
        }
        var literals: [Category: Set<String>] = [:]
        for (key, values) in config.allowedLiterals {
            guard let category = Category(rawValue: key) else {
                throw CheckError("malformed rules.json: unknown category \"\(key)\" in allowedLiterals")
            }
            literals[category] = Set(values)
        }
        var argumentsByName: [String: [RuleConfig.ArgumentRule]] = [:]
        for constraint in config.constrained {
            for argument in constraint.arguments where (argument.label == nil) == (argument.unlabeled == nil) {
                throw CheckError("malformed rules.json: an argument of \(constraint.names) needs exactly one of label and unlabeled")
            }
            for name in constraint.names {
                let key = name.hasPrefix(".") ? String(name.dropFirst()) : name
                argumentsByName[key, default: []] += constraint.arguments
            }
        }
        self.rawTypes = Set(config.rawTypes)
        self.declarationContext = ValueContext(literals: literals.values.reduce(into: Set()) { $0.formUnion($1) }, skipsShapeRoots: false)
        self.literals = literals
        self.argumentsByName = argumentsByName
    }

    static func load(path: String) throws -> Rules {
        let data: Data
        do {
            data = try Data(contentsOf: URL(fileURLWithPath: path))
        } catch {
            throw CheckError("can't read rules \(path): \(error.localizedDescription)")
        }
        do {
            return try Rules(JSONDecoder().decode(RuleConfig.self, from: data))
        } catch let error as DecodingError {
            throw CheckError("malformed rules.json: \(describe(error))")
        }
    }

    /// The constrained arguments of a call whose callee is named `name`, if any.
    func arguments(for name: String) -> [RuleConfig.ArgumentRule]? {
        argumentsByName[name]
    }

    func context(for category: Category) -> ValueContext {
        ValueContext(literals: literals[category] ?? [], skipsShapeRoots: category == .color)
    }
}
