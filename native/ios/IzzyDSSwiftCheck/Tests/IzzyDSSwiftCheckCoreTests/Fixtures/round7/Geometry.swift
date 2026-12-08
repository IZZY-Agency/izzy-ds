// test input: UIKit geometry maths through SDK and external members (row J1)
import SwiftUI
import UIKit

struct Metrics7 { var height: CGFloat = DS.Space.inlineMd; var width: CGFloat = DS.Space.inlineMd }
struct Holder7 { let view: Metrics7 }

final class Avatar7: UIView {
    let imageView = UIImageView()
    func layout() {
        layer.cornerRadius = imageView.frame.height / 2
        layer.cornerRadius = self.frame.height / 2
    }
}

final class Screen7: UIViewController {
    let constraint = NSLayoutConstraint()
    func layout() {
        constraint.constant = view.bounds.width / 2
    }
}
