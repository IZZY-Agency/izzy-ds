// test input: local functions in typography positions (round 8 addendum)
import SwiftUI

func titleFont(for c: UserInterfaceSizeClass?) -> Font { c == .compact ? Font.ds.headline : Font.ds.title }
func rawTitleFont(for c: UserInterfaceSizeClass?) -> Font { c == .compact ? Font.ds.headline : .system(size: 17) }
func trackingFor(_ size: DynamicTypeSize) -> CGFloat { size.isAccessibilitySize ? DS.Space.inlineMd : 0 }

struct LocalFunctions: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var size
    var body: some View {
        VStack {
            Text("a").font(titleFont(for: sizeClass))
            Text("b").font(rawTitleFont(for: sizeClass))
            Text("c").tracking(trackingFor(size))
        }
    }
}
