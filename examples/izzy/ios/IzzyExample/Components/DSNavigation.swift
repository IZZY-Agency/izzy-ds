import DSTokens
import SwiftUI

/// Navigation (specs/components/navigation.md): the app's navigation stack, its top-level screen under a large title
/// on the page surface, and the site's contact link at the trailing end of the bar, which opens izzy.agency's contact
/// page in the app's language.
struct DSNavigation<Content: View>: View {
    let title: LocalizedStringResource
    @ViewBuilder let content: () -> Content
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            content()
                .navigationTitle(Text(title))
                .navigationBarTitleDisplayMode(.large)
                .toolbarBackground(Color.ds.surfacePage, for: .navigationBar)
                .background(Color.ds.surfacePage)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(LocalizedStringResource("nav.contact")) {
                            openURL(ContactPage.url)
                        }
                        .buttonStyle(ContactLinkStyle())
                    }
                }
        }
        .tint(Color.ds.textLink)
    }
}

/// The contact link: on the action colour, as the site's header shows it.
private struct ContactLinkStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        ContactLinkBody(configuration: configuration)
    }
}

private struct ContactLinkBody: View {
    let configuration: ButtonStyleConfiguration
    @Environment(\.isFocused) private var isFocused
    @Environment(\.dsInteractionState) private var forced

    var body: some View {
        configuration.label
            .font(Font.ds.label)
            .fontWeight(.regular)
            .tracking(DS.LetterSpacing.nav)
            .textCase(.uppercase)
            .foregroundStyle(Color.ds.textOnAction)
            .padding(.horizontal, DS.Space.inlineSm)
            .frame(minHeight: DS.Size.targetIos)
            .background(Color.ds.actionPrimary)
            .overlay {
                if isFocused || forced == .focus {
                    Rectangle()
                        .stroke(Color.ds.focusRing, lineWidth: DS.Focus.ringWidth)
                        .padding(-DS.Focus.ringOffset)
                }
            }
            .contentShape(Rectangle())
    }
}
