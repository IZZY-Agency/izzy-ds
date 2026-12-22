// test input: the gallery entry's one state as a preview, in every configuration of the fixture's DsMatrix, as an app
// writes it (the example's gallery/*Previews.kt).
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import agency.izzy.ds.tokens.DsMatrix
import androidx.compose.runtime.Composable

@DsMatrix
@DsState("fixture-card", "default")
@Composable
private fun FixtureCardDefault() = AppGallery.entries.single().content()
