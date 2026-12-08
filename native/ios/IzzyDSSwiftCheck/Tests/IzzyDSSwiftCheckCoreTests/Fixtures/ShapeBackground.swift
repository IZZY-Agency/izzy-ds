// test input: shapes inside colour arguments
import SwiftUI

struct ShapeBackground: View {
    var body: some View {
        VStack {
            Text("a").background(RoundedRectangle(cornerRadius: DS.Radius.control).fill(Color.ds.surfaceRaised))
            Text("b").clipShape(RoundedRectangle(cornerRadius: 8))
        }
    }
}
