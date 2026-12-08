// test input: idiomatic values that must pass (review probe)
import SwiftUI

struct FalsePositives: View {
    enum Style {
        case primary, secondary
        var color: Color { switch self { case .primary: Color.ds.actionPrimary case .secondary: Color.ds.surfaceRaised } }
    }
    let style: Style
    @State private var dragOffset: CGFloat = 0
    let insets = EdgeInsets(top: DS.Space.inlineMd, leading: DS.Space.inlineMd, bottom: DS.Space.inlineMd, trailing: DS.Space.inlineMd)
    var body: some View {
        VStack(spacing: 0) {
            Text("a").foregroundStyle(style.color)
            Text("b").offset(x: dragOffset)
            Text("c").padding(insets)
            Text("d").foregroundStyle(.secondary)
            Text("e").toolbarBackground(.visible, for: .navigationBar)
            GeometryReader { proxy in Text("f").frame(width: proxy.size.width) }
            Text("g").padding(.vertical, DS.Space.inlineMd)
            Text("h").padding(0)
            Text("i").padding([.top, .bottom], DS.Space.inlineMd)
            Rectangle().fill(.clear)
            Text("j").frame(maxWidth: .infinity, maxHeight: .infinity)
            Text("k").padding(EdgeInsets(top: DS.Space.inlineMd, leading: DS.Space.inlineMd, bottom: DS.Space.inlineMd, trailing: DS.Space.inlineMd))
            Text("l").background(Color.ds.surfaceRaised, in: RoundedRectangle(cornerRadius: DS.Radius.control))
            Text("m").font(Font.ds.body)
            Text("n").animation(.spring, value: dragOffset)
        }
    }
}
