#if DEBUG
import SwiftUI

/// The canvas's accessibility identifier:
/// `izzy-ds.canvas|state=<component>/<state>|scheme=<light|dark>|contrast=<standard|increased>|size=<large|accessibility5|…>|dir=<ltr|rtl>|fonts=<ok|missing:<sorted, comma-joined>>`.
public enum CanvasIdentifier {
    public static let unknownState = "izzy-ds.canvas|unknown-state"

    public static func make(
        key: String,
        scheme: ColorScheme,
        contrast: ColorSchemeContrast,
        size: DynamicTypeSize,
        direction: LayoutDirection,
        missingFonts: [String]
    ) -> String {
        let fonts = missingFonts.isEmpty ? "ok" : "missing:" + missingFonts.sorted().joined(separator: ",")
        return "izzy-ds.canvas|state=\(key)|scheme=\(name(scheme))|contrast=\(name(contrast))|size=\(name(size))|dir=\(name(direction))|fonts=\(fonts)"
    }

    private static func name(_ scheme: ColorScheme) -> String {
        switch scheme {
        case .light: "light"
        case .dark: "dark"
        @unknown default: "unknown"
        }
    }

    private static func name(_ contrast: ColorSchemeContrast) -> String {
        switch contrast {
        case .standard: "standard"
        case .increased: "increased"
        @unknown default: "unknown"
        }
    }

    private static func name(_ size: DynamicTypeSize) -> String {
        switch size {
        case .xSmall: "xSmall"
        case .small: "small"
        case .medium: "medium"
        case .large: "large"
        case .xLarge: "xLarge"
        case .xxLarge: "xxLarge"
        case .xxxLarge: "xxxLarge"
        case .accessibility1: "accessibility1"
        case .accessibility2: "accessibility2"
        case .accessibility3: "accessibility3"
        case .accessibility4: "accessibility4"
        case .accessibility5: "accessibility5"
        @unknown default: "unknown"
        }
    }

    private static func name(_ direction: LayoutDirection) -> String {
        switch direction {
        case .leftToRight: "ltr"
        case .rightToLeft: "rtl"
        @unknown default: "unknown"
        }
    }
}
#endif
