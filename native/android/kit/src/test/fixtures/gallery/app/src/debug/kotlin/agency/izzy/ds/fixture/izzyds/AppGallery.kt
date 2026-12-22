// test input: a gallery with one entry, drawn in the bridge's appearance as an app's generated theme draws it.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.fixture.theme.DsAppearance
import agency.izzy.ds.fixture.theme.LocalDsRenderOverride
import agency.izzy.ds.kit.DsGallery
import agency.izzy.ds.kit.DsGalleryEntry
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.text.BasicText
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color

object AppGallery : DsGallery {
    override val entries: List<DsGalleryEntry> = listOf(
        DsGalleryEntry("fixture-card", "default") {
            val dark = LocalDsRenderOverride.current?.appearance == DsAppearance.Dark
            Box(Modifier.background(if (dark) Color.Black else Color.White)) { BasicText("fixture card") }
        },
    )
}
