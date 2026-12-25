import Foundation
import SnapshotTesting
import Testing
import XCTest
@testable import IzzyDSUITestKit

// test input: every frame, identifier and label below is made up for the test.
private func info(_ type: XCUIElement.ElementType, _ w: CGFloat, _ h: CGFloat, id: String = "", label: String = "", inSystemControl: Bool = false, markedContainer: MarkedContainer? = nil, inSystemBar: Bool = false) -> ElementInfo {
    ElementInfo(elementType: type, identifier: id, label: label, frame: CGRect(x: 0, y: 0, width: w, height: h), inSystemControl: inSystemControl, markedContainer: markedContainer, inSystemBar: inSystemBar)
}

@Suite struct TargetSize {
    @Test func aFullSizeButtonPasses() {
        #expect(targetSizeIssues([info(.button, 44, 44)], minTarget: 44).isEmpty)
    }

    @Test func aNarrowButtonFails() {
        let issues = targetSizeIssues([info(.button, 30, 44, label: "test input")], minTarget: 44)
        #expect(issues == [IzzyDSUITestKit.Issue(rule: "ios/target-size", message: "30×44 pt is under 44×44 pt", element: "button:test input", elementNumber: 1)])
    }

    @Test func staticTextIsNotActionable() {
        #expect(targetSizeIssues([info(.staticText, 20, 20)], minTarget: 44).isEmpty)
    }

    @Test func aRegisteredCustomControlIsChecked() {
        let issues = targetSizeIssues([info(.other, 40, 40, id: "ds.control.chip")], minTarget: 44)
        #expect(issues == [IzzyDSUITestKit.Issue(rule: "ios/target-size", message: "40×40 pt is under 44×44 pt", element: "ds.control.chip", elementNumber: 1)])
    }

    @Test func partsOfASystemControlAreExempt() {
        #expect(targetSizeIssues([info(.button, 20, 20, inSystemControl: true)], minTarget: 44).isEmpty)
    }

    @Test func aLargerMinimumApplies() {
        let issues = targetSizeIssues([info(.button, 44, 44, id: "test-input")], minTarget: 48)
        #expect(issues == [IzzyDSUITestKit.Issue(rule: "ios/target-size", message: "44×44 pt is under 48×48 pt", element: "test-input", elementNumber: 1)])
    }

    @Test func linksAndTextFieldsAreActionable() {
        let types: [XCUIElement.ElementType] = [.link, .textField, .secureTextField, .searchField]
        #expect(targetSizeIssues(types.map { info($0, 20, 20) }, minTarget: 44).count == 4)
    }

    // T01: a stock control is exempt itself, not only its parts, whatever its identifier
    @Test func aStockSwitchIsExemptEvenWithARegisteredIdentifier() {
        let issues = targetSizeIssues([
            info(.switch, 51, 31, id: "ds.control.test-input-switch"),
            info(.other, 51, 31, id: "ds.control.test-input-custom"),
        ], minTarget: 44)
        #expect(issues.map(\.element) == ["ds.control.test-input-custom"])
    }

    // T14: no trapping conversion, whatever the size
    @Test func hugeAndOddSizesFormatWithoutTrapping() {
        #expect(points(1e20) == "100000000000000000000")
        #expect(points(-3) == "-3")
        #expect(points(44) == "44")
        #expect(points(0.004) == "0")
    }

    @Test func fractionalPointsKeepTwoDecimals() {
        let issues = targetSizeIssues([info(.button, 43.5, 44.333_333, id: "test-input")], minTarget: 44)
        #expect(issues.map(\.message) == ["43.5×44.33 pt is under 44×44 pt"])
    }

    // The verdict uses the precision the message prints, so a size that prints as 44 passes and a failing one never
    // prints as 44 (a real run reported "100.67×44 pt is under 44×44 pt").
    @Test func aSizeJustUnderTheMinimumFailsAtTheMessagesPrecision() {
        let issues = targetSizeIssues([info(.button, 100.67, 43.994, id: "test-input")], minTarget: 44)
        #expect(issues.map(\.message) == ["100.67×43.99 pt is under 44×44 pt"])
    }

    @Test(arguments: [43.995, 43.999, 44.0])
    func aSizeThatRoundsToTheMinimumPasses(height: Double) {
        #expect(targetSizeIssues([info(.button, 100.67, CGFloat(height), id: "test-input")], minTarget: 44).isEmpty)
    }

    /// The minimum takes the same two decimals as the measurements, so a size exactly at it passes.
    @Test func aSizeExactlyAtAMinimumWithMoreDecimalsPasses() {
        #expect(targetSizeIssues([info(.button, 44.004, 44.004, id: "test-input")], minTarget: 44.004).isEmpty)
        #expect(targetSizeIssues([info(.button, 44.13, 44.12, id: "test-input")], minTarget: 44.125).map(\.message) == ["44.13×44.12 pt is under 44.13×44.13 pt"])
        #expect(targetSizeIssues([info(.button, 44.004, 43.99, id: "test-input")], minTarget: 44.004).map(\.message) == ["44×43.99 pt is under 44×44 pt"])
    }
}

