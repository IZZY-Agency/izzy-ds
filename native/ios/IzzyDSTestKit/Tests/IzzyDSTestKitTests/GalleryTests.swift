// The gallery's internals exist only in debug builds (#if DEBUG): ReleaseShellTests covers a release build.
#if DEBUG
import SwiftUI
import Testing
@testable import IzzyDSGallery

@Suite struct CanvasIdentifierFormat {
    @Test func reportsEveryTraitTheEnvironmentSees() {
        let id = CanvasIdentifier.make(key: "Button/disabled", scheme: .dark, contrast: .increased, size: .accessibility5, direction: .rightToLeft, missingFonts: [])
        #expect(id == "izzy-ds.canvas|state=Button/disabled|scheme=dark|contrast=increased|size=accessibility5|dir=rtl|fonts=ok")
    }

    @Test func sortsAndJoinsTheMissingFonts() {
        // test input: font family names
        let id = CanvasIdentifier.make(key: "Button/default", scheme: .light, contrast: .standard, size: .large, direction: .leftToRight, missingFonts: ["Test Sans B", "Test Sans A"])
        #expect(id == "izzy-ds.canvas|state=Button/default|scheme=light|contrast=standard|size=large|dir=ltr|fonts=missing:Test Sans A,Test Sans B")
    }

    @Test func namesAnUnknownState() {
        #expect(CanvasIdentifier.unknownState == "izzy-ds.canvas|unknown-state")
    }
}

@Suite struct GalleryHostSelection {
    // test input: component and state names
    let states = [
        IzzyGalleryState("Button", "default") { Text(verbatim: "test input") },
        IzzyGalleryState("Button", "disabled") { Text(verbatim: "test input") },
    ]

    @Test func findsTheStateByItsKey() throws {
        let found = try #require(GalleryHost.select(states, key: "Button/default"))
        #expect(found.component == "Button")
        #expect(found.state == "default")
    }

    @Test func givesNilForAnUnknownKey() {
        #expect(GalleryHost.select(states, key: "Button/pressed") == nil)
        #expect(GalleryHost.select(states, key: "Button") == nil)
    }
}

@Suite struct GalleryLaunchInput {
    // test input: the launch arguments as they land in UserDefaults' argument domain
    @Test func readsTheTraitsAskedFor() {
        let input = GalleryInput(arguments: [
            "izzy-ds-gallery": "Button/default", "izzy-ds-style": "dark", "izzy-ds-contrast": "high",
            "izzy-ds-text-size": "largest", "izzy-ds-direction": "rtl",
        ])
        #expect(input?.key == "Button/default")
        #expect(input?.style == .dark)
        #expect(input?.contrast == .high)
        #expect(input?.contentSize == .accessibilityExtraExtraExtraLarge)
        #expect(input?.direction == .rightToLeft)
    }

    // T04: left-to-right is asked for, not left to the locale
    @Test func readsLeftToRightToo() {
        let input = GalleryInput(arguments: ["izzy-ds-gallery": "Button/default", "izzy-ds-direction": "ltr"])
        #expect(input?.direction == .leftToRight)
    }

    @Test func defaultsToLightNormalAndTheSystemTextSize() {
        let input = GalleryInput(arguments: ["izzy-ds-gallery": "Button/default"])
        #expect(input?.style == .light)
        #expect(input?.contrast == .normal)
        // not pinned: a pinned size makes the audit's Dynamic Type probe flag every text (seen on iOS 27.0)
        #expect(input != nil)
        #expect(input?.contentSize == nil)
        #expect(input?.direction == nil)
    }

    @Test func isAbsentWithoutTheGalleryKey() {
        #expect(GalleryInput(arguments: ["izzy-ds-style": "dark"]) == nil)
    }

    // T13: a value saved in the app's persistent defaults never opens the gallery
    @Test func aPersistedKeyAloneChangesNothing() {
        let key = "izzy-ds-gallery"
        UserDefaults.standard.set("Button/default", forKey: key)
        defer { UserDefaults.standard.removeObject(forKey: key) }
        #expect(UserDefaults.standard.string(forKey: key) == "Button/default")
        #expect(GalleryInput.fromLaunchArguments() == nil)
    }

    @Test func theLaunchSourceIsTheArgumentDomain() {
        #expect(GalleryInput.launchDomain == UserDefaults.argumentDomain)
    }
}

// test input: a state whose view records the layout direction SwiftUI gives it.
private struct DirectionTestInputProbe: View {
    @MainActor static var seen: [LayoutDirection] = []
    @Environment(\.layoutDirection) private var direction
    var body: some View { Color.clear.onAppear { Self.seen.append(direction) } }
}

private enum DirectionTestInputRegistry: IzzyGalleryRegistry {
    static let states: [IzzyGalleryState] = [IzzyGalleryState("Probe", "direction") { DirectionTestInputProbe() }]
}

// U14: both halves of the direction, each seen on its own. This test process has no window scene, so the UIKit
// half is applied to a window's trait overrides here; that every scene gets it is the real run's proof.
@Suite(.serialized) @MainActor struct GalleryDirection {
    private let cases: [(argument: String, swiftUI: LayoutDirection, uiKit: UIUserInterfaceLayoutDirection)] = [
        ("rtl", .rightToLeft, .rightToLeft), ("ltr", .leftToRight, .leftToRight),
    ]

    private func input(_ direction: String) throws -> GalleryInput {
        try #require(GalleryInput(arguments: ["izzy-ds-gallery": "Probe/direction", "izzy-ds-direction": direction]))
    }

    @Test func theGalleryGivesItsStateTheRequestedSwiftUIDirection() async throws {
        for expected in cases {
            DirectionTestInputProbe.seen = []
            let inherited: LayoutDirection = expected.swiftUI == .leftToRight ? .rightToLeft : .leftToRight
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
            window.rootViewController = UIHostingController(
                rootView: GalleryScreen<DirectionTestInputRegistry>(input: try input(expected.argument))
                    .environment(\.layoutDirection, inherited))
            window.isHidden = false
            window.layoutIfNeeded()
            for _ in 0..<100 where DirectionTestInputProbe.seen.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
            #expect(DirectionTestInputProbe.seen == [expected.swiftUI], "\(expected.argument)")
            window.isHidden = true
        }
    }

    @Test func theTraitOverrideGivesUIKitTheRequestedDirection() throws {
        for expected in cases {
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 480))
            window.traitOverrides.layoutDirection = expected.argument == "ltr" ? .rightToLeft : .leftToRight
            Traits.apply(try input(expected.argument), to: &window.traitOverrides)
            let controller = UIViewController()
            window.rootViewController = controller
            window.isHidden = false
            window.layoutIfNeeded()
            #expect(controller.view.effectiveUserInterfaceLayoutDirection == expected.uiKit, "\(expected.argument)")
            window.isHidden = true
        }
    }
}

// T03: the documented stored registry compiles in a Swift 6 module
enum StoredTestInputRegistry: IzzyGalleryRegistry {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Button", "default") { Text(verbatim: "test input") },
    ]
}

@Suite struct StoredRegistry {
    @Test func aStoredRegistryIsUsable() {
        #expect(StoredTestInputRegistry.states.map(\.state) == ["default"])
    }
}
#endif
