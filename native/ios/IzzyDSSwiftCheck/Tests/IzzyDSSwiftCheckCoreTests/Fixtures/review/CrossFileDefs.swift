// test input: declarations in another context file (review probe)
import SwiftUI
let globalGap = 13.0
extension FalseNegatives {
    var extGap: CGFloat { 13 }
    var extAccent: Color { .red }
    var extFont: Font { Font.system(size: 22).bold() }
    var multi: Color {
        let c = Color.red
        return c
    }
}
let brandFaded = Color(red: 1, green: 0, blue: 0).opacity(0.9)
let sysAccent = Color.red
let titleFont = Font.title
let qualified = SwiftUI.Color(red: 1, green: 0, blue: 0)
let annotatedInsets: EdgeInsets = EdgeInsets(top: DS.Space.inlineMd, leading: DS.Space.inlineMd, bottom: DS.Space.inlineMd, trailing: DS.Space.inlineMd)
let unannotatedInsets = EdgeInsets(top: DS.Space.inlineMd, leading: DS.Space.inlineMd, bottom: DS.Space.inlineMd, trailing: DS.Space.inlineMd)
let doubled = CGFloat(13) * 2
let qualifiedAnnot: SwiftUI.Color = .red
let doubledView = Text("d").padding(doubled)
