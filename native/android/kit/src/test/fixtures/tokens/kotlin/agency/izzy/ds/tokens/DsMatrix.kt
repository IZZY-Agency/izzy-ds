// test input: the shape `izzy-ds build` generates for DsMatrix.kt (src/adapters/android/tokens/matrix.ts, renderMatrixKt),
// with two previews from test/adapters/android/matrix.test.ts. It imports ui-tooling-preview, which every variant then
// needs to compile (issue #159).
package agency.izzy.ds.tokens

import android.content.res.Configuration
import androidx.compose.ui.tooling.preview.Preview

// Android Studio applies no brand or high-contrast override: it shows those previews in the default theme. The kit
// renders each through IzzyDsThemeBridge.
@Preview(name = "izzy.light.ltr.default.fr", group = "izzy/light", locale = "fr", fontScale = 1f, uiMode = Configuration.UI_MODE_NIGHT_NO or Configuration.UI_MODE_TYPE_NORMAL)
@Preview(name = "izzy.dark.ltr.largest.en", group = "izzy/dark", locale = "en", fontScale = 2f, uiMode = Configuration.UI_MODE_NIGHT_YES or Configuration.UI_MODE_TYPE_NORMAL)
// izzy-ds: DsMatrix is izzy-ds's public annotation name, which apps use; a lint's Previews-suffix naming convention is no reason to rename it
@Suppress("ComposePreviewNaming")
annotation class DsMatrix