// A SwiftUI TextField's frame is its line of text, whatever frame it is given: a text-entry element inside a marked
// `ds.control.` container is judged through that container, which is checked like any marked element. Only that field's
// own target counts: the container is enabled, can be hit and holds no other text-entry element.
@Suite struct MarkedTextEntry {
    private func box(_ height: CGFloat = 44, enabled: Bool = true, entries: Int = 1) -> MarkedContainer {
        MarkedContainer(identifier: "ds.control.test-input-field", frame: CGRect(x: 0, y: 0, width: 334, height: height), isEnabled: enabled, textEntries: entries)
    }

    @Test func aFieldJudgedThroughItsContainerIsSaid() {
        var notes: [String] = [], asked: [MarkedContainer] = []
        let issues = targetSizeIssues([info(.textField, 334, 22, label: "test input", markedContainer: box())], minTarget: 44,
                                      isHittable: { asked.append($0); return true }, note: { notes.append($0) })
        #expect(issues.isEmpty)
        #expect(asked == [box()])
        #expect(notes == ["the 44 pt target of textField:test input (334×22 pt) was judged through its container ds.control.test-input-field (334×44 pt)"])
    }

    @Test func aFieldInAContainerThatIsNotItsTargetIsJudgedItself() {
        func judged(_ field: ElementInfo, hittable: Bool) -> [String] {
            var notes: [String] = []
            let issues = targetSizeIssues([field], minTarget: 44, isHittable: { _ in hittable }, note: { notes.append($0) })
            return issues.map(\.element) + notes
        }
        let field = { info(.textField, 334, 22, id: "test-input", markedContainer: $0) }
        #expect(judged(field(box()), hittable: false) == ["test-input"])
        #expect(judged(field(box(enabled: false)), hittable: true) == ["test-input"])
        #expect(judged(field(box(entries: 2)), hittable: true) == ["test-input"])
        #expect(judged(info(.textField, 334, 22, id: "ds.control.test-input", markedContainer: box()), hittable: true) == ["ds.control.test-input"])
    }

    @Test func aFieldLargeEnoughItselfNeedsNoContainer() {
        var asked = 0, notes: [String] = []
        let issues = targetSizeIssues([info(.textField, 334, 44, markedContainer: box())], minTarget: 44,
                                      isHittable: { _ in asked += 1; return true }, note: { notes.append($0) })
        #expect(issues.isEmpty && notes.isEmpty && asked == 0)
    }

    // Fails closed: a caller that cannot say whether the container can be hit gets the field's own check.
    @Test func withoutAnAnswerAboutTheContainerTheFieldIsJudgedItself() {
        #expect(targetSizeIssues([info(.textField, 334, 22, id: "test-input", markedContainer: box())], minTarget: 44).map(\.element) == ["test-input"])
    }

    @Test(arguments: [XCUIElement.ElementType.textField, .secureTextField, .searchField])
    func aFieldInALargeEnoughMarkedContainerPasses(type: XCUIElement.ElementType) {
        let issues = targetSizeIssues([
            info(.other, 334, 44, id: "ds.control.test-input-field"),
            info(type, 334, 22, markedContainer: box()),
        ], minTarget: 44, isHittable: { _ in true })
        #expect(issues.isEmpty)
    }

    @Test func aTooSmallMarkedContainerIsReportedNotItsField() {
        let issues = targetSizeIssues([
            info(.other, 334, 30, id: "ds.control.test-input-field"),
            info(.textField, 334, 22, markedContainer: box(30)),
        ], minTarget: 44, isHittable: { _ in true })
        #expect(issues == [IzzyDSUITestKit.Issue(rule: "ios/target-size", message: "334×30 pt is under 44×44 pt", element: "ds.control.test-input-field", elementNumber: 1)])
    }

    @Test func anUnmarkedFieldIsJudgedByItsOwnFrame() {
        let issues = targetSizeIssues([info(.textField, 334, 22, label: "test input")], minTarget: 44)
        #expect(issues.map(\.element) == ["textField:test input"])
    }

    @Test func aButtonInAMarkedContainerIsStillChecked() {
        let issues = targetSizeIssues([
            info(.other, 334, 44, id: "ds.control.test-input-field"),
            info(.button, 20, 20, id: "test-input-clear", markedContainer: box()),
        ], minTarget: 44, isHittable: { _ in true })
        #expect(issues.map(\.element) == ["test-input-clear"])
    }
}

// WCAG 1.4.3 exempts an inactive control from the contrast minimum, as axe does on the web.
@Suite struct DisabledControls {
    @Test func aDisabledControlsContrastIssueIsDropped() {
        #expect(!reportsAuditIssue(.contrast, elementEnabled: false, elementType: .button))
    }

    @Test func anEnabledControlsContrastIssueIsKept() {
        #expect(reportsAuditIssue(.contrast, elementEnabled: true, elementType: .button))
    }

