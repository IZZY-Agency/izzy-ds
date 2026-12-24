// test input: the longest name a folder of the goldens can have, and one that is longer.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview

// 255 and 256 characters: the longest name a folder can have, and one more
private const val LONGEST = "long-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
private const val TOO_LONG = LONGEST + "x"

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-long", LONGEST)
@Composable
private fun FixtureLongest() = BasicText("longest")

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-long", TOO_LONG)
@Composable
private fun FixtureTooLong() = BasicText("too long")
