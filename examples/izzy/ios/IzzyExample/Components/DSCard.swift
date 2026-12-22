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
            }
            .buttonStyle(CardLinkStyle(hovered: hovered))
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

/// The card's "VIEW DETAILS" link, after the site's `.btn-secondary`: underlined, upper case, `color.text.muted`, amber
/// while the card is hovered, at least 44 pt each way, with the focus ring outside it when it has the focus.
private struct CardLinkStyle: ButtonStyle {
    let hovered: Bool

    func makeBody(configuration: Configuration) -> some View {
        CardLinkBody(configuration: configuration, hovered: hovered)
    }
}

private struct CardLinkBody: View {
    let configuration: ButtonStyleConfiguration
    let hovered: Bool
    @Environment(\.isFocused) private var isFocused

    var body: some View {
        configuration.label
            .font(Font.ds.label)
            .fontWeight(.regular)
            // Kerning, not tracking: tracking adds space after the last letter that SwiftUI leaves out of the width.
            .kerning(DS.LetterSpacing.label)
            .textCase(.uppercase)
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .overlay(alignment: .bottom) {
                Rectangle().frame(height: DS.Border.widthDefault)
            }
            .foregroundStyle(hovered ? Color.ds.textLink : Color.ds.textMuted)
            .frame(minWidth: DS.Size.targetIos, minHeight: DS.Size.targetIos, alignment: .leading)
            .contentShape(Rectangle())
            .overlay {
                if isFocused {
                    // as the web outline: the offset is the clear gap between the link and the ring
                    Rectangle()
                        .strokeBorder(Color.ds.focusRing, lineWidth: DS.Focus.ringWidth)
                        .padding(-DS.Focus.ringOffset)
                        .padding(-DS.Focus.ringWidth)
                        .allowsHitTesting(false)
                }
            }
    }
}