    @Test(arguments: [XCUIAccessibilityAuditType.textClipped, .dynamicType, .hitRegion, .sufficientElementDescription])
    func aDisabledControlsOtherIssuesAreKept(type: XCUIAccessibilityAuditType) {
        #expect(reportsAuditIssue(type, elementEnabled: false, elementType: .button))
    }
}

// A one-line text-entry element is a line whose content scrolls: Apple's "Text of this SwiftUI.UIKitTextField may be
// clipped at larger Dynamic Type sizes" (Xcode 27.0, iOS 27.0) reports what such a field is, so it is dropped there.
@Suite struct TextEntryElements {
    @Test(arguments: [XCUIElement.ElementType.textField, .secureTextField, .searchField])
    func aTextEntryElementsTextClippedIssueIsDropped(type: XCUIElement.ElementType) {
        #expect(!reportsAuditIssue(.textClipped, elementEnabled: true, elementType: type))
    }

    @Test(arguments: [XCUIAccessibilityAuditType.contrast, .dynamicType, .hitRegion, .sufficientElementDescription, .trait])
    func aTextEntryElementsOtherIssuesAreKept(type: XCUIAccessibilityAuditType) {
        #expect(reportsAuditIssue(type, elementEnabled: true, elementType: .textField))
    }

    @Test(arguments: [XCUIElement.ElementType.staticText, .button, .textView, .other])
    func anotherElementsTextClippedIssueIsKept(type: XCUIElement.ElementType) {
        #expect(reportsAuditIssue(.textClipped, elementEnabled: true, elementType: type))
    }

    @Test func anUnreadableElementsTextClippedIssueIsKept() {
        #expect(reportsAuditIssue(.textClipped, elementEnabled: true, elementType: nil))
    }
}

/// A test double for the snapshot tree `app.snapshot()` returns.
@MainActor
private final class FakeSnapshot: NSObject, XCUIElementSnapshot {
    let elementType: XCUIElement.ElementType
    let identifier: String
    let label: String
    let frame: CGRect
    let isEnabled: Bool
    let children: [any XCUIElementSnapshot]
    init(_ type: XCUIElement.ElementType, id: String = "", label: String = "", size: CGFloat = 20, at origin: CGPoint = .zero, enabled: Bool = true, _ children: [FakeSnapshot] = []) {
        self.elementType = type
        self.identifier = id
        self.label = label
        self.frame = CGRect(origin: origin, size: CGSize(width: size, height: size))
        self.isEnabled = enabled
        self.children = children
    }
    var value: Any? { nil }
    var title: String { "" }
    var horizontalSizeClass: XCUIElement.SizeClass { .unspecified }
    var verticalSizeClass: XCUIElement.SizeClass { .unspecified }
    var placeholderValue: String? { nil }
    var isSelected: Bool { false }
    var hasFocus: Bool { false }
    var dictionaryRepresentation: [XCUIElement.AttributeName: Any] { [:] }
}

