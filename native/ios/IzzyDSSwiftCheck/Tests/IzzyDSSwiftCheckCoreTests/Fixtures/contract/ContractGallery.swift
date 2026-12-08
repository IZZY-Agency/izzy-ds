// test input: the contract gallery
import SwiftUI
import IzzyDSGallery

enum ContractGallery {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Button", "default") { Text("a") },
        IzzyGalleryState("Button", "disabled") { Text("b") },
    ]
}
