import DSTokens
import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The TextField states of specs/components/text-field.md: the empty email field with its prompt and note, and focused.
enum TextFieldGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("TextField", "default") { EmailField() },
        IzzyGalleryState("TextField", "focus") {
            EmailField()
                .environment(\.dsInteractionState, .focus)
        },
    ]
}

private struct EmailField: View {
    @State private var email = ""

    var body: some View {
        DSTextField(
            label: LocalizedStringResource("footer.newsletter.emailLabel"),
            prompt: LocalizedStringResource("footer.newsletter.placeholder"),
            help: LocalizedStringResource("footer.newsletter.note"),
            text: $email
        )
        .padding(.horizontal, DS.Space.pageGutter)
    }
}
#endif