@Suite struct ElementSnapshotMapping {
    @Test @MainActor func marksTheChildrenOfASystemControl() {
        let tree = FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.segmentedControl, size: 40, [
                FakeSnapshot(.button, id: "test-input-a"),
                FakeSnapshot(.button, id: "test-input-b"),
            ]),
            FakeSnapshot(.button, id: "test-input-c"),
        ])
        let infos = elementInfos(tree)
        #expect(infos.map(\.identifier) == ["", "", "test-input-a", "test-input-b", "test-input-c"])
        #expect(infos.map(\.inSystemControl) == [false, false, true, true, false])
        #expect(targetSizeIssues(infos, minTarget: 44).map(\.element) == ["test-input-c"])
    }

    @Test @MainActor func marksTheDescendantsOfADsControlContainer() {
        let tree = FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.other, id: "ds.control.test-input-field", size: 44, [
                FakeSnapshot(.other, id: "test-input-a", [FakeSnapshot(.textField, id: "test-input-b")]),
            ]),
            FakeSnapshot(.textField, id: "test-input-c"),
        ])
        let infos = elementInfos(tree)
        let box = MarkedContainer(identifier: "ds.control.test-input-field", frame: CGRect(x: 0, y: 0, width: 44, height: 44), isEnabled: true, textEntries: 1)
        #expect(infos.map(\.markedContainer) == [nil, nil, box, box, nil])
        #expect(targetSizeIssues(infos, minTarget: 44, isHittable: { $0 == box }).map(\.element) == ["test-input-c"])
    }

    @Test @MainActor func theInnermostMarkedContainerCounts() {
        let tree = FakeSnapshot(.other, id: "ds.control.test-input-form", size: 400, [
            FakeSnapshot(.other, id: "ds.control.test-input-box", size: 30, enabled: false, [
                FakeSnapshot(.other, [FakeSnapshot(.textField), FakeSnapshot(.secureTextField), FakeSnapshot(.searchField), FakeSnapshot(.button)]),
            ]),
            FakeSnapshot(.textField),
        ])
        let form = MarkedContainer(identifier: "ds.control.test-input-form", frame: CGRect(x: 0, y: 0, width: 400, height: 400), isEnabled: true, textEntries: 4)
        let box = MarkedContainer(identifier: "ds.control.test-input-box", frame: CGRect(x: 0, y: 0, width: 30, height: 30), isEnabled: false, textEntries: 3)
        #expect(elementInfos(tree).map(\.markedContainer) == [nil, form, box, box, box, box, box, form])
    }

    /// The live element asked whether it can be hit is the container itself, or there is no answer and the field's own
    /// finding stays: a candidate that can't be read may be the container as well as the one that can.
    @Test @MainActor func onlyTheOneCandidateThatIsTheContainerIsAsked() {
        let id = "ds.control.test-input-field"
        let tree = FakeSnapshot(.application, size: 400, [FakeSnapshot(.other, id: id, size: 50, [FakeSnapshot(.textField, id: "test-input")])])
        func issues(_ candidates: [FakeSnapshot?]) -> [String] {
            targetSizeIssues(elementInfos(tree), minTarget: 44, isHittable: { containerIndex($0, in: candidates) != nil }).map(\.element)
        }
        let same = FakeSnapshot(.other, id: id, size: 50), moved = FakeSnapshot(.other, id: id, size: 50, at: CGPoint(x: 0, y: 9))
        #expect(issues([same]).isEmpty)
        #expect(issues([moved, same]).isEmpty)
        #expect(issues([nil, same]) == ["test-input"], "one can't be read")
        #expect(issues([moved]) == ["test-input"], "another frame")
        #expect(issues([FakeSnapshot(.other, id: "test-input-other", size: 50)]) == ["test-input"], "another identifier")
        #expect(issues([FakeSnapshot(.other, id: id, size: 50, enabled: false)]) == ["test-input"], "another enabled state")
        #expect(issues([same, same]) == ["test-input"], "two at the frame")
        #expect(issues([]) == ["test-input"], "none")
    }

    @Test @MainActor func everyElementSaysItsWindow() {
        let tree = FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.window, size: 400, [FakeSnapshot(.other, [FakeSnapshot(.button)])]),
            FakeSnapshot(.window, size: 400, [FakeSnapshot(.window, [FakeSnapshot(.button)]), FakeSnapshot(.toolbar)]),
        ])
        #expect(elementInfos(tree).map(\.window) == [nil, 0, 0, 0, 1, 2, 2, 1])
    }

    @Test @MainActor func everySystemControlTypeExemptsItsDescendants() {
        let types: [XCUIElement.ElementType] = [.switch, .toggle, .slider, .stepper, .segmentedControl, .picker, .pickerWheel, .datePicker]
        for type in types {
            let tree = FakeSnapshot(type, size: 40, [FakeSnapshot(.other, [FakeSnapshot(.button)])])
            #expect(elementInfos(tree).map(\.inSystemControl) == [false, true, true], "\(type.rawValue)")
        }
    }
}

// The owner's ruling on issue #152: system bars are the system's. izzy-ds reports none of the three (44 pt, text size,
// contrast) for items inside a navigation bar, toolbar or tab bar. What is lost: a team's own colours on a bar item are
// not contrast-checked in the rendered stage. Every other audit type is still reported there.
@Suite struct SystemBars {
    @Test @MainActor func marksTheDescendantsOfEveryBarTypeButNotTheBarItself() {
        for type in [XCUIElement.ElementType.navigationBar, .toolbar, .tabBar] {
            let tree = FakeSnapshot(.application, size: 400, [
                FakeSnapshot(type, size: 44, [FakeSnapshot(.other, [FakeSnapshot(.button, id: "test-input-a")])]),
                FakeSnapshot(.button, id: "test-input-b"),
            ])
            #expect(elementInfos(tree).map(\.inSystemBar) == [false, false, true, true, false], "\(type.rawValue)")
        }
    }

    @Test func aSmallItemInsideABarHasNoTargetSizeIssue() {
        #expect(targetSizeIssues([info(.button, 30, 30, id: "test-input", inSystemBar: true)], minTarget: 44).isEmpty)
    }

    @Test func aSmallItemOutsideABarStillHasItsTargetSizeIssue() {
        #expect(targetSizeIssues([info(.button, 30, 30, id: "test-input")], minTarget: 44).map(\.element) == ["test-input"])
    }

    @Test(arguments: [XCUIAccessibilityAuditType.contrast, .dynamicType])
    func contrastAndTextSizeIssuesInsideABarAreDropped(type: XCUIAccessibilityAuditType) {
        #expect(!reportsAuditIssue(type, elementEnabled: true, elementType: .button, elementInSystemBar: true))
    }

    // What the owner accepted as lost: a bar item in a team's own colour, failing contrast, is not judged. Pinned here
    // so that nobody later takes it for a bug.
    @Test func aTeamColouredBarItemIsNotContrastJudged() {
        #expect(!reportsAuditIssue(.contrast, elementEnabled: true, elementType: .button, elementInSystemBar: true))
        #expect(!reportsAuditIssue(.contrast, elementEnabled: true, elementType: .staticText, elementInSystemBar: true))
    }

