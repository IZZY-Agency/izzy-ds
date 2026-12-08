// test input: Text of a member declared as a LocalizedStringResource in another file
import SwiftUI

struct ItemRow: View {
    let item: Item

    var body: some View {
        Text(item.title)
    }
}
