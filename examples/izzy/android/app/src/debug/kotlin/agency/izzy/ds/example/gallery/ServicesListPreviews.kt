package agency.izzy.ds.example.gallery

import agency.izzy.ds.example.ui.services.ServicesScreen
import agency.izzy.ds.example.ui.theme.ExampleFonts
import agency.izzy.ds.kit.DsGalleryEntry
import agency.izzy.ds.kit.DsState
import agency.izzy.ds.tokens.DsMatrix
import agency.izzy.ds.tokens.DsTheme
import androidx.compose.runtime.Composable

// The services screen, whole and edge to edge as the app shows it (so not in a Specimen). It has no spec: it
// uses the specced top bar, card and button, and is rendered and audited like them.

@DsMatrix
@DsState("ServicesList", "default")
@Composable
private fun ServicesListDefault() = DsTheme(fonts = ExampleFonts) { ServicesScreen() }

internal val servicesListEntries = listOf(
    DsGalleryEntry("ServicesList", "default") { ServicesListDefault() },
)
