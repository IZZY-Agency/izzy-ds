import DSTokens
import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The Card states of specs/components/card.md, with izzy.agency's service 001.
enum CardGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Card", "default") { FirstService() },
        IzzyGalleryState("Card", "hover") {
            FirstService()
                .environment(\.dsInteractionState, .hover)
        },
    ]
}

private struct FirstService: View {
    var body: some View {
        let service = ServicesCatalog.services[0]
        DSCard(num: service.num, title: service.title, subtitle: service.subtitle, page: service.page.url)
            .padding(.horizontal, DS.Space.pageGutter)
    }
}
#endif
