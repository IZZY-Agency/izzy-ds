// test input (#148 review 3): a subclass of Base148 in another file, so `row` is the global, whose title is a String
import SwiftUI

struct RawRow148 {
    let title: String
}

let row = RawRow148(title: "raw")

final class Screen148: Base148 {
    func caption() -> Text {
        Text(row.title)
    }
}
