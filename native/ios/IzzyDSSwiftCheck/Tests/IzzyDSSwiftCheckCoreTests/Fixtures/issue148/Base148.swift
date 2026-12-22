// test input (#148 review 3): a base class whose `row` is private to this file
import SwiftUI

struct LocalizedRow148 {
    let title: LocalizedStringResource
}

class Base148 {
    private var row = LocalizedRow148(title: "base.row")
}
