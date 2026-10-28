// test input: assignments and layout constants (rows J7, J10, J12)
import SwiftUI
import UIKit

struct Spacer7: View {
    @State private var spacing: CGFloat = DS.Space.inlineMd
    let flag: Bool
    var body: some View {
        VStack(spacing: spacing) { Text("x") }
            .onAppear { spacing = flag ? 8 : 0 }
    }
}

final class Layout7: UIView {
    let scroll = UIScrollView()
    let stack = UIStackView()
    let other = UIView()
    var anchor: NSLayoutConstraint?
    func layout(insets: UIEdgeInsets) -> [NSLayoutConstraint] {
        stack.setCustomSpacing(12, after: other)
        anchor?.constant += 16
        scroll.contentInset.bottom = 20
        layoutMargins.left = DS.Space.inlineMd
        layer.cornerRadius = insets.bottom + 24
        layer.cornerRadius = bounds.height / 2
        layer.borderWidth = insets.bottom + DS.Space.inlineMd
        return [
            leadingAnchor.constraint(equalTo: other.leadingAnchor, constant: 16),
            widthAnchor.constraint(equalToConstant: 44),
            widthAnchor.constraint(lessThanOrEqualTo: other.widthAnchor, multiplier: 0.5, constant: 0),
            heightAnchor.constraint(greaterThanOrEqualToConstant: DS.Space.inlineMd),
        ]
    }
}
