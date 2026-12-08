import XCTest

/// The element types that are actionable for the 44 pt check. Elements with an identifier
/// starting `ds.control.` are checked whatever their type.
let actionableTypes: Set<XCUIElement.ElementType> = [.button, .link, .textField, .secureTextField, .searchField]

/// `ios/target-size` for every actionable element under `minTarget` in width or height.
/// Elements inside a stock system control are exempt: the system manages their hit region.
public func targetSizeIssues(_ elements: [ElementInfo], minTarget: Double) -> [Issue] {
    elements.compactMap { element in
        // A stock system control is exempt itself, whatever its identifier, and so are its parts.
        guard !element.inSystemControl, !systemControlTypes.contains(element.elementType) else { return nil }
        guard actionableTypes.contains(element.elementType) || element.identifier.hasPrefix("ds.control.") else { return nil }
        let width = Double(element.frame.width)
        let height = Double(element.frame.height)
        guard width < minTarget || height < minTarget else { return nil }
        let m = points(minTarget)
        return Issue(
            rule: "ios/target-size",
            message: "\(points(width))×\(points(height)) pt is under \(m)×\(m) pt",
            element: elementName(identifier: element.identifier, type: element.elementType, label: element.label)
        )
    }
}

/// Points rounded to two decimals, without trailing zeros: `44`, `43.5`, `44.33`. No integer conversion,
/// so no size can trap.
func points(_ value: Double) -> String {
    var text = String(format: "%.2f", value)
    while text.hasSuffix("0") { text.removeLast() }
    if text.hasSuffix(".") { text.removeLast() }
    return text == "-0" ? "0" : text
}
