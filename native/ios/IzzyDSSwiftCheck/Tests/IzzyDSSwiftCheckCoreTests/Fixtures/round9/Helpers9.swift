// test input: owner-scoped methods, method arguments, static helpers, member reads on calls (rows L2, L3, L6, L7)
import SwiftUI
import UIKit

struct Palette {
    func radius() -> CGFloat { 12 }
    func gap(for compact: Bool) -> CGFloat { compact ? DS.Space.inlineMd : 0 }
}

extension EnvironmentValues {
    @Entry var palette = Palette()
}

extension Font {
    static func cardTitle(compact: Bool) -> Font { compact ? Font.ds.body : Font.ds.title }
}

extension Color {
    static func status(_ on: Bool) -> Color { on ? Color.ds.actionPrimary : Color.ds.surfaceRaised }
}

struct Helpers9: View {
    @Environment(\.palette) private var palette
    let compact: Bool
    let on: Bool
    var body: some View {
        GeometryReader { proxy in
            VStack {
                Text("a").cornerRadius(palette.radius())
                Text("b").padding(palette.gap(for: compact))
                Text("c").frame(width: UIFontMetrics.default.scaledValue(for: 44))
                Text("d").frame(width: proxy.size.width.truncatingRemainder(dividingBy: 400))
                Text("e").font(.cardTitle(compact: compact))
                Text("f").foregroundStyle(Color.status(on))
                Text("g").offset(y: proxy.frame(in: .global).minY)
                Text("h").frame(height: proxy.frame(in: .local).height / 2)
            }
        }
    }
}
