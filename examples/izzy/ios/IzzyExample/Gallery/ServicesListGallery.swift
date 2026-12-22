import IzzyDSGallery
import SwiftUI

#if DEBUG
/// The services screen itself, as the app shows it.
enum ServicesListGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("ServicesList", "default") { ServicesScreen() },
    ]
}
#endif
