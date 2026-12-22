// test input (#148 review 1): a guard binding read in its own else block, and an if binding read in a condition before
// it, where the type's own `title` is a String: both read the member, so both are unlocalised
import SwiftUI

struct Guarded148 {
    let title: String
    let candidate: LocalizedStringResource?

    func guarded() -> Text {
        guard let title: LocalizedStringResource = candidate else { return Text(title) }
        return Text(title)
    }

    func before() -> Text? {
        if let shown = Optional(Text(title)), let title: LocalizedStringResource = candidate {
            _ = shown
            return Text(title)
        }
        return nil
    }
}
