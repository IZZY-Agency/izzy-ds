import XCTest

/// A container the app marks as a control's target: an element whose identifier starts with `ds.control.`.
public struct MarkedContainer: Sendable, Equatable {
    public let identifier: String
    public let frame: CGRect
    public let isEnabled: Bool
    /// How many text-entry elements (`textEntryTypes`) lie anywhere inside it.
    public let textEntries: Int

    public init(identifier: String, frame: CGRect, isEnabled: Bool, textEntries: Int) {
        self.identifier = identifier
        self.frame = frame
        self.isEnabled = isEnabled
        self.textEntries = textEntries
    }
}

/// One element of `app.snapshot()`'s tree. A snapshot carries no accessibility traits
/// (`XCUIElementAttributes.h`), so button-trait elements are known by the `.button` type XCUITest reports.
public struct ElementInfo: Sendable, Equatable {
    public let elementType: XCUIElement.ElementType
    public let identifier: String
    public let label: String
    public let frame: CGRect
    /// True when an ancestor is a stock system control whose hit area the system manages.
    public let inSystemControl: Bool
    /// The innermost ancestor whose identifier starts with `ds.control.`, if there is one.
    public let markedContainer: MarkedContainer?
    /// True when an ancestor is a navigation bar, toolbar or tab bar (`systemBarTypes`): the system's own bar.
    public let inSystemBar: Bool
    /// Which window of the tree the element is, or lies in: the windows numbered from 0, depth first, the innermost one
    /// counting. `nil` for an element in no window.
    public let window: Int?

    public init(
        elementType: XCUIElement.ElementType, identifier: String, label: String, frame: CGRect, inSystemControl: Bool,
        markedContainer: MarkedContainer? = nil, inSystemBar: Bool = false, window: Int? = nil
    ) {
        self.elementType = elementType
        self.identifier = identifier
        self.label = label
        self.frame = frame
        self.inSystemControl = inSystemControl
        self.markedContainer = markedContainer
        self.inSystemBar = inSystemBar
        self.window = window
    }
}

/// The controls whose visible frame is smaller than the hit region the system gives them.
let systemControlTypes: Set<XCUIElement.ElementType> = [
    .switch, .toggle, .slider, .stepper, .segmentedControl, .picker, .pickerWheel, .datePicker,
]

/// The system's bars. The owner's ruling on issue #152: system bars are the system's, so izzy-ds reports none of the
/// three (44 pt, text size, contrast) for items inside one. What is lost: a team's own colours on a bar item are not
/// contrast-checked in the rendered stage. A container the app itself exposes as one of these types counts too: XCUITest
/// shows an element's type and not who drew it. Every other audit type is still reported there.
let systemBarTypes: Set<XCUIElement.ElementType> = [.navigationBar, .toolbar, .tabBar]

/// Depth-first flatten of a snapshot tree, root first, marking the descendants of system controls, of
/// `ds.control.` containers and of system bars, each with its window.
@MainActor
public func elementInfos(_ root: any XCUIElementSnapshot) -> [ElementInfo] {
    var out: [ElementInfo] = []
    var windows = 0
    func visit(_ node: any XCUIElementSnapshot, inSystemControl: Bool, markedContainer: MarkedContainer?, inSystemBar: Bool, outer: Int?) {
        var window = outer
        if node.elementType == .window {
            window = windows
            windows += 1
        }
        out.append(ElementInfo(
            elementType: node.elementType,
            identifier: node.identifier,
            label: node.label,
            frame: node.frame,
            inSystemControl: inSystemControl,
            markedContainer: markedContainer,
            inSystemBar: inSystemBar,
            window: window
        ))
        let belowSystem = inSystemControl || systemControlTypes.contains(node.elementType)
        let belowMarked = node.identifier.hasPrefix(markedControlPrefix)
            ? MarkedContainer(identifier: node.identifier, frame: node.frame, isEnabled: node.isEnabled, textEntries: textEntries(below: node))
            : markedContainer
        let belowBar = inSystemBar || systemBarTypes.contains(node.elementType)
        for child in node.children {
            visit(child, inSystemControl: belowSystem, markedContainer: belowMarked, inSystemBar: belowBar, outer: window)
        }
    }
    visit(root, inSystemControl: false, markedContainer: nil, inSystemBar: false, outer: nil)
    return out
}

/// How many text-entry elements lie below `node`.
@MainActor
private func textEntries(below node: any XCUIElementSnapshot) -> Int {
    node.children.reduce(0) { $0 + (textEntryTypes.contains($1.elementType) ? 1 : 0) + textEntries(below: $1) }
}

/// Which node of the tree `infos` is the element `element` is a snapshot of. XCUITest gives an element no key that a tree's
/// node has too, so it is found by its type, identifier, label and frame, which an element that stands still keeps through
/// an audit (measured on iOS 27.0, also after the Dynamic Type audit); `nil` when no node has them all, or several.
@MainActor
func nodeIndex(of element: any XCUIElementSnapshot, in infos: [ElementInfo]) -> Int? {
    nodeIndex(element.elementType, identifier: element.identifier, label: element.label, frame: element.frame, in: infos)
}

