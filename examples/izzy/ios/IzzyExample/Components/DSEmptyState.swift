import DSTokens
import SwiftUI

/// EmptyState (specs/patterns/empty-state.md): a message where content is missing, after izzy.agency's 404 page: the
/// label (a heading), the description and a primary Button, centred. A plain column: the system's
/// `ContentUnavailableView` shrank its text when a long translation did not fit, which Apple's audit reports as Dynamic
/// Type partially unsupported and text clipped.
struct DSEmptyState: View {
    let label: LocalizedStringResource
    let description: LocalizedStringResource
    let actionLabel: LocalizedStringResource
    let action: () -> Void

    var body: some View {
        // Centred while it fits; scrolls when a large text size or a long translation makes it taller than the screen.
        ViewThatFits(in: .vertical) {
            content
            ScrollView { content }
        }
    }

    private var content: some View {
        VStack(spacing: DS.Space.stackMd) {
            Text(label)
                .font(Font.ds.eyebrow)
                .kerning(DS.LetterSpacing.eyebrow)
                .textCase(.uppercase)
                .foregroundStyle(Color.ds.textMuted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(description)
                .font(Font.ds.body)
                .foregroundStyle(Color.ds.textBody)
                .fixedSize(horizontal: false, vertical: true)
            DSButton(label: actionLabel, action: action)
        }
        .multilineTextAlignment(.center)
        .frame(maxWidth: .infinity)
        .padding(.horizontal, DS.Space.pageGutter)
        .padding(.vertical, DS.Space.stackXl)
    }
}
