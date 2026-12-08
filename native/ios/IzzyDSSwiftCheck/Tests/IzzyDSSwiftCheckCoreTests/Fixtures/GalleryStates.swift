// test input: gallery state registrations
import SwiftUI
import IzzyDSGallery

enum GalleryStates {
    static let name = "Button"
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Button", "default") { Text("a") },
        IzzyGalleryState(name, "default") { Text("b") },
    ]
}
