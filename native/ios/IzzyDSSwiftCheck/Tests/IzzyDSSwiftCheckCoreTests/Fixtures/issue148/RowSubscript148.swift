// test input (#148): `Text(row.title)` through a local read from a subscript, whose type the checker can't tell
import SwiftUI

struct RowsBySubscript148: View {
    let rows: [Row148]

    var body: some View {
        ForEach(rows.indices, id: \.self) { index in
            let row = rows[index]
            Text(row.title)
        }
    }
}
