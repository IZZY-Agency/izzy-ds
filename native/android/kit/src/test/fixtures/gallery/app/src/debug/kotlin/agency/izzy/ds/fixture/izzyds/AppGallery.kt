// test input: a gallery with one entry.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsGallery
import agency.izzy.ds.kit.DsGalleryEntry
import androidx.compose.foundation.text.BasicText

object AppGallery : DsGallery {
    override val entries: List<DsGalleryEntry> = listOf(DsGalleryEntry("fixture-card", "default") { BasicText("fixture card") })
}
