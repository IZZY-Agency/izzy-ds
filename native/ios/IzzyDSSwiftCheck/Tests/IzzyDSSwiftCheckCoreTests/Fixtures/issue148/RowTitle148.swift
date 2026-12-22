// test input (#148, review 12): `Text(row.title)` through a closure parameter, whose type the checker can't tell, so
// every member named `title` it can see decides
import SwiftUI

struct Row148: Identifiable {
    let id: Int
    let title: LocalizedStringResource
}

struct Rows148: View {
    let rows: [Row148]

    var body: some View {
        ForEach(rows) { row in
            Text(row.title)
        }
    }

    func caption() -> String {
        let title = "local.title"
        return title
    }
}
