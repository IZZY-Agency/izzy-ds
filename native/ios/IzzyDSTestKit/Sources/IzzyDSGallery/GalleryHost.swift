#if DEBUG
import SwiftUI
import UIKit

enum GalleryHost {
    /// The state whose `<component>/<state>` equals `key`, or nil.
    static func select(_ states: [IzzyGalleryState], key: String) -> IzzyGalleryState? {
        states.first { "\($0.component)/\($0.state)" == key }
    }
}

/// Applies the requested traits to every connected scene, then shows the canvas.
struct GalleryScreen<R: IzzyGalleryRegistry>: View {
    let input: GalleryInput
    @State private var applied = false
    @Environment(\.layoutDirection) private var inheritedDirection

    var body: some View {
        Group {
            if applied {
                GalleryCanvas<R>(state: GalleryHost.select(R.states, key: input.key))
            } else {
                Color.clear
            }
        }
        // The runner screenshots the whole canvas, so the status bar's clock must not be in it.
        .statusBarHidden(true)
        // Applied for both values, so a right-to-left locale can't turn a left-to-right unit around.
        .environment(\.layoutDirection, input.direction.map(Traits.swiftUIDirection) ?? inheritedDirection)
        .onAppear {
            Traits.apply(input)
            applied = true
        }
    }
}

/// The state on the registry's background. Its accessibility identifier reports what the
/// SwiftUI environment actually sees, so the runner can tell a configuration that didn't apply.
struct GalleryCanvas<R: IzzyGalleryRegistry>: View {
    let state: IzzyGalleryState?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        // A SwiftUI accessibility container's frame is the union of its children's frames, so the
        // full-screen background inside it makes the canvas the whole window: the runner's screenshot.
        ZStack {
            R.background.ignoresSafeArea()
            if let state {
                state.content()
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
    }

    private var identifier: String {
        guard let state else { return CanvasIdentifier.unknownState }
        let installed = Set(UIFont.familyNames)
        return CanvasIdentifier.make(
            key: "\(state.component)/\(state.state)",
            scheme: scheme,
            contrast: contrast,
            size: size,
            direction: direction,
            missingFonts: R.requiredFonts.filter { !installed.contains($0) }
        )
    }
}
#endif