private func nodeIndex(
    _ type: XCUIElement.ElementType, identifier: String, label: String, frame: CGRect, in infos: [ElementInfo]
) -> Int? {
    let matches = infos.indices.filter {
        infos[$0].elementType == type && infos[$0].identifier == identifier && infos[$0].label == label && infos[$0].frame == frame
    }
    return matches.count == 1 ? matches[0] : nil
}

/// The number izzy-ds prints behind the name of `infos[index]`, `button: (2)`, when it is not the first element of that
/// name: its place among them in the tree's own order, depth first, moved on past a number that would make another
/// element's own name. It depends on the elements of the screen and never on which of them fail.
func elementNumber(at index: Int, in infos: [ElementInfo]) -> Int {
    let names = infos.map(\.printedName)
    let name = names[index]
    var number = names[...index].filter { $0 == name }.count
    guard number > 1 else { return 1 }
    // the made names that are some element's own, ascending: the number moves on past each one it reaches
    let taken = Set(names).compactMap { own -> Int? in
        guard own.hasPrefix("\(name) ("), own.hasSuffix(")"), let n = Int(own.dropFirst(name.count + 2).dropLast()), n > 1,
              own == "\(name) (\(n))" else { return nil }
        return n
    }
    for n in taken.sorted() where n <= number { number += 1 }
    return number
}

/// Whether the element an audit issue names lies inside a system bar. XCUITest gives an element no parent
/// (`XCUIElement.h`, Xcode 27.0), so the element is matched to the app's snapshot tree (`nodeIndex`). It fails closed: only when exactly one node matches, and that node is inside a bar, is the answer yes; no
/// match, or several (one may be outside a bar), counts as outside, so the issue is reported. `infos` must be the
/// application's own tree, root first; any other answers no.
public func isInSystemBar(
    _ type: XCUIElement.ElementType, identifier: String, label: String, frame: CGRect, in infos: [ElementInfo]
) -> Bool {
    guard infos.first?.elementType == .application else { return false }
    return nodeIndex(type, identifier: identifier, label: label, frame: frame, in: infos).map { infos[$0].inSystemBar } ?? false
}

extension ElementInfo {
    /// The name an issue gives this element.
    var printedName: String { elementName(identifier: identifier, type: elementType, label: label) }
}

/// How an element is named in an issue: its identifier, else `<type>:<label>`.
func elementName(identifier: String, type: XCUIElement.ElementType, label: String) -> String {
    identifier.isEmpty ? "\(typeName(type)):\(label)" : identifier
}

/// The `XCUIElementType` case name (`XCUIElementTypes.h`, Xcode 27.0), else `type-<rawValue>`.
func typeName(_ type: XCUIElement.ElementType) -> String {
    typeNames[type.rawValue] ?? "type-\(type.rawValue)"
}

private let typeNames: [UInt: String] = [
    0: "any", 1: "other", 2: "application", 3: "group", 4: "window", 5: "sheet", 6: "drawer", 7: "alert",
    8: "dialog", 9: "button", 10: "radioButton", 11: "radioGroup", 12: "checkBox", 13: "disclosureTriangle",
    14: "popUpButton", 15: "comboBox", 16: "menuButton", 17: "toolbarButton", 18: "popover", 19: "keyboard",
    20: "key", 21: "navigationBar", 22: "tabBar", 23: "tabGroup", 24: "toolbar", 25: "statusBar", 26: "table",
    27: "tableRow", 28: "tableColumn", 29: "outline", 30: "outlineRow", 31: "browser", 32: "collectionView",
    33: "slider", 34: "pageIndicator", 35: "progressIndicator", 36: "activityIndicator", 37: "segmentedControl",
    38: "picker", 39: "pickerWheel", 40: "switch", 41: "toggle", 42: "link", 43: "image", 44: "icon",
    45: "searchField", 46: "scrollView", 47: "scrollBar", 48: "staticText", 49: "textField",
    50: "secureTextField", 51: "datePicker", 52: "textView", 53: "menu", 54: "menuItem", 55: "menuBar",
    56: "menuBarItem", 57: "map", 58: "webView", 59: "incrementArrow", 60: "decrementArrow", 61: "timeline",
    62: "ratingIndicator", 63: "valueIndicator", 64: "splitGroup", 65: "splitter", 66: "relevanceIndicator",
    67: "colorWell", 68: "helpTag", 69: "matte", 70: "dockItem", 71: "ruler", 72: "rulerMarker", 73: "grid",
    74: "levelIndicator", 75: "cell", 76: "layoutArea", 77: "layoutItem", 78: "handle", 79: "stepper",
    80: "tab", 81: "touchBar", 82: "statusItem",
]
