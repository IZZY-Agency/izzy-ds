// Do not edit directly, this file was auto-generated.

package agency.izzy.ds.generated

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import agency.izzy.ds.tokens.DsAppearance
import agency.izzy.ds.tokens.DsBrand
import agency.izzy.ds.tokens.DsRenderOverride
import agency.izzy.ds.tokens.LocalDsRenderOverride

// The kit renders previews in a brand and appearance through this object: the only generated symbol it references.
object IzzyDsThemeBridge {
    @Composable
    fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) {
        CompositionLocalProvider(LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))) {
            content()
        }
    }
}
