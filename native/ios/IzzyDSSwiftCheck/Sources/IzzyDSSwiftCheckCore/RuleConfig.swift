import Foundation
import SwiftSyntax

/// The fields of `UIEdgeInsets` and `NSDirectionalEdgeInsets`.
private let insetFields: Set<String> = ["top", "left", "bottom", "right", "leading", "trailing"]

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
        /// For a `CGSize(width:height:)` / `.init(…)` argument, judge these labelled components instead
        /// (`RectangleCornerInsets`).
        let components: [String]?
        /// The argument's type has enum-like values (`Edge.Corner.Style`): an implicit member such as `.concentric`
        /// or `.fixed(…)` passes, and a call's own numbers are checked by its own rule.
        let enumLike: Bool?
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

    /// UIKit properties whose assigned value is constrained like a modifier argument (H1): `layer.cornerRadius = …`.
    struct AssignmentRule: Decodable {
        let names: [String]
        let category: Category
    }

    let version: Int
    let assignments: [AssignmentRule]
    /// Types whose `let`/`var` declarations the declaration rule checks. Calls rooted in any other
    /// capitalised type (shapes, views) are skipped in colour arguments.
    let rawTypes: [String]
    /// Parameter and memberwise-property types whose call-site arguments must not be raw (ruling R2).
    /// `ShapeStyle` stands for `some ShapeStyle`, `AnyShapeStyle` and `ShapeStyle`-constrained generics (F10).
    let rawParameterTypes: [String]
    /// The literals a `Color`/`UIColor` value (a declaration or parameter of that type) may take: `.clear`
    /// in all its forms. Hierarchical styles and materials are `ShapeStyle`s, allowed only in ShapeStyle
    /// positions (ruling F6).
    let colorValueLiterals: [String]
    /// Implicit members that name a raw colour or font (SwiftUI colours, UIKit system colours, `Font` text
    /// styles, `.system(…)`/`.custom(…)`), for arguments whose parameter type isn't known (ruling R6).
    let rawImplicitMembers: [String]
    /// Literal texts accepted in a category's arguments, keyed by `Category` raw value.
    let allowedLiterals: [String: [String]]
    let constrained: [Constraint]
}

/// What an argument or declaration is checked against.
struct ValueContext {
    /// Identifies the context in the name-resolution cache.
    var key: String
    let literals: Set<String>
    /// Colour arguments skip an expression rooted in a call to a non-raw capitalised type (acceptance rule 5).
    let skipsShapeRoots: Bool
    /// Length positions accept `EdgeInsets(…)` / `.init(…)` whose every argument is accepted.
    let acceptsInsets: Bool
    /// Numeric positions accept zero in any form (R3). Colour positions don't, so `Color(white: 0)` stays raw (G10).
    let acceptsZero: Bool
    /// A length, size, radius or duration position, where a call with an accepted result is accepted (K4).
    var numeric: Bool = false
    /// The types an implicit member in this position is looked up on, so `.cardTitle(compact:)` in a font
    /// position is judged by `static func cardTitle` in `extension Font` (L6).
    var implicitOwners: Set<String> = []
    /// A position that holds a colour, where a token-only chain on a colour is one too (R4, R6).
    var acceptsColorChains: Bool = false
    /// The labels of a `CGSize` / `CGPoint` / `.init` the position takes, each judged on its own.
    var components: Set<String> = []

    func judging(components: [String]) -> ValueContext {
        var context = self
        context.key += ":" + components.joined(separator: ",")
        context.components = Set(components)
        return context
    }
}

/// The types an implicit member in a category's position is looked up on (L6): `.foregroundStyle(.status(on))`
/// on `ShapeStyle`, `.font(.cardTitle(…))` on `Font`, `.padding(.gap(c))` on `CGFloat`.
private let implicitOwnersByCategory: [Category: Set<String>] = [
    .spacing: ["CGFloat", "Double", "EdgeInsets"],
    .size: ["CGFloat", "Double"],
    .radius: ["CGFloat", "Double"],
    .motion: ["Double", "TimeInterval", "Animation"],
    .typography: ["Font", "UIFont"],
    .color: ["Color", "UIColor", "ShapeStyle"],
    .shadow: ["Color", "UIColor", "CGFloat"],
]

