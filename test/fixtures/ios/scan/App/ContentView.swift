// test input (Plan 5 Task 9): the adoption scan's Swift literals.
import SwiftUI

struct ContentView: View {
    var body: some View {
        // swiftlint:disable:next izzy_ds_raw_spacing
        VStack(spacing: 8) {
            Text("services.heading1").padding(13)
            Text("services.heading2").font(.system(size: 17)) // swiftlint:disable:this izzy_ds_font_size
            Color(red: 0.2, green: 0.4, blue: 0.6)
            Text("services.heading3").padding(-4)
        }
    }
}
