// test input: names that cannot be, or cannot both be, folders of the goldens.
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

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-case", "default")
@Composable
private fun FixtureCaseLower() = BasicText("lower")

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-Case", "other")
@Composable
private fun FixtureCaseUpper() = BasicText("upper")

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-state-case", "hover")
@Composable
private fun FixtureStateLower() = BasicText("hover")

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-state-case", "Hover")
@Composable
private fun FixtureStateUpper() = BasicText("Hover")
