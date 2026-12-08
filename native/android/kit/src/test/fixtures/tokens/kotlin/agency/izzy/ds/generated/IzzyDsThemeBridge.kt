// test input: the generated theme bridge's signature (Plan 6 Task 3), with a body that only shows the content.
package agency.izzy.ds.generated

import androidx.compose.runtime.Composable

object IzzyDsThemeBridge {
    @Composable
    fun Provide(brand: String, appearance: String, content: @Composable () -> Unit) {
        content()
    }
}
