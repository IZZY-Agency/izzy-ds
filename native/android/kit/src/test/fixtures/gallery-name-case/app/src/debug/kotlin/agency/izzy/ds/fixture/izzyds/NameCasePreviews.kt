// test input: names that cannot both be folders of the goldens on macOS and Windows. The two components are never in one
// scope, and the second state is in a configuration of the nightly tier only.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.tooling.preview.Preview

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

@Preview(name = "izzy.light.ltr.default.fr", locale = "fr")
@DsState("fixture-state-case", "Hover")
@Composable
private fun FixtureStateUpper() = BasicText("Hover")