    @Test(arguments: [XCUIAccessibilityAuditType.sufficientElementDescription, .hitRegion, .textClipped, .trait, .elementDetection])
    func everyOtherAuditTypeInsideABarIsKept(type: XCUIAccessibilityAuditType) {
        #expect(reportsAuditIssue(type, elementEnabled: true, elementType: .button, elementInSystemBar: true))
    }

    @Test(arguments: [XCUIAccessibilityAuditType.contrast, .dynamicType])
    func contrastAndTextSizeIssuesOutsideABarAreKept(type: XCUIAccessibilityAuditType) {
        #expect(reportsAuditIssue(type, elementEnabled: true, elementType: .button, elementInSystemBar: false))
    }

    @Test @MainActor func anElementMatchedToOneNodeInsideABarIsInIt() {
        let infos = elementInfos(barTree())
        #expect(isInSystemBar(.button, identifier: "", label: "test input: contact", frame: barItemFrame, in: infos))
    }

    @Test @MainActor func anElementMatchedToOneNodeOutsideABarIsNotInIt() {
        let infos = elementInfos(barTree())
        #expect(!isInSystemBar(.button, identifier: "", label: "test input: contact", frame: contentFrame, in: infos))
    }

    // Fails closed: an element that matches no node is reported as if outside a bar.
    @Test @MainActor func anElementMatchingNoNodeIsNotInABar() {
        let infos = elementInfos(barTree())
        #expect(!isInSystemBar(.button, identifier: "", label: "test input: other", frame: barItemFrame, in: infos))
        #expect(!isInSystemBar(.button, identifier: "", label: "test input: contact", frame: .zero, in: infos))
        #expect(!isInSystemBar(.staticText, identifier: "", label: "test input: contact", frame: barItemFrame, in: infos))
    }

    // Fails closed: two nodes with the same type, identifier, label and frame, one in a bar and one outside it, can't
    // be told apart, so the element is reported as if outside a bar.
    @Test @MainActor func anElementMatchingTwoNodesOneOutsideABarIsNotInABar() {
        let twin = FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.navigationBar, size: 44, [FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin)]),
            FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin),
        ])
        #expect(!isInSystemBar(.button, identifier: "", label: "test input: contact", frame: barItemFrame, in: elementInfos(twin)))
    }

    // Two items of one bar that cannot be told apart are no match either: the tuple must be unique.
    @Test @MainActor func anElementMatchingTwoNodesInsideABarIsNotInABar() {
        let item = { FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin) }
        let twin = FakeSnapshot(.application, size: 400, [FakeSnapshot(.navigationBar, size: 44, [item(), item()])])
        #expect(!isInSystemBar(.button, identifier: "", label: "test input: contact", frame: barItemFrame, in: elementInfos(twin)))
    }

    // The bar must be in the application's own tree, whose root is the application.
    @Test @MainActor func aBarOfATreeThatIsNotTheApplicationsDoesNotCount() {
        let bar = FakeSnapshot(.navigationBar, size: 44, [FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin)])
        let matched = { isInSystemBar(.button, identifier: "", label: "test input: contact", frame: barItemFrame, in: $0) }
        #expect(!matched(elementInfos(FakeSnapshot(.window, size: 400, [bar]))))
        #expect(!matched([]))
        #expect(matched(elementInfos(FakeSnapshot(.application, size: 400, [bar]))))
    }

    // What is lost with it: XCUITest gives an element's type and not who drew it, so a container the app itself exposes
    // as a toolbar or a tab bar is a bar for this rule. Pinned here so that nobody later takes it for a bug.
    @Test(arguments: [XCUIElement.ElementType.toolbar, .tabBar])
    @MainActor func aContainerTheAppExposesAsABarCountsAsOne(type: XCUIElement.ElementType) {
        let tree = FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.window, size: 400, [FakeSnapshot(.other, size: 300, [
                FakeSnapshot(type, id: "test-input-own-bar", size: 60, [FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin)]),
            ])]),
        ])
        #expect(isInSystemBar(.button, identifier: "", label: "test input: contact", frame: barItemFrame, in: elementInfos(tree)))
    }

    // An element named by type and label in a bar, and the same label in the content: the content's is judged as usual.
    @MainActor private func barTree() -> FakeSnapshot {
        FakeSnapshot(.application, size: 400, [
            FakeSnapshot(.navigationBar, size: 44, [FakeSnapshot(.button, label: "test input: contact", at: barItemFrame.origin)]),
            FakeSnapshot(.button, label: "test input: contact", at: contentFrame.origin),
        ])
    }

    private let barItemFrame = CGRect(x: 300, y: 4, width: 20, height: 20)
    private let contentFrame = CGRect(x: 16, y: 200, width: 20, height: 20)
}

/// An audit issue says which identifier its element has and how many elements have it in the trees read before and after
/// that audit call: a spec's exception can name an element only by one that is its own (review 1 of #206, #208). The trees are shaped
/// as SwiftUI gave them on iOS 27.0: an identifier on a plain stack lands on each child, and a contrast issue is raised
/// on the text inside a combined element, which has none.
@Suite struct AuditIssueIdentifiers {
    @MainActor private func issue(_ element: FakeSnapshot?, before: [FakeSnapshot]? = nil, in after: [FakeSnapshot]) -> IzzyDSUITestKit.Issue {
        let tree = { elementInfos(FakeSnapshot(.application, size: 400, $0)) }
        return auditIssue(.contrast, message: "test input", element: element, before: tree(before ?? after), after: tree(after))
    }

