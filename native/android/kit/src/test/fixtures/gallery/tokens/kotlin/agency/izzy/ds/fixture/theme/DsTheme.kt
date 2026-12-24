// test input: the shape of the generated theme's ids (src/adapters/android/tokens/render-theme.ts): fromId throws
// for an unknown id, as the generated one does.
package agency.izzy.ds.fixture.theme

import androidx.compose.runtime.staticCompositionLocalOf

enum class DsBrand(val id: String) {
    Izzy("izzy"),
    ;

    companion object {
        fun fromId(id: String): DsBrand =
            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsBrand id: " + id }
    }
}

enum class DsAppearance(val id: String) {
    Light("light"),
    Dark("dark"),
    ;

    companion object {
        fun fromId(id: String): DsAppearance =
            requireNotNull(entries.firstOrNull { it.id == id }) { "Unknown DsAppearance id: " + id }
    }
}

class DsRenderOverride(val brand: DsBrand, val appearance: DsAppearance)

val LocalDsRenderOverride = staticCompositionLocalOf<DsRenderOverride?> { null }
