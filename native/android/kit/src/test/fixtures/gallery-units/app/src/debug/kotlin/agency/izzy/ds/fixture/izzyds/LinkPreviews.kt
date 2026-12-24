// test input: a link whose text is an English phrase the Accessibility Test Framework calls unclear, in a French
// configuration and in two English ones.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.tooling.preview.Preview

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@Preview(name = "izzy.light.ltr.default.fr", locale = "fr")
@Preview(name = "izzy.light.ltr.largest.en", locale = "en", fontScale = 2f)
@DsState("fixture-link", "default")
@Composable
private fun FixtureLink() = BasicText(
    buildAnnotatedString { withLink(LinkAnnotation.Url("https://izzy.agency")) { append("click here") } },
)
