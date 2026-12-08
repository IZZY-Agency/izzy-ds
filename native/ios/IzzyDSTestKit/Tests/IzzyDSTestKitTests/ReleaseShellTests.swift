import SwiftUI
import Testing
import IzzyDSGallery

// test input: a registry in the documented form, as an app writes it (T03, T12): the states exist only in debug builds.
enum ShellTestInputRegistry: IzzyGalleryRegistry {
    #if DEBUG
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Button", "default") { Text(verbatim: "test input") },
    ]
    #else
    static let states: [IzzyGalleryState] = []
    #endif
}

/// Uses only the public shell, so it builds and runs in a release configuration too (T15).
@MainActor
@Suite struct PublicShell {
    @Test func theModifierCompilesAgainstTheShell() {
        let view = Text(verbatim: "test input").izzyDSGallery(ShellTestInputRegistry.self)
        #if DEBUG
        #expect(!(view is Text))
        #expect(ShellTestInputRegistry.states.count == 1)
        #else
        // release: the modifier is the view itself, and the documented registry is empty
        #expect(view is Text)
        #expect(ShellTestInputRegistry.states.isEmpty)
        #endif
    }
}
