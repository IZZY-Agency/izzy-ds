// test input: values fix round 2 accepts (rulings R3, R4; items 1, 2, 3, 5, 6, 7, 8)
import SwiftUI
import UIKit

struct Config { var spacing: CGFloat = DS.Space.inlineMd }

enum Tone {
    case primary, secondary
    var color: Color {
        switch self {
        case .primary: Color.ds.actionPrimary
        case .secondary: fatalError("test input: unreachable")
        }
    }
}

struct Host: View {
    var badge: some View {
        let dot = Circle()
        return dot.fill(Color.ds.actionPrimary)
    }
    var body: some View { Text("host") }
}

struct Accepted: View {
    let config: Config
    let host: Host
    let on: Bool
    let palette = [Color.ds.actionPrimary, Color.ds.surfaceRaised]
    let weight = Font.Weight.semibold
    let style = UIFont.TextStyle.body
    let space = Color.RGBColorSpace.displayP3
    let clearUI = UIColor.clear
    var spacing: CGFloat { config.spacing }
    @ViewBuilder var decoration: some View { if on { Image(systemName: "star") } }

    var body: some View {
        VStack(spacing: 0.0) {
            Text("a").padding(spacing)
            Text("b").shadow(color: .clear, radius: 0, x: CGFloat.zero, y: CGFloat(0))
            Text("c").lineSpacing(0).tracking(.zero)
            Text("d").background(Color.ds.surfaceRaised.ignoresSafeArea())
            Text("e").overlay(decoration).overlay(host.badge)
            Text("f").foregroundStyle(LinearGradient(colors: palette, startPoint: .top, endPoint: .bottom))
            Text("g").foregroundStyle(Tone.primary.color)
            Text("h").toolbarBackground(on ? .visible : .hidden, for: .navigationBar)
            Text("i").foregroundStyle(.linearGradient(colors: [Color.ds.actionPrimary, .clear], startPoint: .top, endPoint: .bottom))
        }
    }
}
