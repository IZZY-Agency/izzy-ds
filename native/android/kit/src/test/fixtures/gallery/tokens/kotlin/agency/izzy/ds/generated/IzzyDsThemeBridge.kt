// test input: the generated theme bridge (src/adapters/android/tokens/render-theme.ts, renderThemeBridgeKt).
package agency.izzy.ds.generated

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import agency.izzy.ds.fixture.theme.DsAppearance
import agency.izzy.ds.fixture.theme.DsBrand
import agency.izzy.ds.fixture.theme.DsRenderOverride
import agency.izzy.ds.fixture.theme.LocalDsRenderOverride

object IzzyDsThemeBridge {
    @Composable
    fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) {
        CompositionLocalProvider(LocalDsRenderOverride provides DsRenderOverride(DsBrand.fromId(brand), DsAppearance.fromId(appearance))) {
            content()
        }
    }
}