/// `rules.json`, loaded, validated and indexed by callee name.
struct Rules {
    let rawTypes: Set<String>
    let rawParameterTypes: Set<String>
    let colorValueLiterals: Set<String>
    let rawImplicitMembers: Set<String>
    private let literals: [Category: Set<String>]
    private let declarationLiterals: Set<String>
    private let argumentsByName: [String: [(kind: RuleConfig.Constraint.Kind, rule: RuleConfig.ArgumentRule)]]
    private let assignmentCategories: [String: Category]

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
        self.colorValueLiterals = Set(config.colorValueLiterals)
        self.rawImplicitMembers = Set(config.rawImplicitMembers)
        self.literals = literals
        self.declarationLiterals = literals.values.reduce(into: Set()) { $0.formUnion($1) }
        self.argumentsByName = argumentsByName
        var assignmentCategories: [String: Category] = [:]
        for rule in config.assignments { for name in rule.names { assignmentCategories[name] = rule.category } }
        self.assignmentCategories = assignmentCategories
    }

    /// The category of a UIKit property whose assigned value is constrained, by the property's name.
    func assignmentCategory(for name: String) -> Category? {
        assignmentCategories[name]
    }

    /// The category of an assignment target: the constrained property itself (`layer.cornerRadius`), or a
    /// field of one (`contentInset.bottom`, `layoutMargins.left`; J10).
    func assignmentCategory(forTarget target: ExprSyntax) -> Category? {
        guard let chain = nameChain(target), let last = chain.last else { return nil }
        if let category = assignmentCategories[last] { return category }
        guard chain.count >= 2, insetFields.contains(last) else { return nil }
        return assignmentCategories[chain[chain.count - 2]]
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

    func context(for category: Category, label: String? = nil) -> ValueContext {
        // `shadow(color:)` is a colour position among the shadow's numbers, so it has its own cache key.
        let shadowColor = category == .shadow && label == "color"
        return ValueContext(key: shadowColor ? "shadow:color" : category.rawValue, literals: literals[category] ?? [],
                            skipsShapeRoots: category == .color,
                            acceptsInsets: category == .spacing, acceptsZero: category != .color,
                            numeric: [.spacing, .size, .radius, .motion].contains(category),
                            implicitOwners: implicitOwnersByCategory[category] ?? [],
                            acceptsColorChains: category == .color || shadowColor)
    }

    /// A declaration of a colour type takes `nil` and the colour-value literals (F6). Any other declaration
    /// takes every category's literals: its annotated type already rules out the others.
    func declarationContext(type: String?) -> ValueContext {
        // The declared type is where an implicit member is looked up (L6), so it is part of the key.
        let owners: Set<String> = type.map { [$0] } ?? []
        if type == "Color" || type == "UIColor" {
            return ValueContext(key: "declaration:color:\(type ?? "")", literals: colorValueLiterals.union(["nil"]), skipsShapeRoots: false,
                                acceptsInsets: false, acceptsZero: false, implicitOwners: owners, acceptsColorChains: true)
        }
        let acceptsInsets = type == nil || type == "EdgeInsets"
        let numeric = ["CGFloat", "Double", "Float"].contains(type ?? "")
        return ValueContext(key: "declaration:\(acceptsInsets):\(numeric):\(type ?? "")", literals: declarationLiterals,
                            skipsShapeRoots: false, acceptsInsets: acceptsInsets, acceptsZero: true, numeric: numeric,
                            implicitOwners: owners)
    }

    /// The implicit members a parameter or property of `type` may take, or nil when implicit members of that
    /// type aren't raw values (numbers and insets; their raw forms are literals and constructors).
    func implicitMembersAllowed(forParameter type: String) -> Set<String>? {
        switch type {
        case "Color", "UIColor": colorValueLiterals.filter { $0.hasPrefix(".") }
        case "ShapeStyle": literals[.color] ?? []
        case "Font", "UIFont": []
        default: nil
        }
    }

    var colorContext: ValueContext { context(for: .color) }
}