    // #208, case 1: two controls share the identifier while the audit runs, and one is gone before the tree is read again
    @Test @MainActor func oneSharedWhileTheAuditRanIsNoNameWhicheverIsLeft() {
        let one = FakeSnapshot(.link, id: "open-link", label: "Open"), two = FakeSnapshot(.link, id: "open-link", label: "Open", at: CGPoint(x: 0, y: 50))
        #expect(issue(one, before: [one, two], in: [one]).identifierCount == 2)
        #expect(issue(two, before: [one, two], in: [one]).identifierCount == 2)
        #expect(issue(one, before: [one], in: [one, two]).identifierCount == 2)
    }

    // The element the audit judged has to be the one that was counted: one that replaced another, or moved, is not proven
    @Test @MainActor func aCountOfAnotherElementProvesNothing() {
        let one = FakeSnapshot(.link, id: "open-link", label: "Open"), two = FakeSnapshot(.link, id: "open-link", label: "Open", at: CGPoint(x: 0, y: 50))
        #expect(issue(one, before: [two], in: [one]).identifierCount == 0)
        #expect(issue(one, before: [one], in: [two]).identifierCount == 0)
        #expect(issue(one, before: [], in: [one]).identifierCount == 0)
        #expect(issue(one, before: [one], in: [one]).identifierCount == 1)
    }

    @Test @MainActor func anIdentifierOfItsOwnIsCountedOnce() {
        let link = FakeSnapshot(.link, id: "test-input.link", label: "Open")
        #expect(issue(link, in: [FakeSnapshot(.other, [link]), FakeSnapshot(.link, id: "test-input.other", label: "Open")])
            == IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input", element: "test-input.link", identifier: "test-input.link", identifierCount: 1, lookalikeCount: 0, elementNumber: 1))
    }

    // #208, case 2: a button without an identifier is printed `button:Open`, and another control has that as its own
    @Test @MainActor func anElementPrintedAsTheIdentifierIsCountedBesideIt() {
        let unnamed = FakeSnapshot(.button, label: "Open"), literal = FakeSnapshot(.link, id: "button:Open", label: "Other", at: CGPoint(x: 0, y: 50))
        let both = issue(literal, in: [unnamed, literal])
        #expect([both.identifierCount, both.lookalikeCount] == [1, 1])
        #expect(issue(literal, before: [unnamed, literal], in: [literal]).lookalikeCount == 1)
        #expect(issue(literal, in: [literal]).lookalikeCount == 0)
        // the other way round there is no identifier to be mistaken for
        #expect(issue(unnamed, in: [unnamed, literal]).lookalikeCount == 0)
        // another type, or another label, is printed otherwise
        #expect(issue(literal, in: [literal, FakeSnapshot(.link, label: "Open"), FakeSnapshot(.button, label: "open")]).lookalikeCount == 0)
    }

    @Test @MainActor func twoButtonsOfOneLabelHaveNone() {
        let one = FakeSnapshot(.button, label: "Open"), two = FakeSnapshot(.button, label: "Open", at: CGPoint(x: 0, y: 50))
        for button in [one, two] {
            #expect(issue(button, in: [one, two])
                == IzzyDSUITestKit.Issue(
                    rule: "ios/a11y-contrast", message: "test input", element: "button:Open", identifier: "", identifierCount: 0, lookalikeCount: 0,
                    elementNumber: button === one ? 1 : 2))
        }
    }

    @Test @MainActor func aSharedOneIsCountedOnEveryElementAlsoNested() {
        let inner = FakeSnapshot(.staticText, id: "test-input.card", label: "a")
        let outer = FakeSnapshot(.other, id: "test-input.card", [inner, FakeSnapshot(.staticText, id: "test-input.card", label: "b")])
        #expect(issue(inner, in: [outer]).identifierCount == 3)
    }

    @Test @MainActor func anElementOrATreeThatCouldNotBeReadProvesNothing() {
        #expect(issue(nil, in: []) == IzzyDSUITestKit.Issue(rule: "ios/a11y-contrast", message: "test input", element: "", identifier: "", identifierCount: 0, lookalikeCount: 0, elementNumber: 0))
        let link = FakeSnapshot(.link, id: "test-input.link")
        #expect(auditIssue(.contrast, message: "test input", element: link, before: [], after: []).identifierCount == 0)
    }

    // Review 1 of #219, finding 9: a reading that failed is not an element that came or went
    @Test @MainActor func aTreeThatCouldNotBeReadIsSaidAndAMissingElementIsNot() {
        let link = FakeSnapshot(.link, id: "test-input.link"), other = FakeSnapshot(.link, id: "test-input.other")
        let tree = elementInfos(FakeSnapshot(.application, size: 400, [link]))
        let said = { (before: [ElementInfo], after: [ElementInfo]) in auditIssue(.contrast, message: "test input", element: link, before: before, after: after) }
        for (before, after) in [([], tree), (tree, []), ([], [])] as [([ElementInfo], [ElementInfo])] {
            #expect(said(before, after).treeUnread == true)
            #expect(said(before, after).identifierCount == 0)
        }
        #expect(said(tree, tree).treeUnread == nil)
        #expect(issue(link, in: [other]).treeUnread == nil)
        #expect(issue(link, in: [other]).identifierCount == 0)
    }
}

