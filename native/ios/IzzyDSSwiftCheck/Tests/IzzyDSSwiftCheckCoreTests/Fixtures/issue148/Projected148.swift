// test input (#148 review 4): a property wrapper whose wrapped value is localised and whose projected value is a String
import SwiftUI

@propertyWrapper
struct Caption148W {
    var wrappedValue: LocalizedStringResource
    var projectedValue: String { "raw" }
}

struct Projected148: View {
    @Caption148W var title: LocalizedStringResource

    var body: some View {
        VStack {
            Text(title)
            Text($title)
        }
    }
}
