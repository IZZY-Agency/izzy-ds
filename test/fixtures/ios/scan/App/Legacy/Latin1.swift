// test input: saved as Latin-1, so the byte 0xE9 in the string below is not valid UTF-8
import SwiftUI
let title = "Café"
let v = Text(title).padding(13)
