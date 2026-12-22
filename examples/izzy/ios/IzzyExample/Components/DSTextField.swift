import DSTokens
import SwiftUI

/// TextField (specs/components/text-field.md): an email field after izzy.agency's newsletter form, its label above the
/// field and its note (or its error) below. The field's accessible name is the label; the prompt is a hint. An email
/// address reads left to right in every locale.
struct DSTextField: View {
    let label: LocalizedStringResource
    let prompt: LocalizedStringResource
    var help: LocalizedStringResource?
    var error: LocalizedStringResource?
    @Binding var text: String
    @FocusState private var isFocused: Bool
    @Environment(\.dsInteractionState) private var forced
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var focused: Bool { isFocused || forced == .focus }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Space.stackXs) {
            Text(label)
                .font(Font.ds.label)
                .fontWeight(.regular)
                .tracking(DS.LetterSpacing.nav)
                .textCase(.uppercase)
                .foregroundStyle(Color.ds.textLink)
                .accessibilityHidden(true)
            TextField(text: $text, prompt: Text(prompt).foregroundStyle(Color.ds.textMuted)) {
                Text(label)
            }
            .font(Font.ds.body)
            .foregroundStyle(Color.ds.textDefault)
            .textContentType(.emailAddress)
            .keyboardType(.emailAddress)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .environment(\.layoutDirection, .leftToRight)
            .focused($isFocused)
            .padding(.horizontal, DS.Space.insetField)
            .frame(minHeight: DS.Size.targetIos)
            .overlay {
                RoundedRectangle(cornerRadius: DS.Radius.control)
                    .strokeBorder(focused ? Color.ds.focusRing : Color.ds.borderControl, lineWidth: DS.Border.widthDefault)
            }
            .overlay {
                if focused {
                    RoundedRectangle(cornerRadius: DS.Radius.control)
                        .stroke(Color.ds.focusRing, lineWidth: DS.Focus.ringWidth)
                        .padding(-DS.Focus.ringOffset)
                }
            }
            .animation(reduceMotion ? nil : .easeOut(duration: DS.Motion.durationColor), value: focused)
            if let error {
                Text(error)
                    .font(Font.ds.body)
                    .foregroundStyle(Color.ds.statusError)
            } else if let help {
                Text(help)
                    .font(Font.ds.body)
                    .foregroundStyle(Color.ds.textMuted)
            }
        }
    }
}
