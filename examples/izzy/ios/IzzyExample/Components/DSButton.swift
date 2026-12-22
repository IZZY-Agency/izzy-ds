import DSTokens
import SwiftUI

/// Button (specs/components/button.md): the action of a screen, after izzy.agency's `.btn-primary` and
/// `.btn-secondary`. The label comes from the String Catalog; while `isLoading` it reads "SENDING…" and the button is
/// disabled, as the site's contact form does while it sends.
struct DSButton: View {
    enum Variant: Sendable {
        case primary
        case secondary
    }

    let label: LocalizedStringResource
    var variant: Variant = .primary
    var isLoading = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(isLoading ? LocalizedStringResource("contactPage.formSending") : label)
                // here, not in the style: the case reaches the whole accessibility element, and the Card's link,
                // drawn by the same style, has the service's title as its value
                .textCase(.uppercase)
        }
        .buttonStyle(DSButtonStyle(variant: variant))
        .disabled(isLoading)
    }
}

/// The two looks of the site's buttons; the Card's "VIEW DETAILS" link is the site's `.btn-secondary` too, so it is
/// drawn by the same style. The style leaves the label's case alone: a caller upper-cases its own text, as `DSButton`
/// does, or passes catalog text already in capitals, as the Card's "VIEW DETAILS". A control that only opens a page is a
/// `Link` with this style, not a `DSButton`; the navigation bar's contact link is the system's `Link`, with no style of
/// ours.
struct DSButtonStyle: ButtonStyle {
    let variant: DSButton.Variant

    func makeBody(configuration: Configuration) -> some View {
        DSButtonBody(configuration: configuration, variant: variant)
    }
}

private struct DSButtonBody: View {
    let configuration: ButtonStyleConfiguration
    let variant: DSButton.Variant
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFocused) private var isFocused
    @Environment(\.dsInteractionState) private var forced
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovered = false

    private var pressed: Bool { configuration.isPressed || forced == .pressed }
    private var focused: Bool { isFocused || forced == .focus }
    private var hovered: Bool { isHovered || forced == .hover }

    var body: some View {
        styledLabel
            .opacity(isEnabled ? 1 : 0.5)
            .overlay {
                if focused {
                    // as the web outline: the offset is the clear gap between the button and the ring
                    Rectangle()
                        .strokeBorder(Color.ds.focusRing, lineWidth: DS.Focus.ringWidth)
                        .padding(-DS.Focus.ringOffset)
                        .padding(-DS.Focus.ringWidth)
                        .allowsHitTesting(false)
                }
            }
            .contentShape(Rectangle())
            .onHover { isHovered = $0 }
            .animation(reduceMotion ? nil : .easeOut(duration: DS.Motion.durationColor), value: hovered)
            .animation(reduceMotion ? nil : .easeOut(duration: DS.Motion.durationColor), value: pressed)
    }

    @ViewBuilder private var styledLabel: some View {
        switch variant {
        case .primary:
            configuration.label
                .font(Font.ds.label)
                .kerning(DS.LetterSpacing.label)
                .multilineTextAlignment(.center)
                .foregroundStyle(Color.ds.textOnAction)
                .padding(.horizontal, DS.Space.inlineMd)
                .padding(.vertical, DS.Space.inlineXs)
                .frame(minHeight: DS.Size.targetIos)
                // The 0.97 press scales the fill only: a scaled label is drawn outside its own frame, which Apple's
                // audit reports as clipped text.
                .background {
                    RoundedRectangle(cornerRadius: DS.Radius.control)
                        .fill(Color.ds.actionPrimary)
                        .scaleEffect(pressed ? 0.97 : 1)
                }
                .opacity(hovered ? 0.88 : 1)
        case .secondary:
            configuration.label
                .font(Font.ds.label)
                .fontWeight(.regular)
                // Kerning, not tracking: tracking also adds the spacing after the last letter, which SwiftUI leaves out
                // of the label's width, and Apple's audit then finds the label clipped.
                .kerning(DS.LetterSpacing.label)
                .multilineTextAlignment(.center)
                // sized to its full height: a long label wraps rather than clips
                .fixedSize(horizontal: false, vertical: true)
                // as the site's `.btn-secondary` (`padding: 0 0 4px`, its line at the bottom): the underline sits 4 pt
                // under the text
                .padding(.bottom, DS.Space.inlineXs)
                // The underline is drawn in the label's colour: the style is set after the overlay so it reaches both.
                .overlay(alignment: .bottom) {
                    Rectangle().frame(height: DS.Border.widthDefault)
                }
                .foregroundStyle(hovered ? Color.ds.textLink : Color.ds.textMuted)
                .frame(minWidth: DS.Size.targetIos, minHeight: DS.Size.targetIos)
        }
    }
}
