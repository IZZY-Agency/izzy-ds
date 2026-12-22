import DSTokens
import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The Button states of specs/components/button.md. The interaction states a snapshot can't reach by touch are forced
/// through `dsInteractionState`, on one button each.
enum ButtonGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Button", "default") { ButtonPair() },
        IzzyGalleryState("Button", "hover") { ButtonPair(primary: .hover)},
        IzzyGalleryState("Button", "hover-secondary") { ButtonPair(secondary: .hover)},
        IzzyGalleryState("Button", "focus") { ButtonPair(primary: .focus)},
        IzzyGalleryState("Button", "focus-secondary") { ButtonPair(secondary: .focus)},
        IzzyGalleryState("Button", "pressed") { ButtonPair(primary: .pressed) },
        IzzyGalleryState("Button", "disabled") {
            DSButton(label: LocalizedStringResource("hero.ctaPrimary")) {}
                .disabled(true)
                .padding(.horizontal, DS.Space.pageGutter)
        },
        IzzyGalleryState("Button", "loading") {
            DSButton(label: LocalizedStringResource("hero.ctaPrimary"), isLoading: true) {}
                .padding(.horizontal, DS.Space.pageGutter)
        },
    ]
}

/// The two variants as the 404 screen pairs them: the primary "GO HOME", the secondary "BOOK A SCOPING CALL".
private struct ButtonPair: View {
    var primary: DSInteractionState?
    var secondary: DSInteractionState?

    var body: some View {
        VStack(spacing: DS.Space.inlineMd) {
            DSButton(label: LocalizedStringResource("error.404.goHome")) {}
                .environment(\.dsInteractionState, primary)
            DSButton(label: LocalizedStringResource("hero.ctaPrimary"), variant: .secondary) {}
                .environment(\.dsInteractionState, secondary)
        }
        .padding(.horizontal, DS.Space.pageGutter)
    }
}
#endif
