import SwiftUI

/// One component state the gallery can open, keyed `<component>/<state>`.
///
/// In a release build the content closure is dropped: only debug builds hold the gallery.
public struct IzzyGalleryState {
    public let component: String
    public let state: String
    #if DEBUG
    let content: @MainActor () -> AnyView
    #endif

    public init<V: View>(_ component: String, _ state: String, @ViewBuilder content: @escaping @MainActor () -> V) {
        self.component = component
        self.state = state
        #if DEBUG
        self.content = { AnyView(content()) }
        #endif
    }
}

/// The app's list of gallery states, passed to `.izzyDSGallery(_:)` once, in the app entry.
public protocol IzzyGalleryRegistry {
    static var states: [IzzyGalleryState] { get }
    /// What every state renders on. Default: the system background.
    static var background: Color { get }
    /// Font family names the states need; a family missing from `UIFont.familyNames` is reported.
    static var requiredFonts: [String] { get }
}

extension IzzyGalleryRegistry {
    public static var background: Color { Color(uiColor: .systemBackground) }
    public static var requiredFonts: [String] { [] }
}
