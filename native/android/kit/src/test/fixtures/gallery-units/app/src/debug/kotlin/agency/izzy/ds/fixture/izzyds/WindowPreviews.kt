// test input: previews that open a second window. Each window holds a 30 dp touch target, a known finding of the
// Accessibility Test Framework (TouchTargetSizeCheck), and the content under it has none, but for the last two previews.
// One has a target in its own window and in the popup, and between them a dialog the framework can't read. The other has
// targets with and without a name of their own in its window and in a dialog.
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import android.content.Context
import android.graphics.Rect
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.Button
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.Popup

@Composable
internal fun SmallTarget(label: String, modifier: Modifier = Modifier) =
    Box(modifier.size(30.dp).background(Color.White).clickable {}.semantics { contentDescription = label })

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

internal fun smallButton(context: Context, viewId: Int) =
    Button(context).apply { id = viewId; text = "view"; minWidth = 0; minHeight = 0; minimumWidth = 0; minimumHeight = 0 }

/** Compose widens a small target to 48 dp where it has room; here it does not, so each one below gives a finding. */
@Composable
internal fun WithoutWidening(content: @Composable () -> Unit) {
    val usual = LocalViewConfiguration.current
    val narrow = object : ViewConfiguration by usual { override val minimumTouchTargetSize = DpSize.Zero }
    CompositionLocalProvider(LocalViewConfiguration provides narrow, content = content)
}

/** A view that draws a button of its own and tells accessibility of it as a virtual child, by the resource name [named]. */
internal class DrawnButton(context: Context, private val named: String) : View(context) {
    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = object : AccessibilityNodeProvider() {
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo {
            val host = this@DrawnButton
            if (virtualViewId == HOST_VIEW_ID) {
                return AccessibilityNodeInfo.obtain(host).also {
                    onInitializeAccessibilityNodeInfo(it)
                    it.addChild(host, 1)
                }
            }
            return AccessibilityNodeInfo.obtain(host, virtualViewId).also { node ->
                node.setParent(host)
                node.packageName = context.packageName
                node.className = Button::class.java.name
                node.viewIdResourceName = named
                node.contentDescription = "open"
                node.isClickable = true
                node.isEnabled = true
                node.isVisibleToUser = true
                node.isImportantForAccessibility = true
                val at = IntArray(2)
                getLocationOnScreen(at)
                node.setBoundsInScreen(Rect(at[0], at[1], at[0] + width, at[1] + height))
            }
        }
    }
}

/** The name, the count and the place of each finding's element are what this preview is for. */
@OptIn(ExperimentalComposeUiApi::class)
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-names", "default")
@Composable
private fun FixtureNames() = WithoutWidening {
    Column {
        SmallTarget("open", Modifier.padding(5.dp).testTag("alone"))
        SmallTarget("open", Modifier.padding(5.dp))
        SmallTarget("open", Modifier.padding(5.dp).testTag("in-both-windows"))
        SmallTarget("open", Modifier.padding(5.dp).testTag("one-off-the-screen"))
        AndroidView({ smallButton(it, android.R.id.button1) }, Modifier.padding(5.dp).size(30.dp))
        // printed by their tags, as in the gallery screen: the first of the three is large enough and fails nothing
        Row(Modifier.semantics { testTagsAsResourceId = true }) {
            SmallTarget("open", Modifier.padding(5.dp).size(60.dp).testTag("twice"))
            SmallTarget("open", Modifier.padding(5.dp).testTag("twice"))
            SmallTarget("open", Modifier.padding(5.dp).testTag("twice"))
            SmallTarget("open", Modifier.padding(5.dp).testTag("n".repeat(250)))
        }
        // one resource name on a view and on a button a custom view draws, which no tree of views holds
        Row {
            AndroidView({ smallButton(it, android.R.id.button2) }, Modifier.padding(5.dp).size(30.dp))
            AndroidView({ DrawnButton(it, "android:id/button2") }, Modifier.padding(5.dp).size(30.dp))
        }
    }
    Box(Modifier.offset(y = 5000.dp).size(30.dp).testTag("one-off-the-screen"))
    Dialog(onDismissRequest = {}) {
        WithoutWidening { // again: a dialog provides its own view configuration
            Column {
                SmallTarget("open", Modifier.padding(20.dp).testTag("in-the-dialog"))
                SmallTarget("open", Modifier.padding(20.dp).testTag("in-both-windows"))
            }
        }
    }
}
