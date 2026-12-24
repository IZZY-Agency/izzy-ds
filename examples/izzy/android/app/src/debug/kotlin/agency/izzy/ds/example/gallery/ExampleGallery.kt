package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.kit.DsGallery
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.tokens.DsColor
import agency.izzy.ds.tokens.DsSpace
import agency.izzy.ds.tokens.DsTheme
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

/**
 * The example's component gallery for izzy-ds (the debug manifest's `izzyds.gallery`): one entry per state of each
 * spec, and the services screen, each the same content as its preview, so the rendered checks and Android Studio show
 * the same thing.
 */
object ExampleGallery : DsGallery {
    override val entries: List<DsGalleryEntry> =
        buttonEntries + textFieldEntries + cardEntries + navigationEntries + emptyStateEntries + servicesListEntries
}

/**
 * One specimen as a preview and a gallery entry render it: the app's theme with its own fonts and no brand or
 * appearance of its own (the kit's bridge sets them), on the page's surface, a gutter clear of the screen's edges.
 */
@Composable
internal fun Specimen(content: @Composable () -> Unit) {
    DsTheme(fonts = ExampleFonts) {
        Box(Modifier.background(DsColor.surfacePage).padding(DsSpace.pageGutter)) { content() }
    }
}
