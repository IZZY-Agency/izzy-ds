import SwiftUI

extension View {
    /// Opens the gallery state named by the launch argument `-izzy-ds-gallery <component>/<state>`
    /// in place of this view. Without that argument the view is unchanged.
    ///
    /// The gallery is compiled only in debug builds: in a release build this returns the view itself.
    public func izzyDSGallery<R: IzzyGalleryRegistry>(_ registry: R.Type) -> some View {
        #if DEBUG
        modifier(GalleryModifier<R>(input: GalleryInput.fromLaunchArguments()))
        #else
        self
        #endif
    }
}

#if DEBUG
struct GalleryModifier<R: IzzyGalleryRegistry>: ViewModifier {
    let input: GalleryInput?

    func body(content: Content) -> some View {
        if let input {
            GalleryScreen<R>(input: input)
        } else {
            content
        }
    }
}
#endif
