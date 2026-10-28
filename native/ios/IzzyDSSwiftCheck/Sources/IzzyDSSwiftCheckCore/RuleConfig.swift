import Foundation

/// The constrained-property categories of spec §5.2.
enum Category: String, Decodable, CaseIterable {
    case spacing, size, typography, color, radius, shadow, motion
}

/// `rules.json` as written: the kit data that says which arguments are constrained.
struct RuleConfig: Decodable {
    struct ArgumentRule: Decodable {
        /// Which unlabeled arguments a rule checks. Closures are never checked.
        enum Unlabeled: String, Decodable {
            /// The first unlabeled argument.
            case first
            /// Every unlabeled argument.
            case all
            /// `.padding`'s length: the second unlabeled argument, or the only one unless it is an `Edge.Set`.
            case length
        }

        let label: String?
        let unlabeled: Unlabeled?
        let category: Category
        /// For an array-literal argument (`colors: […]`), check each element instead.
        let elements: Bool?
        /// For an array-literal argument (`stops: […]`), check each element's argument with this label.
        let elementLabel: String?
        /// Argument texts that select an overload outside the category (`.visible` is a `Visibility`).
        let ignore: [String]?
    }

    struct Constraint: Decodable {
        /// A `modifier` is called on a view or shape (`x.padding(…)`, or `padding(…)` on implicit `self`); a
        /// `call` is a type, initializer or static member (`VStack(…)`, `.rect(…)`, `Animation.easeOut(…)`).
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
    /// Parameter and memberwise-property types whose call-site arguments must not be raw (ruling R2).
    let rawParameterTypes: [String]
    /// Literal texts accepted in a category's arguments, keyed by `Category` raw value.
    let allowedLiterals: [String: [String]]
    let constrained: [Constraint]
}

/// What an argument or declaration is checked against.
struct ValueContext {
    /// Identifies the context in the name-resolution cache.
    let key: String
    let literals: Set<String>
    /// Colour arguments skip an expression rooted in a call to a non-raw capitalised type (acceptance rule 5).
    let skipsShapeRoots: Bool
    /// Length positions accept `EdgeInsets(…)` / `.init(…)` whose every argument is accepted.
    let acceptsInsets: Bool
}

/// `rules.json`, loaded, validated and indexed by callee name.
struct Rules {
    let rawTypes: Set<String>
    let rawParameterTypes: Set<String>
    private let literals: [Category: Set<String>]
    private let declarationLiterals: Set<String>
    private let argumentsByName: [String: [(kind: RuleConfig.Constraint.Kind, rule: RuleConfig.ArgumentRule)]]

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
        var argumentsByName: [String: [(kind: RuleConfig.Constraint.Kind, rule: RuleConfig.ArgumentRule)]] = [:]
        for constraint in config.constrained {
            for argument in constraint.arguments where (argument.label == nil) == (argument.unlabeled == nil) {
                throw CheckError("malformed rules.json: an argument of \(constraint.names) needs exactly one of label and unlabeled")
            }
            for name in constraint.names {
                let key = name.hasPrefix(".") ? String(name.dropFirst()) : name
                argumentsByName[key, default: []] += constraint.arguments.map { (constraint.kind, $0) }
            }
        }
        self.rawTypes = Set(config.rawTypes)
        self.rawParameterTypes = Set(config.rawParameterTypes)
        self.literals = literals
        self.declarationLiterals = literals.values.reduce(into: Set()) { $0.formUnion($1) }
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

    /// The constrained arguments of a call whose callee is named `name` and has one of `kinds`.
    func arguments(for name: String, kinds: Set<RuleConfig.Constraint.Kind>) -> [RuleConfig.ArgumentRule] {
        (argumentsByName[name] ?? []).filter { kinds.contains($0.kind) }.map(\.rule)
    }

    /// Whether a `call`-kind callee has its own colour arguments (gradients, `Gradient.Stop`), so a colour
    /// position holding it can leave them to that rule.
    func checksOwnColors(_ name: String) -> Bool {
        (argumentsByName[name] ?? []).contains { $0.kind == .call && $0.rule.category == .color }
    }

    func context(for category: Category) -> ValueContext {
        ValueContext(key: category.rawValue, literals: literals[category] ?? [], skipsShapeRoots: category == .color,
                     acceptsInsets: category == .spacing)
    }

    /// Declarations take any category's literals: the annotation's type already rules out the others.
    func declarationContext(type: String?) -> ValueContext {
        let acceptsInsets = type == nil || type == "EdgeInsets"
        return ValueContext(key: "declaration:\(acceptsInsets)", literals: declarationLiterals, skipsShapeRoots: false,
                            acceptsInsets: acceptsInsets)
    }

    var colorContext: ValueContext { context(for: .color) }
}
