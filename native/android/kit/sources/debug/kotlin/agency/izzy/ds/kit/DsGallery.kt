package agency.izzy.ds.kit

import androidx.compose.runtime.Composable

/**
 * One component state the gallery can show. [content] calls the app's `DsTheme` with its own `DsFonts` and no brand or
 * appearance argument: the kit picks those through the generated theme bridge.
 */
class DsGalleryEntry(val component: String, val state: String, val content: @Composable () -> Unit)

/** The app's gallery: a Kotlin `object` named by the `izzyds.gallery` meta-data of [IzzyDsGalleryActivity]. */
interface DsGallery {
    val entries: List<DsGalleryEntry>
}
