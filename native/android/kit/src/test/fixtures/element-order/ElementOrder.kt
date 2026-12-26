// test input: one screen and its dialog, and which elements of it the kit's accessibility run names, in the order the
// framework gives them (issue #214). The kit's own suite runs it on the JVM (gallery-units/, ElementOrderTest) and CI's
// emulator job on a device (test/integration/android/device-tests/ElementOrderDeviceTest.kt), both against ELEMENT_ORDER.
package agency.izzy.ds.kit.repo

import agency.izzy.ds.kit.AtfResult
import android.content.Context
import android.view.View
import android.widget.Button
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.zIndex

// every target is too small, and stays so ([TooSmall]), as the framework gives no result for one that is large enough
// and each has a [width] of its own, which the framework's message says: what shows which one it is, whatever it is called.
// Below 32: at the edge of the screen that is wide enough, and the message is then of the height alone
private fun Modifier.target(tag: String, width: Int) = testTag(tag).unnamed(width)

private fun Modifier.unnamed(width: Int) = size(width.dp, 30.dp).clickable(role = Role.Button) {}

/**
 * Shows the screen: rows of one tag of which the first is scrolled fully out, one drawn above its neighbours, views, a list, and
 * under them two without a name and two with a tag that is no resource name, as in an app that does not ask for that, which are
 * called by it all the same (issue #235).
 */
@OptIn(ExperimentalComposeUiApi::class)
fun ComponentActivity.showElementOrder() = setContent {
    TooSmall { Screen() }
    Dialog(onDismissRequest = {}) {
        TooSmall { // again: a dialog provides its own view configuration
            Column(Modifier.semantics { testTagsAsResourceId = true }) {
                Box(Modifier.target("row", 14))
                Box(Modifier.target("in the dialog", 15))
            }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun Screen() = Column {
    Column(Modifier.semantics { testTagsAsResourceId = true }) {
        Column(Modifier.testTag("scrolling").height(100.dp).verticalScroll(ScrollState(Int.MAX_VALUE))) {
            Box(Modifier.target("row", 11))
            Box(Modifier.size(30.dp, 400.dp))
            Box(Modifier.target("row", 12))
            Box(Modifier.target("row", 13))
        }
        Row {
            Box(Modifier.zIndex(1f).target("above", 16))
            Box(Modifier.target("beside", 17))
            AndroidView({ smallButton(it, android.R.id.button1) }, Modifier.size(18.dp, 30.dp))
            AndroidView({ smallButton(it, android.R.id.button2).apply { visibility = View.INVISIBLE } }, Modifier.size(30.dp))
            AndroidView({ smallButton(it, android.R.id.button1) }, Modifier.size(19.dp, 30.dp))
        }
        LazyColumn(Modifier.testTag("list").height(100.dp)) { items(List(20) { it }) { Box(Modifier.target("item", 20 + it)) } }
        Untagged("text")
    }
    Box(Modifier.unnamed(6))
    Box(Modifier.target("no resource", 7))
    Box(Modifier.target("no resource", 8))
    Box(Modifier.unnamed(9))
}

/** Without the 48 dp Compose gives a smaller target where there is room. */
@Composable
private fun TooSmall(content: @Composable () -> Unit) {
    val usual = LocalViewConfiguration.current
    val narrow = object : ViewConfiguration by usual { override val minimumTouchTargetSize = DpSize.Zero }
    CompositionLocalProvider(LocalViewConfiguration provides narrow, content = content)
}

private fun smallButton(context: Context, viewId: Int) =
    Button(context).apply { id = viewId; text = "view"; minWidth = 0; minHeight = 0; minimumWidth = 0; minimumHeight = 0 }

@Composable
private fun Untagged(text: String) = BasicText(text)

/**
 * Each element of the screen and the dialog that is one of theirs (the views of the window's own frame aside, which an engine
 * and a theme choose): its window, what it is printed by, its own name, its place, how many elements of both windows have the
 * name, and the width the framework says it has, which is the target's own. In the order of the framework's results of one
 * check, which gives one for every element that is too small or takes no click. An element that no live node or View is, or that
 * two are, has another count, another place or none. The number behind a class counts the frame's views too, so it is left out,
 * and the order of the list stands for it.
 */
fun elementOrder(results: List<AtfResult>): List<String> = results
    .filter { it.check == "TouchTargetSizeCheck" && (if (it.elementName == null) it.type == "ERROR" else !it.element.startsWith("android:id/") || "button" in it.element) }
    .map {
        val own = it.elementName?.let { n -> "${n.name} of ${n.count}" } ?: "no name"
        val width = Regex("(\\d+)dp x ").find(it.message)?.let { m -> "${m.groupValues[1]} wide" } ?: "no target"
        "${it.elementWindow} ${it.element.replace(Regex("#\\d+$"), "")} at ${it.elementPlace ?: it.elementUnplaced}, $own, $width"
    }

/** What [elementOrder] is on every engine. */
val ELEMENT_ORDER = listOf(
    "1 scrolling at 1, scrolling of 1, no target",
    "1 row at 2, row of 4, 12 wide",
    "1 row at 3, row of 4, 13 wide",
    "1 beside at 1, beside of 1, 17 wide",
    "1 android:id/button1 at 1, android:id/button1 of 2, 18 wide",
    "1 android:id/button1 at 2, android:id/button1 of 2, 19 wide",
    "1 above at 1, above of 1, 16 wide", // the last drawn
    "1 list at 1, list of 1, no target",
    "1 item at 1, item of 4, 20 wide",
    "1 item at 2, item of 4, 21 wide",
    "1 item at 3, item of 4, 22 wide",
    "1 item at 4, item of 4, 23 wide",
    "1 class:android.widget.Button at null, no name, 6 wide",
    "1 no resource at 1, no resource of 2, 7 wide",
    "1 no resource at 2, no resource of 2, 8 wide",
    "1 class:android.widget.Button at null, no name, 9 wide",
    "2 row at 1, row of 4, 14 wide",
    "2 in the dialog at 1, in the dialog of 1, 15 wide",
)
