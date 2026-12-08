import SwiftUI

/// One component state the gallery can open, keyed `<component>/<state>`.
///
/// In a release build the content closure is dropped: only debug builds hold the gallery.
/// `Sendable`, so an app can keep its states in a stored `static let` under Swift 6.
public struct IzzyGalleryState: Sendable {
    public let component: String
    public let state: String
    #if DEBUG
    let content: @MainActor @Sendable () -> AnyView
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
///
/// The states are the app's own code, so the library cannot drop them from a release build:
/// write them under `#if DEBUG`, with an empty list otherwise, and nothing of the gallery ships.
///
///     enum AppGallery: IzzyGalleryRegistry {
///         #if DEBUG
///         static let states: [IzzyGalleryState] = [
///             IzzyGalleryState("Button", "default") { DSButton("Save") {} },
///         ]
///         #else
///         static let states: [IzzyGalleryState] = []
///         #endif
///     }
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
