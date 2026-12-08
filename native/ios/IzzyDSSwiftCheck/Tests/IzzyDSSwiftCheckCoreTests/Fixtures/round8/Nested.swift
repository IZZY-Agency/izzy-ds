// test input: nested-type constants and superclass members (rows K1, K2)
import SwiftUI
import UIKit

enum Constants {
    enum Motion { static let quick: Double = 0.2 }
}

struct Panel8: View {
    enum Metrics { static let fade: Double = 0.35 }
    let on: Bool
    var body: some View {
        Text("p")
            .animation(.easeIn(duration: Constants.Motion.quick), value: on)
            .animation(.easeOut(duration: Self.Metrics.fade), value: on)
    }
}

class BaseCard: UIView {
    var radius: CGFloat = 14
}

final class PhotoCard: BaseCard {
    func style() { layer.cornerRadius = self.radius }
}
