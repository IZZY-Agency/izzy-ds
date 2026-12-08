// test input: multiplicative compound assignments (row K7)
import UIKit

final class Compound8: UIView {
    let c = NSLayoutConstraint()
    func scale() {
        c.constant *= 2
        c.constant /= 2
        c.constant += 16
    }
}
