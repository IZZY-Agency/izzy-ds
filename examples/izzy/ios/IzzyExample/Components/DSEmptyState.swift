import DSTokens
import SwiftUI

/// EmptyState (specs/patterns/empty-state.md): a message where content is missing, after izzy.agency's 404 page: the
/// label (a heading), the description and a primary Button, centred. Built on the system's `ContentUnavailableView`.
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
        ContentUnavailableView {
            Text(label)
                .font(Font.ds.eyebrow)
                .tracking(DS.LetterSpacing.eyebrow)
                .textCase(.uppercase)
                .foregroundStyle(Color.ds.textMuted)
                .accessibilityAddTraits(.isHeader)
        } description: {
            Text(description)
                .font(Font.ds.body)
                .foregroundStyle(Color.ds.textBody)
                .fixedSize(horizontal: false, vertical: true)
        } actions: {
            DSButton(label: actionLabel, action: action)
        }
        .padding(.horizontal, DS.Space.pageGutter)
        .padding(.vertical, DS.Space.stackXl)
    }
}