/// Elements that are printed by one name are told apart by their place among all of them, failing or not (#208, case 5):
/// the number of one never changes because another one stopped failing.
@Suite struct ElementNumbers {
    @MainActor private func at(_ y: CGFloat, _ type: XCUIElement.ElementType = .button, id: String = "", label: String = "", size: CGFloat = 20) -> FakeSnapshot {
        FakeSnapshot(type, id: id, label: label, size: size, at: CGPoint(x: 0, y: y))
    }
    @MainActor private func tree(_ children: [FakeSnapshot]) -> [ElementInfo] {
        elementInfos(FakeSnapshot(.application, size: 400, children))
    }
    @MainActor private func sizes(_ children: [FakeSnapshot]) -> [[String]] {
        targetSizeIssues(tree(children), minTarget: 44).map { [$0.element, "\($0.elementNumber ?? -1)"] }
    }

    // the issue's input: two buttons without identifier or label are too small, and the first one is fixed
    @Test @MainActor func theSecondButtonKeepsItsNumberWhenTheFirstIsFixed() {
        #expect(sizes([at(0), at(50)]) == [["button:", "1"], ["button:", "2"]])
        #expect(sizes([at(0, size: 44), at(50)]) == [["button:", "2"]])
        #expect(sizes([at(0), at(50, size: 44)]) == [["button:", "1"]])
    }

    @Test @MainActor func soDoesTheSecondElementOfAnAuditInWhateverOrderItsIssuesCome() {
        let one = at(0, .staticText, label: "low"), two = at(50, .staticText, label: "low")
        let number = { (e: FakeSnapshot, infos: [ElementInfo]) in auditIssue(.contrast, message: "test input", element: e, before: infos, after: infos).elementNumber }
        #expect([number(two, tree([one, two])), number(one, tree([one, two]))] == [2, 1])
    }

    // of an element that is not in the tree, or that another one equals in all a snapshot says, the number is not known
    @Test @MainActor func anElementThatCannotBeToldApartHasNoNumber() {
        let one = at(0, label: "Open"), same = at(0, label: "Open"), moved = at(60, label: "Open")
        let number = { (e: FakeSnapshot?, infos: [ElementInfo]) in auditIssue(.contrast, message: "test input", element: e, before: infos, after: infos).elementNumber }
        #expect([number(one, tree([one, same])), number(moved, tree([one])), number(one, []), number(nil, tree([one]))] == [0, 0, 0, 0])
    }

    // an identifier shared by the children of a stack, whatever they are, and a name an element has as its own
    @Test @MainActor func countsWhatIsPrintedAndPassesOverAnElementsOwnName() {
        let shared = tree([at(0, .staticText, id: "row"), at(50, .image, id: "row"), at(100, .staticText, label: "row")])
        #expect(shared.indices.map { elementNumber(at: $0, in: shared) } == [1, 1, 2, 1])
        let literal = tree([at(0, id: "row"), at(50, id: "row"), at(100, id: "row"), at(150, id: "row (2)"), at(200, id: "row (4)"), at(250, id: "row (03)"), at(300, id: "row (99999999999999999999)")])
        #expect(literal.indices.dropFirst().map { elementNumber(at: $0, in: literal) } == [1, 3, 5, 1, 1, 1, 1])
        // a button labelled ` (2)` is printed as the second unnamed one would be
        let label = tree([at(0), at(50), at(100, label: " (2)")])
        #expect(label.indices.dropFirst().map { elementNumber(at: $0, in: label) } == [1, 3, 1])
    }

    // Review 1 of #219, finding 4: the number is the place in the tree, depth first, wherever the elements are drawn; those at
    // one place follow the tree too. Two runs of one state have one tree, and so one numbering.
    @Test @MainActor func twoRunsOfOneTreeNumberItAlike() {
        let run = {
            self.tree([
                self.at(100, label: "a"),
                FakeSnapshot(.other, size: 400, [self.at(200, label: "b"), self.at(0, label: "a"), FakeSnapshot(.other, size: 400, [self.at(50, label: "a")])]),
                self.at(0, label: "a"), self.at(200, label: "b"),
            ])
        }
        let numbers = { (infos: [ElementInfo]) in infos.indices.filter { infos[$0].elementType == .button }.map { "\(infos[$0].label)\(elementNumber(at: $0, in: infos))" } }
        #expect(numbers(run()) == ["a1", "b1", "a2", "a3", "a4", "b2"])
        #expect(numbers(run()) == numbers(run()))
    }

