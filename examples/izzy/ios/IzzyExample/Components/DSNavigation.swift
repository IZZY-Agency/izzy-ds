import DSTokens
import SwiftUI

/// Navigation (specs/components/navigation.md): the app's navigation stack, its top-level screen under a large title
/// on the page surface. The bar holds no control of ours: a text button in the bar fails Apple's Dynamic Type audit
/// (bar items cap their text size), so the site's contact link is not in it (owner's question 0tqf7ek, option B).
struct DSNavigation<Content: View>: View {
    let title: LocalizedStringResource
    @ViewBuilder let content: () -> Content

    var body: some View {
        NavigationStack {
            content()
                // a screen that doesn't fill the space would otherwise leave the system's page colour around it
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .navigationTitle(Text(title))
                .navigationBarTitleDisplayMode(.large)
                .toolbarBackground(Color.ds.surfacePage, for: .navigationBar)
                .background(Color.ds.surfacePage)
        }
        .tint(Color.ds.textLink)
    }
}
