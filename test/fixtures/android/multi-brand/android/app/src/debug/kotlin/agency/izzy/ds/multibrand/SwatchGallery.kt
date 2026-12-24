// test input: the Swatch's one preview and its gallery entry. DsTheme is given no brand and no appearance, so what a
// capture shows is what the kit's theme bridge set.
package agency.izzy.ds.multibrand

import agency.izzy.ds.kit.DsGallery
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.tokens.DsMatrix
import agency.izzy.ds.tokens.DsTheme
import androidx.compose.runtime.Composable

@DsMatrix
@DsState("Swatch", "default")
@Composable
private fun SwatchDefault() = DsTheme { Swatch() }

object SwatchGallery : DsGallery {
    override val entries: List<DsGalleryEntry> = listOf(DsGalleryEntry("Swatch", "default") { SwatchDefault() })
}
