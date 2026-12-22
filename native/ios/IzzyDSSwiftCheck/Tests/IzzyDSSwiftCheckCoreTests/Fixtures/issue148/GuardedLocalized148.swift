// test input (#148 review 1): Guarded148.swift's shapes, with the type's own `title` localised
import SwiftUI

struct GuardedLocalized148 {
    let title: LocalizedStringResource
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
