import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The EmptyState state of specs/patterns/empty-state.md: izzy.agency's 404 message.
enum EmptyStateGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("EmptyState", "default") {
            DSEmptyState(
                label: LocalizedStringResource("error.404.label"),
                description: LocalizedStringResource("error.404.desc"),
                actionLabel: LocalizedStringResource("error.404.goHome")
            ) {}
        },
    ]
}
#endif
