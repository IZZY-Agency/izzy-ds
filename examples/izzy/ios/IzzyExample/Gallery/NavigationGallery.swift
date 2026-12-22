import DSTokens
import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The Navigation states of specs/components/navigation.md: the bar with the contact link, the large title and the screen's heading.
enum NavigationGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Navigation", "default") { CapabilitiesBar() },
        IzzyGalleryState("Navigation", "focus") {
            CapabilitiesBar()
                .environment(\.dsInteractionState, .focus)
        },
    ]
}

private struct CapabilitiesBar: View {
    var body: some View {
        DSNavigation(title: LocalizedStringResource("capabilities.sectionLabel")) {
            ScrollView {
                Text(LocalizedStringResource("services.heading1"))
                    .font(Font.ds.title)
                    .foregroundStyle(Color.ds.textDefault)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, DS.Space.pageGutter)
                    .padding(.vertical, DS.Space.stackMd)
            }
        }
    }
}
#endif
