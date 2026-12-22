import SwiftUI
import IzzyDSGallery

@main
struct IzzyExampleApp: App {
    var body: some Scene {
        WindowGroup {
            ServicesScreen().izzyDSGallery(IzzyGalleryStates.self)
        }
    }
}
