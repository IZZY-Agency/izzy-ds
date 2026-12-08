#if DEBUG
import SwiftUI
import UIKit

/// The gallery's launch arguments, read from `UserDefaults`' argument domain only, so a value saved in the
/// app's own defaults never opens the gallery: `izzy-ds-gallery` (`<component>/<state>`), `izzy-ds-style`
/// (`light|dark`), `izzy-ds-contrast` (`normal|high`), `izzy-ds-text-size` (`default|largest`) and
/// `izzy-ds-direction` (`ltr|rtl`).
struct GalleryInput {
    let key: String
    let style: UIUserInterfaceStyle
    let contrast: UIAccessibilityContrast
    /// Pinned only for `largest`. `default` keeps the system's own size (the canvas must report `large`),
    /// because a size pinned through `traitOverrides` makes the audit's Dynamic Type probe flag every text.
    let contentSize: UIContentSizeCategory?
    /// Applied for both values; nil (no argument) leaves the locale's direction.
    let direction: UITraitEnvironmentLayoutDirection?

    /// The domain launch arguments land in (`NSArgumentDomain`).
    static let launchDomain = UserDefaults.argumentDomain

    static func fromLaunchArguments() -> GalleryInput? {
        GalleryInput(arguments: UserDefaults.standard.volatileDomain(forName: launchDomain))
    }

    init?(arguments: [String: Any]) {
        guard let key = arguments["izzy-ds-gallery"] as? String else { return nil }
        self.key = key
        style = arguments["izzy-ds-style"] as? String == "dark" ? .dark : .light
        contrast = arguments["izzy-ds-contrast"] as? String == "high" ? .high : .normal
        contentSize = arguments["izzy-ds-text-size"] as? String == "largest" ? .accessibilityExtraExtraExtraLarge : nil
        switch arguments["izzy-ds-direction"] as? String {
        case "ltr": direction = .leftToRight
        case "rtl": direction = .rightToLeft
        default: direction = nil
        }
    }
}

@MainActor
enum Traits {
    /// Sets the requested traits on every connected window scene (`UIWindowScene.traitOverrides`, iOS 17),
    /// so UIKit content follows them too.
    static func apply(_ input: GalleryInput) {
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            apply(input, to: &scene.traitOverrides)
        }
    }

    static func apply(_ input: GalleryInput, to overrides: inout UITraitOverrides) {
        overrides.userInterfaceStyle = input.style
        overrides.accessibilityContrast = input.contrast
        if let size = input.contentSize {
            overrides.preferredContentSizeCategory = size
        }
        if let direction = input.direction {
            overrides.layoutDirection = direction
        }
    }

    nonisolated static func swiftUIDirection(_ direction: UITraitEnvironmentLayoutDirection) -> LayoutDirection {
        direction == .rightToLeft ? .rightToLeft : .leftToRight
    }
}
#endif
