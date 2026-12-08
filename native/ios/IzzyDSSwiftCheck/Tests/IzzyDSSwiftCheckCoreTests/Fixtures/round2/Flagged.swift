// test input: values fix round 2 flags (rulings R4, R5; item 4)
import SwiftUI
import UIKit

let looseStops = [Gradient.Stop(color: .red, location: 0)]
let implicitStops: [Gradient.Stop] = [.init(color: .orange, location: 0)]

struct Flagged: View {
    var body: some View {
        VStack {
            Rectangle().fill(LinearGradient(stops: implicitStops, startPoint: .top, endPoint: .bottom))
            Text("a").foregroundStyle(.linearGradient(colors: [.red, Color.ds.actionPrimary], startPoint: .top, endPoint: .bottom))
            Text("b").foregroundStyle(Color.ds.textDefault.gradient)
        }
    }
}

final class FlaggedView: UIView {
    func style(label: UILabel) {
        tintColor = .red
        label.textColor = .systemBackground
        layer.borderColor = .init(red: 1, green: 0, blue: 0, alpha: 1)
        backgroundColor = .clear
        label.textColor = UIColor(Color.ds.textDefault)
    }
}
