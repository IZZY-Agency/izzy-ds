// test input: previews that open a second window. Each window holds a 30 dp touch target, a known finding of the
// Accessibility Test Framework (TouchTargetSizeCheck), and the content under it has none, but for the last preview: a
// target in the preview's own window and in the popup, and between them a dialog the framework can't read.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup

@Composable
private fun SmallTarget(label: String) =
    Box(Modifier.size(30.dp).background(Color.White).clickable {}.semantics { contentDescription = label })

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-dialog", "default")
@Composable
private fun FixtureDialog() {
    BasicText("under the dialog")
    Dialog(onDismissRequest = {}) { SmallTarget("in the dialog") }
}

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-popup", "default")
@Composable
private fun FixturePopup() {
    BasicText("under the popup")
    Popup { SmallTarget("in the popup") }
}

private object Unreadable : View.AccessibilityDelegate() {
    override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo): Unit =
        throw IllegalStateException("the dialog cannot be read")
}

@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-unreadable-dialog", "default")
@Composable
private fun FixtureUnreadableDialog() {
    SmallTarget("under the dialog")
    Dialog(onDismissRequest = {}) {
        val window = LocalView.current.rootView
        SideEffect { window.accessibilityDelegate = Unreadable }
        BasicText("in the dialog")
    }
    Popup { SmallTarget("in the popup") }
}
