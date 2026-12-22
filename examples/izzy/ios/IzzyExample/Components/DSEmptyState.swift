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
        // Always a scroll view, centred while the content is shorter than the screen, so a large text size or a long
        // translation scrolls. Switching between a plain and a scrolling layout (`ViewThatFits`) as the text grew
        // made Apple's audit report Dynamic Type as partially unsupported, and a centred column without the scroll
        // view placed the Button off the pixel grid, a pixel under 44 pt.
        GeometryReader { proxy in
            ScrollView {
                content.frame(minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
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
