import SwiftUI

/// The UI-test bundle's host app. The runner drives the app under test by its bundle identifier,
/// so this app only has to exist and shows nothing.
@main
struct IzzyDSRunnerHostApp: App {
    var body: some Scene {
        WindowGroup {
            Color.clear
        }
    }
}
