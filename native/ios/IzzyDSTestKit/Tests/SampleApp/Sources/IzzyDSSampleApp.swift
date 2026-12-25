import IzzyDSGallery
import SwiftUI
import UIKit

// test input: the app the test kit's real simulator run drives. Its gallery states give the accessibility
// audit, the target-size check, the direction and the canvas checks something to pass and something to find.
// Nothing here ships.
@main
struct IzzyDSSampleApp: App {
    #if DEBUG
    // test input: `-izzy-ds-sample-crash YES` ends the app as it launches, the failure the run report must
    // name (U13).
    init() {
        if UserDefaults.standard.bool(forKey: "izzy-ds-sample-crash") { fatalError("test input: crash at launch") }
    }
    #endif

    var body: some Scene {
        WindowGroup {
            // A release build holds nothing of the gallery side, its registry selection included (U11).
            #if DEBUG
            // test input: `-izzy-ds-sample-registry empty-font` swaps in a registry whose canvas reports a
            // missing font with an empty name, the truncated receipt the runner must refuse (T07).
            if UserDefaults.standard.string(forKey: "izzy-ds-sample-registry") == "empty-font" {
                Text("test input: sample app").izzyDSGallery(SampleEmptyFontGallery.self)
            } else {
                Text("test input: sample app").izzyDSGallery(SampleGallery.self)
            }
            #else
            Text("test input: sample app")
            #endif
        }
    }
}

// The documented form: the states exist only in debug builds, so a release binary holds none of them (T12),
// and they are a stored `static let` (T03).
enum SampleGallery: IzzyGalleryRegistry {
    #if DEBUG
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Sample", "passing") {
            Button {} label: {
                Text(verbatim: "test input: passing")
                    .foregroundStyle(Color.primary)
                    .padding(.horizontal, 16)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        },
        IzzyGalleryState("Sample", "failing") {
            VStack(spacing: 24) {
                // a 30×44 pt button: under the 44×44 pt minimum
                Button {} label: {
                    Text(verbatim: "+")
                        .foregroundStyle(Color.primary)
                        .frame(width: 30, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: "test input: narrow"))
                // a low-contrast label: light grey on the light background, with an identifier of its own
                Text(verbatim: "test input: low contrast")
                    .foregroundStyle(Color(white: 0.85))
                    .accessibilityIdentifier("test-input.low-contrast")
                // the same label again, without one: an exception for the first must not reach it
                Text(verbatim: "test input: low contrast")
                    .foregroundStyle(Color(white: 0.85))
            }
        },
        // the Dynamic Type audit's control pair: a fixed point size, which doesn't scale, and a text style, which does
        IzzyGalleryState("Sample", "type-sizes") {
            VStack(spacing: 24) {
                Text(verbatim: "test input: fixed size")
                    .font(.system(size: 14))
                Text(verbatim: "test input: text style")
                    .font(.body)
            }
            .foregroundStyle(Color.primary)
        },
        // T04: a SwiftUI and a UIKit control that name the layout direction they see. Each is 30×30 pt, so the
        // target-size issue puts its identifier, and so the direction, into the report.
        IzzyGalleryState("Sample", "direction") {
            DirectionProbe()
        },
        // T06: a second element carrying the canvas identifier, so the runner can't tell which one is the canvas
        IzzyGalleryState("Sample", "two-canvases") {
            CanvasImpostor(key: "Sample/two-canvases")
        },
        // The owner's ruling on issue #152: items inside a system bar get no 44 pt, text-size or contrast finding, every
        // other audit type still reports there, and the same label outside the bar is judged as usual.
        IzzyGalleryState("Sample", "bar") {
            SampleBar()
        },
        // Issue #208: elements that are printed by one name. Of two buttons without identifier or label only the second is
        // too small, and it is the second all the same; a button without an identifier is printed as the identifier of the
        // one below it, so an exception can name neither.
        IzzyGalleryState("Sample", "twins") {
            VStack(spacing: 24) {
                ForEach([44.0, 30.0], id: \.self) { side in
                    Button {} label: { Color.gray.frame(width: side, height: side) }
                        .buttonStyle(.plain)
                }
                Button {} label: { faint("Open") }
                    .buttonStyle(.plain)
                Button {} label: { faint("Other") }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("button:Open")
            }
        },
    ]
    #else
    static let states: [IzzyGalleryState] = []
    #endif
}

#if DEBUG
/// A label of low contrast, large enough to hit.
private func faint(_ text: String) -> some View {
    Text(verbatim: text)
        .foregroundStyle(Color(white: 0.85))
        .frame(minWidth: 60, minHeight: 44)
        .contentShape(Rectangle())
}

enum SampleEmptyFontGallery: IzzyGalleryRegistry {
    static let states: [IzzyGalleryState] = [
        IzzyGalleryState("Sample", "passing") { Text(verbatim: "test input: empty font name") },
    ]
    static let requiredFonts = [""]
}

struct DirectionProbe: View {
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        VStack(spacing: 24) {
            Button {} label: {
                Text(verbatim: "S").frame(width: 30, height: 30)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("test-input.swiftui.dir=\(direction == .rightToLeft ? "rtl" : "ltr")")
            UIKitDirectionButton().frame(width: 30, height: 30)
        }
    }
}

/// A navigation bar with two items of a team's own making, and the same label again in the content.
struct SampleBar: View {
    var body: some View {
        NavigationStack {
            // outside the bar, with the bar item's label: judged as usual, a contrast finding
            Button {} label: {
                Text(verbatim: "test input: CONTACT US")
                    .foregroundStyle(Color(white: 0.85))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("test-input.contact")
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .navigationTitle(Text(verbatim: "test input: bar"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                // a team's colour and a fixed small text size: inside the bar, neither contrast nor text size is judged
                ToolbarItem(placement: .topBarTrailing) {
                    Button {} label: {
                        Text(verbatim: "test input: CONTACT US")
                            .font(.system(size: 10))
                            .foregroundStyle(Color(white: 0.85))
                    }
                }
                // 24×24 pt and no description: inside the bar the size is not judged, the missing description is
                ToolbarItem(placement: .topBarLeading) {
                    Button {} label: {
                        Image(uiImage: sampleSquare).frame(width: 24, height: 24)
                    }
                    .frame(width: 24, height: 24)
                }
            }
        }
    }
}

/// A drawn square: an image that carries no name, so the button around it has no description.
private let sampleSquare = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { context in
    UIColor.label.setFill()
    context.fill(CGRect(x: 0, y: 0, width: 16, height: 16))
}

/// A UIKit button whose identifier is the direction UIKit resolves for it.
struct UIKitDirectionButton: UIViewRepresentable {
    final class Probe: UIButton {
        override func layoutSubviews() {
            super.layoutSubviews()
            let name = effectiveUserInterfaceLayoutDirection == .rightToLeft ? "rtl" : "ltr"
            accessibilityIdentifier = "test-input.uikit.dir=\(name)"
        }
    }

    func makeUIView(context: Context) -> Probe {
        let button = Probe(type: .system)
        button.setTitle("U", for: .normal)
        return button
    }

    func updateUIView(_ uiView: Probe, context: Context) {
        uiView.setNeedsLayout()
    }
}

/// Carries the same identifier the gallery gives the canvas.
struct CanvasImpostor: View {
    let key: String
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.layoutDirection) private var direction

    var body: some View {
        Text(verbatim: "test input: impostor")
            .accessibilityIdentifier(CanvasIdentifier.make(key: key, scheme: scheme, contrast: contrast, size: size, direction: direction, missingFonts: []))
    }
}
#endif
