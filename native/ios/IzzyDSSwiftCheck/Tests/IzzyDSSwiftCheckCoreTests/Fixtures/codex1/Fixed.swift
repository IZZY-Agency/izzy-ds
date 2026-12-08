// test input: the independent review of PR #91, finding S05
import SwiftUI

struct Fixed: View {
    let muted: Bool
    let quiet: ListItemTint = .fixed(.clear)

    func tint() -> ListItemTint { .fixed(.clear) }

    var body: some View {
        List {
            Text("Title").listItemTint(ListItemTint.fixed(.clear))
            Text("Title").listItemTint(.fixed(.clear))
            Text("Title").listItemTint(muted ? .fixed(.clear) : .fixed(Color.ds.actionPrimary))
            Text("Title").listItemTint(ListItemTint.fixed(.red))
            Text("Title").listItemTint(.fixed(.blue))
            LazyVGrid(columns: [GridItem(.fixed(80))]) { Text("Title") }
            LazyVGrid(columns: [GridItem(GridItem.Size.fixed(81))]) { Text("Title") }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 82))]) { Text("Title") }
        }
    }
}
