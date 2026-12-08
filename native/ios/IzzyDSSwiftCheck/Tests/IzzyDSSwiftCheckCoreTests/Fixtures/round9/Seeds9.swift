// test input: UIKit assignment conditions and T.standard typing (rows L5, L8)
import SwiftUI
import UIKit

struct MotionTheme {
    var fade: Double = 0.25
    static let standard = MotionTheme()
}

extension EnvironmentValues {
    @Entry var motionTheme = MotionTheme.standard
}

struct Motion9: View {
    @Environment(\.motionTheme) private var motionTheme
    let on: Bool
    var body: some View { Text("m").animation(.easeIn(duration: motionTheme.fade), value: on) }
}

final class Stack9: UIView {
    let stack = UIStackView()
    let fontScales: [Double] = [1.0, 1.3]
    func layout() {
        stack.spacing = fontScales[1] > 1.3 ? DS.Space.inlineMd : 0
    }
}
