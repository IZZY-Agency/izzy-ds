import SwiftUI
import DSTokens
import IzzyDSGallery

// The component states the izzy-ds gallery shows. Add them in the DEBUG branch only, so a release binary holds none
// of them: IzzyGalleryState("<component>", "<state>") { <the view> }.
enum IzzyGalleryStates: IzzyGalleryRegistry {
#if DEBUG
    static let states: [IzzyGalleryState] = ButtonGallery.states + TextFieldGallery.states + CardGallery.states
        + NavigationGallery.states + EmptyStateGallery.states + ServicesListGallery.states
#else
    static let states: [IzzyGalleryState] = []
#endif

    static var background: Color { Color.ds.surfacePage }
    static var requiredFonts: [String] { DS.customFontFamilies }
}
