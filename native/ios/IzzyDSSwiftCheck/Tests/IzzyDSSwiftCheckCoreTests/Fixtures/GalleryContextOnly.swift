// test input: a gallery file that is context only, so it gives no findings
import SwiftUI
import IzzyDSGallery

enum GalleryContextOnly {
    static let card = "Card"
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Card", "raised") { Text("a").padding(13) },
        IzzyGalleryState(card, "flat") { Text(verbatim: "b") },
    ]
}
