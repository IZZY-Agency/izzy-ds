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

    // T04: left-to-right is applied, not inherited from the locale
    @Test func appliesLeftToRightToo() {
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
