// test input (#148 review 3): Screen148.swift's shape, with the global `row` localised
import SwiftUI

let row = LocalizedRow148(title: "global.row")

final class ScreenLocalized148: Base148 {
    func caption() -> Text {
        Text(row.title)
    }
}
