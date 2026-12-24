// test input: hand-written previews that take a configuration's name. `same` and `no-locale` render with
// that configuration's settings; each of the others differs in the setting its state names.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import android.content.res.Configuration
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview

@Preview(name = "izzy.dark.ltr.largest.en", locale = "en", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES)
@DsState("fixture-borrowed", "same")
@Composable
private fun FixtureBorrowedSame() = BasicText("borrowed")

@Preview(name = "izzy.dark.ltr.largest.en", locale = "en", uiMode = Configuration.UI_MODE_NIGHT_YES)
@DsState("fixture-borrowed", "font-scale")
@Composable
private fun FixtureBorrowedFontScale() = BasicText("borrowed")

@Preview(name = "izzy.dark.ltr.largest.en", locale = "en", fontScale = 2f)
@DsState("fixture-borrowed", "night-mode")
@Composable
private fun FixtureBorrowedNightMode() = BasicText("borrowed")

@Preview(name = "izzy.light.ltr.default.fr", locale = "en")
@DsState("fixture-borrowed", "locale")
@Composable
private fun FixtureBorrowedLocale() = BasicText("borrowed")

@Preview(name = "izzy.light.rtl.default.ar-XB", locale = "en")
@DsState("fixture-borrowed", "direction")
@Composable
private fun FixtureBorrowedDirection() = BasicText("borrowed")

@Preview(name = "izzy.light.ltr.default.en")
@DsState("fixture-borrowed", "no-locale")
@Composable
private fun FixtureBorrowedNoLocale() = BasicText("borrowed")
