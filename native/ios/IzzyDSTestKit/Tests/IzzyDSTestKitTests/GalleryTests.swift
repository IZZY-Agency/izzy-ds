import SwiftUI
import Testing
@testable import IzzyDSGallery

@Suite struct CanvasIdentifierFormat {
    @Test func reportsEveryTraitTheEnvironmentSees() {
        let id = CanvasIdentifier.make(scheme: .dark, contrast: .increased, size: .accessibility5, direction: .rightToLeft, missingFonts: [])
        #expect(id == "izzy-ds.canvas|scheme=dark|contrast=increased|size=accessibility5|dir=rtl|fonts=ok")
    }

    @Test func sortsAndJoinsTheMissingFonts() {
        // test input: font family names
        let id = CanvasIdentifier.make(scheme: .light, contrast: .standard, size: .large, direction: .leftToRight, missingFonts: ["Test Sans B", "Test Sans A"])
        #expect(id == "izzy-ds.canvas|scheme=light|contrast=standard|size=large|dir=ltr|fonts=missing:Test Sans A,Test Sans B")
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
    @Test func readsTheTraitsAskedFor() {
        // test input: the launch arguments arrive as UserDefaults keys (NSArgumentDomain)
        let defaults = UserDefaults(suiteName: "izzy-ds-test-input-\(UUID().uuidString)")!
        defaults.set("Button/default", forKey: "izzy-ds-gallery")
        defaults.set("dark", forKey: "izzy-ds-style")
        defaults.set("high", forKey: "izzy-ds-contrast")
        defaults.set("largest", forKey: "izzy-ds-text-size")
        let input = GalleryInput(defaults: defaults)
        #expect(input?.key == "Button/default")
        #expect(input?.style == .dark)
        #expect(input?.contrast == .high)
        #expect(input?.contentSize == .accessibilityExtraExtraExtraLarge)
    }

    @Test func defaultsToLightNormalAndTheSystemTextSize() {
        let defaults = UserDefaults(suiteName: "izzy-ds-test-input-\(UUID().uuidString)")!
        defaults.set("Button/default", forKey: "izzy-ds-gallery")
        let input = GalleryInput(defaults: defaults)
        #expect(input?.style == .light)
        #expect(input?.contrast == .normal)
        // not pinned: a pinned size makes the audit's Dynamic Type probe flag every text (seen on iOS 27.0)
        #expect(input != nil)
        #expect(input?.contentSize == nil)
    }

    @Test func isAbsentWithoutTheGalleryKey() {
        let defaults = UserDefaults(suiteName: "izzy-ds-test-input-\(UUID().uuidString)")!
        defaults.set("dark", forKey: "izzy-ds-style")
        #expect(GalleryInput(defaults: defaults) == nil)
    }
}
