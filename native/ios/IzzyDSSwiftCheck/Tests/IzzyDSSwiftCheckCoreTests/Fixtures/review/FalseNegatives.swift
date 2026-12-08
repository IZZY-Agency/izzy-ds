// test input: values that must be flagged (review probe)
import SwiftUI

struct FalseNegatives: View {
    let on: Bool
    var body: some View {
        VStack {
            Text("a").foregroundStyle(Color.ds.textDefault, .red)
            Text("b").background { Color.red }
            ZStack { Color(red: 1, green: 0, blue: 0) }
            Text("c").foregroundStyle(LinearGradient(colors: [.red, .blue], startPoint: .top, endPoint: .bottom))
            Text("d").foregroundStyle(Palette().accent)
            Text("e").padding(globalGap)
            Text("f").padding(extGap)
            Text("g").foregroundStyle(extAccent)
            Text("h").font(extFont)
            Text("i").overlay(Color.red.opacity(0.2))
            Text("j").padding(.init(top: 13, leading: 13, bottom: 13, trailing: 13))
            Text("k").font(.system(size: 14))
            Text("l").clipShape(.rect(cornerRadius: 8))
            Text("m").padding(-13)
            Text("n").shadow(color: .black.opacity(0.2), radius: DS.Space.inlineMd)
            Text("o").foregroundStyle(on ? Color.ds.textDefault : .red)
            Text("p").background(.red, in: Capsule())
            Text("q").font(Font.ds.body.weight(.bold))
            Text("r").padding(DS.Space.inlineMd * 2)
            Text("s").padding(Self.gap)
            Text("t").foregroundStyle(Color.ds.textDefault.opacity(0.5))
            Text("u").padding(self.extGap)
            Text("v").foregroundStyle(Color.red as Color)
            Text("w").foregroundStyle({ Color.red }())
            Text("x").background(Text("y").foregroundColor(.red))
            Text("z").padding(.horizontal, globalGap)
        }
        .border(.red)
        .stroke(style: StrokeStyle(lineWidth: 3))
    }
    static let gap = DS.Space.inlineMd
}
