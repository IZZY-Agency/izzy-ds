import DSTokens
import SwiftUI

/// Card (specs/components/card.md): one service, after izzy.agency's services list (its number, title, subtitle and
/// "VIEW DETAILS" link) on the bordered card of its product grid. The number is decoration: VoiceOver reads the title,
/// a heading, then the subtitle, then the link, named by its text, with the title as its value. A tap anywhere on the card
/// follows the link, as on the site, except on the subtitle, which stays selectable text. With a pointer (iPadOS),
/// hovering the card turns the title and the link amber, as the site's card does.
struct DSCard: View {
    let num: Int
    let title: LocalizedStringResource
    let subtitle: LocalizedStringResource
    let page: URL
    @Environment(\.openURL) private var openURL
    @Environment(\.dsInteractionState) private var forced
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovered = false

    private var hovered: Bool { isHovered || forced == .hover }
    private let viewDetails: LocalizedStringResource = "accordion.viewDetails"

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.stackXs) {
            Text(num, format: .number.precision(.integerLength(3)).grouping(.never))
                .font(Font.ds.label)
                .fontWeight(.regular)
                .tracking(DS.LetterSpacing.nav)
                .foregroundStyle(Color.ds.textLink)
                .accessibilityHidden(true)
                // the site's own number: the same digits in every locale
                .environment(\.locale, Locale(identifier: "en_US_POSIX"))
            Text(title)
                .font(Font.ds.title)
                .foregroundStyle(hovered ? Color.ds.textLink : Color.ds.textDefault)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .font(Font.ds.body)
                .foregroundStyle(Color.ds.textBody)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                // outside the card's tap area, as on the site: a tap here selects nothing and opens nothing. The shape
                // keeps that to the subtitle's own box; without it the empty gesture took taps from the title down.
                .contentShape(Rectangle())
                .onTapGesture {}
            Button {
                openURL(page)
            } label: {
                Text(viewDetails)
                    // the card is aligned to the start: a wrapped link stays there (the Button's style centres)
                    .multilineTextAlignment(.leading)
            }
            // the site's `.btn-secondary`, as the Button's secondary; amber while the card is hovered
            .buttonStyle(DSButtonStyle(variant: .secondary))
            .environment(\.dsInteractionState, hovered ? .hover : nil)
            // named by its visible text (WCAG 2.5.3); the service's title is its value, read right after the name.
            // The web card names its link with both; composing a label from two views needs iOS 18, and the app's
            // floor is iOS 17.
            .accessibilityValue(Text(title))
            .accessibilityRemoveTraits(.isButton)
            .accessibilityAddTraits(.isLink)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DS.Space.stackXl)
        .contentShape(Rectangle())
        .onTapGesture { openURL(page) }
        .background(Color.ds.surfacePage, in: RoundedRectangle(cornerRadius: DS.Radius.surface))
        .overlay {
            RoundedRectangle(cornerRadius: DS.Radius.surface)
                .strokeBorder(Color.ds.borderDivider, lineWidth: DS.Border.widthDefault)
        }
        .onHover { isHovered = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Motion.durationColor), value: hovered)
        .accessibilityElement(children: .contain)
    }
}
