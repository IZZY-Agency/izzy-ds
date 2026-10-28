// test input: rows G3, G4, G5, G8, G9, G10, G11, G12
import SwiftUI
import UIKit

struct Badge<S: ShapeStyle>: View {
    let fill: S
    var body: some View { Circle().fill(fill) }
}

struct Swatch: View {
    let tint: Color
    var body: some View { Rectangle().fill(tint) }
}

func badge() -> some View { Circle() }

struct Values: View {
    var spacing: CGFloat? = nil
    var font: Font? = nil
    var tint: Color? = nil
    var accent: UIColor = UIColor(Color.ds.actionPrimary)
    let locations: [CGFloat] = [0, 0.4, 1]
    let black = Color(white: 0)
    var badgeView: some View { Circle() }

    var body: some View {
        VStack(spacing: spacing) {
            Badge(fill: .linearGradient(colors: [Color.ds.actionPrimary, Color.ds.surfaceRaised], startPoint: .top, endPoint: .bottom))
            Text("a").foregroundStyle(Color.ds.textDefault.opacity(Double(0.5)))
            Text("b").background(badge().clipShape(Circle()))
            Text("c").overlay(badgeView.clipShape(Circle()))
            Text("d").font(font)
            Text("e").foregroundStyle(tint ?? Color.ds.textDefault)
            Text("f").foregroundStyle(tint ?? .red)
            ZStack { Color(red: 0, green: 0, blue: 0) }
            Swatch(tint: Color.ds.textDefault.opacity(0.5))
        }
    }
}
