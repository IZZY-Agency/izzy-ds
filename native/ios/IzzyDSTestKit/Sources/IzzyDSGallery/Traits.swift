#if DEBUG
import UIKit

/// The gallery's launch arguments, read from `UserDefaults` (launch arguments land in its argument domain):
/// `izzy-ds-gallery` (`<component>/<state>`), `izzy-ds-style` (`light|dark`),
/// `izzy-ds-contrast` (`normal|high`) and `izzy-ds-text-size` (`default|largest`).
struct GalleryInput {
    let key: String
    let style: UIUserInterfaceStyle
    let contrast: UIAccessibilityContrast
    /// Pinned only for `largest`. `default` keeps the system's own size (the canvas must report `large`),
    /// because a size pinned through `traitOverrides` makes the audit's Dynamic Type probe flag every text.
    let contentSize: UIContentSizeCategory?

    init?(defaults: UserDefaults) {
        guard let key = defaults.string(forKey: "izzy-ds-gallery") else { return nil }
        self.key = key
        style = defaults.string(forKey: "izzy-ds-style") == "dark" ? .dark : .light
        contrast = defaults.string(forKey: "izzy-ds-contrast") == "high" ? .high : .normal
        contentSize = defaults.string(forKey: "izzy-ds-text-size") == "largest" ? .accessibilityExtraExtraExtraLarge : nil
    }
}

@MainActor
enum Traits {
    /// Sets the requested traits on every connected window scene (`UIWindowScene.traitOverrides`, iOS 17).
    static func apply(_ input: GalleryInput) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            scene.traitOverrides.userInterfaceStyle = input.style
            scene.traitOverrides.accessibilityContrast = input.contrast
            if let size = input.contentSize {
                scene.traitOverrides.preferredContentSizeCategory = size
            }
        }
    }
}
#endif
