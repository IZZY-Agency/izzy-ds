// test input: values outside rules.json positions, and the marking seeds (row H1)
import SwiftUI
import UIKit

let cardCorner: CGFloat = 12

struct FadeKey: EnvironmentKey { static let defaultValue: Double = 0.4 }

extension EnvironmentValues {
    @Entry var slide: Double = 0.3
    var fade: Double { get { self[FadeKey.self] } set { self[FadeKey.self] = newValue } }
}

struct Child: View {
    @Binding var duration: Double
    var body: some View { Text("x").animation(.easeOut(duration: duration), value: duration) }
}

struct Seeds: View {
    @State private var level: CGFloat = 7
    @State private var duration: Double = 0.25
    @Environment(\.slide) private var slide
    @Environment(\.fade) private var fade
    var body: some View {
        VStack {
            Slider(value: $level)
            Child(duration: $duration)
            Text("a").animation(.easeIn(duration: slide), value: level)
            Text("b").animation(.easeIn(duration: fade), value: level)
            Text("c").safeAreaPadding(.horizontal, 13)
            ScrollView { Text("d") }.contentMargins(14, for: .scrollContent)
            List { Text("e") }.listRowSpacing(6)
            Text("f").presentationCornerRadius(10)
            UnevenRoundedRectangle(topLeadingRadius: 9, bottomTrailingRadius: DS.Radius.control)
            Text("g").safeAreaPadding(DS.Space.inlineMd)
        }
    }
}

final class SeedsView: UIView {
    let stack = UIStackView()
    let constraint = NSLayoutConstraint()
    func style() {
        layer.cornerRadius = cardCorner
        layer.borderWidth = 2
        stack.spacing = 8
        layoutMargins = .zero
        directionalLayoutMargins = NSDirectionalEdgeInsets(top: 4, leading: 0, bottom: 0, trailing: 0)
        constraint.constant = 0
    }
}
