// test input: external-type bases, text-style arguments and super calls (rows M1, M2, M7)
import SwiftUI
import UIKit

class BaseCell10: UITableViewCell {
    func inset() -> CGFloat { DS.Space.inlineMd }
    func rawInset() -> CGFloat { 18 }
}

final class Cell10: BaseCell10 {
    let label = UILabel()
    let metrics = UIFontMetrics(forTextStyle: .body)
    let stack = UIStackView()
    let table = UITableView()
    func layout() {
        stack.spacing = label.sizeThatFits(bounds.size).height
        stack.spacing = metrics.scaledValue(for: DS.Space.inlineMd)
        stack.spacing = UIFontMetrics(forTextStyle: .body).scaledValue(for: DS.Space.inlineMd)
        stack.spacing = metrics.scaledValue(for: 12)
        layer.cornerRadius = table.rect(forSection: 0).height
        stack.spacing = UIFont.preferredFont(forTextStyle: .body).lineHeight
        stack.spacing = super.inset()
        stack.spacing = super.rawInset()
    }
}
