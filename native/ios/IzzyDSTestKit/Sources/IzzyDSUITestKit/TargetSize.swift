import XCTest

/// The element types that are actionable for the 44 pt check. Elements with an identifier
/// starting `ds.control.` are checked whatever their type.
let actionableTypes: Set<XCUIElement.ElementType> = [.button, .link, .textField, .secureTextField, .searchField]

/// The identifier prefix that marks an element as a control the app built, checked whatever its type.
let markedControlPrefix = "ds.control."

/// The text-entry types. SwiftUI keeps a `TextField`'s frame at its line of text whatever frame it is given, so one
/// inside a `ds.control.` container is judged through that container, which is checked like any marked element.
let textEntryTypes: Set<XCUIElement.ElementType> = [.textField, .secureTextField, .searchField]

/// `ios/target-size` for every actionable element under `minTarget` in width or height.
/// Elements inside a stock system control are exempt: the system manages their hit region. So are the items inside a
/// system bar (`systemBarTypes`): the bar is the system's.
public func targetSizeIssues(_ elements: [ElementInfo], minTarget: Double) -> [Issue] {
    elements.compactMap { element in
        guard !element.inSystemBar else { return nil }
        // A stock system control is exempt itself, whatever its identifier, and so are its parts.
        guard !element.inSystemControl, !systemControlTypes.contains(element.elementType) else { return nil }
        guard actionableTypes.contains(element.elementType) || element.identifier.hasPrefix(markedControlPrefix) else { return nil }
        guard !(element.inMarkedControl && textEntryTypes.contains(element.elementType)) else { return nil }
        // All three are judged at the precision the message prints, so a size that prints as the minimum passes and a
        // failing one never prints as it: 0.01 pt is far below a pixel at any display scale.
        let minimum = hundredths(minTarget)
        let width = hundredths(Double(element.frame.width))
        let height = hundredths(Double(element.frame.height))
        guard width < minimum || height < minimum else { return nil }
        let m = points(minTarget)
        return Issue(
            rule: "ios/target-size",
            message: "\(points(width))×\(points(height)) pt is under \(m)×\(m) pt",
            element: elementName(identifier: element.identifier, type: element.elementType, label: element.label)
        )
    }
}

/// `value` rounded to the nearest 0.01, halves away from zero.
func hundredths(_ value: Double) -> Double {
    (value * 100).rounded() / 100
}

/// Points rounded to two decimals, without trailing zeros: `44`, `43.5`, `44.33`. No integer conversion,
/// so no size can trap.
func points(_ value: Double) -> String {
    var text = String(format: "%.2f", value)
    while text.hasSuffix("0") { text.removeLast() }
    if text.hasSuffix(".") { text.removeLast() }
    return text == "-0" ? "0" : text
}
