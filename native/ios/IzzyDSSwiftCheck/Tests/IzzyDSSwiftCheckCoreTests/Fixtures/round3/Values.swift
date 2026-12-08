// test input: values reaching raw-typed parameters, properties and defaults (rows F1, F2, F3, F5, F6, F9, F10)
import SwiftUI

struct Row: View {
    let tint: Color
    let gap: CGFloat
    let inks: [Color]
    var body: some View { Text("r").padding(gap).foregroundStyle(tint) }
}

struct Badge<S: ShapeStyle>: View {
    let fill: S
    var body: some View { Circle().fill(fill) }
}

struct Product {
    let price: Double
    let weight: CGFloat
}

struct Pad: View {
    let pad: CGFloat
    let ink: Color
    let tones: [Color]
    init(on: Bool) {
        self.pad = 13
        self.ink = .red
        tones = on ? [.red] : [Color.ds.textDefault]
    }
    var body: some View { Text("p").padding(pad) }
}

func cell(radius: CGFloat = 12, tint: Color = .red, size: CGFloat = 99, row: Row = .init(tint: .red, gap: 13, inks: [])) -> some View {
    Text("c").cornerRadius(radius)
}

struct Values: View {
    let card: Row = .init(tint: .blue, gap: 8, inks: [.red, .blue])
    let inks: [Color] = [.red, .blue]
    var body: some View {
        VStack {
            Row(tint: .primary, gap: DS.Space.inlineMd, inks: [Color.ds.textDefault])
            Badge(fill: .red)
            Badge(fill: .secondary)
            Product(price: 9.99, weight: 2.5)
            Row(tint: .clear, gap: 0, inks: [.clear, Color.clear])
        }
    }
}