    @Test func aMissingFontHasItsOwnName() {
        #expect(fontIssues(["test input: Font"]).map(\.elementNumber) == [1])
    }
}

@Suite struct AuditRuleNames {
    @Test func namesEveryDocumentedAuditType() {
        #expect(auditRuleName(.contrast) == "ios/a11y-contrast")
        #expect(auditRuleName(.elementDetection) == "ios/a11y-element-detection")
        #expect(auditRuleName(.hitRegion) == "ios/a11y-hit-region")
        #expect(auditRuleName(.sufficientElementDescription) == "ios/a11y-sufficient-element-description")
        #expect(auditRuleName(.dynamicType) == "ios/a11y-dynamic-type")
        #expect(auditRuleName(.textClipped) == "ios/a11y-text-clipped")
        #expect(auditRuleName(.trait) == "ios/a11y-trait")
        // .action and .parentChild exist only in the macOS SDK (XCUIAccessibilityAuditTypes.h): an iOS audit never runs them
        #expect(auditRuleName(XCUIAccessibilityAuditType(rawValue: 1 << 32)) == "ios/a11y-raw-4294967296")
        #expect(auditRuleName(XCUIAccessibilityAuditType(rawValue: 1 << 33)) == "ios/a11y-raw-8589934592")
    }

    @Test func anUnknownTypeKeepsItsRawValue() {
        #expect(auditRuleName(XCUIAccessibilityAuditType(rawValue: 1 << 20)) == "ios/a11y-raw-1048576")
        #expect(auditRuleName([.contrast, .trait]) == "ios/a11y-raw-262145")
    }
}

@Suite struct AuditSelection {
    @Test func theSystemTextSizeGetsTheFullAudit() {
        #expect(auditTypes(expectedCanvas: "izzy-ds.canvas|scheme=light|contrast=standard|size=large|dir=ltr|fonts=ok") == .all)
    }

    @Test func aPinnedTextSizeLeavesOutDynamicType() {
        let types = auditTypes(expectedCanvas: "izzy-ds.canvas|scheme=dark|contrast=increased|size=accessibility5|dir=rtl|fonts=ok")
        #expect(types == XCUIAccessibilityAuditType.all.subtracting(.dynamicType))
        #expect(!types.contains(.dynamicType))
        #expect(types.contains(.contrast))
    }

    @Test func everyNameInAuditsHasARuleAndEveryRuleHasAName() {
        // one table names a type in the report's `audits` and in a finding's rule id, so the two can't drift
        #expect(auditTypeTable.count == 7)
        for (bit, name) in auditTypeTable {
            let type = XCUIAccessibilityAuditType(rawValue: bit)
            #expect(auditNames(type) == [name])
            #expect(auditRuleName(type) == "ios/a11y-\(name)")
        }
        #expect(auditNames(.all) == auditTypeTable.map(\.name))
    }

    @Test func theReportNamesTheTypesThatRan() {
        #expect(auditNames(.all) == ["contrast", "element-detection", "hit-region", "sufficient-element-description", "dynamic-type", "text-clipped", "trait"])
        #expect(auditNames(XCUIAccessibilityAuditType.all.subtracting(.dynamicType)) == ["contrast", "element-detection", "hit-region", "sufficient-element-description", "text-clipped", "trait"])
        #expect(auditNames([.contrast]) == ["contrast"])
    }
}

@Suite struct CanvasMatch {
    let expected = "izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=ok"

    @Test func theSameCanvasIsApplied() {
        #expect(checkCanvas(expected: expected, got: expected) == .applied(missingFonts: []))
    }

    @Test func missingFontsAreAnIssueNotAMismatch() {
        let got = "izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=missing:Test Sans A,Test Sans B"
        #expect(checkCanvas(expected: expected, got: got) == .applied(missingFonts: ["Test Sans A", "Test Sans B"]))
        #expect(fontIssues(["Test Sans A"]) == [IzzyDSUITestKit.Issue(rule: "ios/font-not-registered", message: "Test Sans A is not in UIFont.familyNames", element: "Test Sans A", elementNumber: 1)])
    }

    @Test func anotherTraitIsAMismatch() {
        let got = "izzy-ds.canvas|state=Button/disabled|scheme=light|contrast=standard|size=accessibility5|dir=rtl|fonts=ok"
        #expect(checkCanvas(expected: expected, got: got) == .notApplied(detail: "gallery config not applied: expected \(expected), got \(got)"))
    }

    @Test func anUnknownStateOrNoCanvasIsAMismatch() {
        #expect(checkCanvas(expected: expected, got: "izzy-ds.canvas|unknown-state") == .notApplied(detail: "gallery config not applied: expected \(expected), got izzy-ds.canvas|unknown-state"))
        #expect(checkCanvas(expected: expected, got: nil) == .notApplied(detail: "gallery config not applied: expected \(expected), got no canvas within 15 s"))
    }

    @Test func theWaitMatchesEverythingBeforeTheFonts() {
        #expect(canvasPrefix(expected) == "izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=standard|size=accessibility5|dir=rtl|fonts=")
    }
}
