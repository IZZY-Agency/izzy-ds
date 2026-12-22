import DSTokens
import SwiftUI

/// Navigation (specs/components/navigation.md): the app's navigation stack, its top-level screen under a large title
/// on the page surface, and the site's contact link in the bar as a plain system text button: no style of ours, only
/// the stack's tint. The bar is the system's: izzy-ds judges neither its items' size, text size nor contrast, and so
/// not the tint's contrast there either (owner's ruling, issue #152).
struct DSNavigation<Content: View>: View {
    let title: LocalizedStringResource
    @ViewBuilder let content: () -> Content
    @Environment(\.openURL) private var openURL

    var body: some View {
        NavigationStack {
            content()
                // a screen that doesn't fill the space would otherwise leave the system's page colour around it
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .navigationTitle(Text(title))
                .navigationBarTitleDisplayMode(.large)
                .toolbarBackground(Color.ds.surfacePage, for: .navigationBar)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(LocalizedStringResource("nav.contact")) { openURL(ContactPage.url) }
                    }
                }
                .background(Color.ds.surfacePage)
        }
        .tint(Color.ds.textLink)
    }
}
