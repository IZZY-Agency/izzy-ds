import SwiftUI

/// An interaction the user is having with a control: pressed, focused or hovered.
///
/// The components follow the real interaction on their own. Only the gallery sets this value, to show a state that a
/// rendered snapshot can't reach by touch; in the app it stays `nil`.
enum DSInteractionState: Sendable {
    case pressed
    case focus
    case hover
}

extension EnvironmentValues {
    @Entry var dsInteractionState: DSInteractionState?
}
