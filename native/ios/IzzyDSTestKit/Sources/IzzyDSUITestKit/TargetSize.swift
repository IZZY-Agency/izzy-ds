import XCTest

/// The element types that are actionable for the 44 pt check. Elements with an identifier
/// starting `ds.control.` are checked whatever their type.
let actionableTypes: Set<XCUIElement.ElementType> = [.button, .link, .textField, .secureTextField, .searchField]

/// The identifier prefix that marks an element as a control the app built, checked whatever its type.
let markedControlPrefix = "ds.control."

/// The text-entry types. SwiftUI keeps a `TextField`'s frame at its line of text whatever frame it is given, so one
/// inside a `ds.control.` container can be judged through that container (`isJudgedByContainer`).
let textEntryTypes: Set<XCUIElement.ElementType> = [.textField, .secureTextField, .searchField]

/// `ios/target-size` for every actionable element under `minTarget` in width or height.
/// Elements inside a stock system control are exempt: the system manages their hit region. So are the items inside a
/// system bar (`systemBarTypes`): the bar is the system's. A text field too small itself but judged through its marked
/// container gives no issue and one `note`, which names both, so that is never silent.
public func targetSizeIssues(
    _ elements: [ElementInfo], minTarget: Double,
    isHittable: (MarkedContainer) -> Bool = { _ in false }, note: (String) -> Void = { _ in }
) -> [Issue] {
    elements.indices.compactMap { index in
        let element = elements[index]
        guard !element.inSystemBar else { return nil }
        // A stock system control is exempt itself, whatever its identifier, and so are its parts.
        guard !element.inSystemControl, !systemControlTypes.contains(element.elementType) else { return nil }
        guard actionableTypes.contains(element.elementType) || element.identifier.hasPrefix(markedControlPrefix) else { return nil }
        // All three are judged at the precision the message prints, so a size that prints as the minimum passes and a
        // failing one never prints as it: 0.01 pt is far below a pixel at any display scale.
        let minimum = hundredths(minTarget)
        let width = hundredths(Double(element.frame.width))
        let height = hundredths(Double(element.frame.height))
        guard width < minimum || height < minimum else { return nil }
        let m = points(minimum)
        let name = elementName(identifier: element.identifier, type: element.elementType, label: element.label)
        if let container = element.markedContainer, isJudgedByContainer(element, container, isHittable: isHittable) {
            let size = "\(points(hundredths(Double(container.frame.width))))×\(points(hundredths(Double(container.frame.height)))) pt"
            note("the \(m) pt target of \(name) (\(points(width))×\(points(height)) pt) was judged through its container \(container.identifier) (\(size))")
            return nil
        }
        return Issue(
            rule: "ios/target-size",
            message: "\(points(width))×\(points(height)) pt is under \(m)×\(m) pt",
            element: name, elementNumber: elementNumber(at: index, in: elements)
        )
    }
}

/// Whether a text field is judged through the marked container around it, which is checked like any marked element:
/// only when the container is that field's own target. So the field carries no `ds.control.` identifier itself, and the
/// container, the innermost marked one, is enabled, holds this text-entry element and no other, and can be hit. The kit
/// does not tap it to see that the field gets the focus: a tap changes the state under test. That is the marker's claim.
private func isJudgedByContainer(_ element: ElementInfo, _ container: MarkedContainer, isHittable: (MarkedContainer) -> Bool) -> Bool {
    textEntryTypes.contains(element.elementType) && !element.identifier.hasPrefix(markedControlPrefix)
        && container.isEnabled && container.textEntries == 1 && isHittable(container)
}

/// Which of the candidates for `container` is it, from their snapshots, a candidate that could not be read being `nil`.
/// Only the one element at the container's frame, with its exact identifier and enabled state, is. A candidate that could
/// not be read may be the container too, so with one there is no answer, as with none at the frame, or several.
@MainActor
func containerIndex(_ container: MarkedContainer, in candidates: [(any XCUIElementSnapshot)?]) -> Int? {
    let read = candidates.compactMap { $0 }
    guard read.count == candidates.count else { return nil }
    let there = read.indices.filter { read[$0].frame == container.frame }
    guard there.count == 1, let index = there.first,
          read[index].identifier == container.identifier, read[index].isEnabled == container.isEnabled else { return nil }
    return index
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
