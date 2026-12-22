import DSTokens
import SwiftUI

/// Card (specs/components/card.md): one service, after izzy.agency's services list (its number, title and subtitle) on
/// the bordered card of its product grid. The number is decoration: VoiceOver reads the title, a heading, then the
/// subtitle. With a pointer (iPadOS), hovering turns the title amber, as the site's card does.
struct DSCard: View {
    let num: Int
    let title: LocalizedStringResource
    let subtitle: LocalizedStringResource
    @Environment(\.dsInteractionState) private var forced
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovered = false

    private var hovered: Bool { isHovered || forced == .hover }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.stackXs) {
            Text(num, format: .number.precision(.integerLength(3)).grouping(.never))
                .font(Font.ds.label)
                .fontWeight(.regular)
                .tracking(DS.LetterSpacing.nav)
                .foregroundStyle(Color.ds.textLink)
                .accessibilityHidden(true)
            Text(title)
                .font(Font.ds.title)
                .foregroundStyle(hovered ? Color.ds.textLink : Color.ds.textDefault)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .font(Font.ds.body)
                .foregroundStyle(Color.ds.textBody)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DS.Space.stackXl)
        .background(Color.ds.surfacePage, in: RoundedRectangle(cornerRadius: DS.Radius.surface))
        .overlay {
            RoundedRectangle(cornerRadius: DS.Radius.surface)
                .strokeBorder(Color.ds.borderDivider, lineWidth: DS.Border.widthDefault)
        }
        .onHover { isHovered = $0 }
        .animation(reduceMotion ? nil : .easeOut(duration: DS.Motion.durationColor), value: hovered)
        .accessibilityElement(children: .combine)
    }
}
