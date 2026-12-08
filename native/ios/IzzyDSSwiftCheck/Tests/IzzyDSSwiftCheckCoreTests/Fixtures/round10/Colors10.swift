// test input: context methods named like modifiers and accepted colour roots (rows M5, M6)
import SwiftUI

struct Palette10 {
    func tint(_ expanded: Bool) -> Color { expanded ? Color.ds.actionPrimary : Color.ds.surfaceRaised }
}

extension Color {
    static func status10(_ on: Bool) -> Color { on ? Color.ds.actionPrimary : Color.ds.surfaceRaised }
}

struct Colors10: View {
    let palette = Palette10()
    let accent = Color.ds.actionPrimary
    @State private var expanded = false
    let on: Bool
    func tint() -> Color { Color.ds.textDefault }
    var body: some View {
        VStack {
            Text("a").foregroundStyle(palette.tint(expanded))
            Text("b").foregroundStyle(accent.opacity(DS.Opacity.muted))
            Text("c").foregroundStyle(tint().opacity(DS.Opacity.muted))
            Text("d").foregroundStyle(Color.status10(on).opacity(DS.Opacity.muted))
            Text("e").foregroundStyle(accent.opacity(0.5))
        }
    }
}
