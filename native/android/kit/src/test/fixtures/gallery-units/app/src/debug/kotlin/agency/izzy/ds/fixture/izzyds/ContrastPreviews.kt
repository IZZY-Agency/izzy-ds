// test input: a weak and a blurred text on the screen, and a weak one in a dialog with no surface, on the scrim.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog

@Composable
private fun Screen() = Column(Modifier.fillMaxSize().background(Color.White)) {
    BasicText("weak", Modifier.testTag("weak-text"), style = TextStyle(color = Color(0xFF999999)))
    BasicText("blurred", Modifier.blur(4.dp), TextStyle(color = Color.Black))
}

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-contrast", "screen")
@Composable
private fun FixtureContrast() = Screen()

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-contrast", "dialog")
@Composable
private fun FixtureContrastDialog() {
    Screen()
    Dialog(onDismissRequest = {}) { BasicText("black on the scrim", style = TextStyle(color = Color.Black)) }
}
