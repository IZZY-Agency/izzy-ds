// test input: colour forms (rows F4, F7, F8, F11, R6, R6b)
import SwiftUI
import UIKit

let stopA: Gradient.Stop = .init(color: .red, location: 0)

func makeBackground() -> some View { Rectangle() }

struct Colors: View {
    let flag: Bool
    var body: some View {
        VStack {
            Text("a").foregroundStyle(.linearGradient(.init(colors: [.red, .blue]), startPoint: .top, endPoint: .bottom))
            Rectangle().fill(LinearGradient(stops: [stopA], startPoint: .top, endPoint: .bottom))
            Text("b").background(makeBackground())
            Text("c").foregroundStyle(Color.ds.textDefault.opacity(0.5))
            Text("d").foregroundStyle(Color.ds.textDefault.opacity(0))
            Text("e").foregroundStyle(Color.ds.textDefault.opacity(DS.Opacity.muted))
            Text("f").background(Color.ds.surfaceRaised.ignoresSafeArea())
            Text("g").foregroundStyle(Color.ds.textDefault.gradient)
        }
    }
}

final class ColorsView: UIView {
    func style(label: UILabel, flag: Bool) {
        label.textColor = flag ? .red : .blue
        label.textColor = flag ? .clear : UIColor(Color.ds.textDefault)
    }
}
