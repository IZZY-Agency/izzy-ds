// test input: one plain black square, so that a golden with a known number of other pixels can be made from its capture.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-square", "default")
@Composable
private fun FixtureSquare() = Box(Modifier.size(100.dp).background(Color.Black))
