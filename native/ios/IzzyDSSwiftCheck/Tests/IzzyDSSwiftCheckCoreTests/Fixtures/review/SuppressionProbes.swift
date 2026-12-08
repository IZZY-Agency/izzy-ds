// test input: suppression comment probes (review probe)
import SwiftUI
/* swiftlint:disable foo */
// swiftlint:disable all - reason text
// izzy-ds: block reason
let a = 1 // swiftlint:disable:this x
/* swiftlint:disable:next foo
   multi-line */
// swiftlint:enable foo
// izzy-ds:
// swiftlint:disable bar
/// doc swiftlint:disable baz
let s = "// swiftlint:disable notacomment"
// izzy-ds: two
// swiftlint:disable:next one
// swiftlint:disable:next two
/* izzy-ds: blockreason */ // swiftlint:disable:next three
// swiftlint:disable:next four // izzy-ds:   spaced reason   
