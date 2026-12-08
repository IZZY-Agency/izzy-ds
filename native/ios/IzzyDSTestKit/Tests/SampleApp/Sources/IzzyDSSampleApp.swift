import IzzyDSGallery
import SwiftUI

// test input: the app the test kit's real simulator run drives. Its two gallery states give the
// accessibility audit and the target-size check something to pass and something to find. Nothing here ships.
@main
struct IzzyDSSampleApp: App {
    var body: some Scene {
        WindowGroup {
            Text(verbatim: "test input: sample app")
                .izzyDSGallery(SampleGallery.self)
        }
    }
}

enum SampleGallery: IzzyGalleryRegistry {
    static var states: [IzzyGalleryState] {
        [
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
                    // a low-contrast label: light grey on the light background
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
        ]
    }
}
