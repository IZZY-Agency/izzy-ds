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
private fun Modifier.target(tag: String) = size(30.dp).testTag(tag).clickable(role = Role.Button) {}

/** Shows the screen: rows of one tag of which the first is scrolled fully out, one drawn above its neighbours, views, a list. */
@OptIn(ExperimentalComposeUiApi::class)
fun ComponentActivity.showElementOrder() = setContent {
    TooSmall { Screen() }
    Dialog(onDismissRequest = {}) {
        TooSmall { // again: a dialog provides its own view configuration
            Column(Modifier.semantics { testTagsAsResourceId = true }) {
                Box(Modifier.target("row"))
                Box(Modifier.target("in the dialog"))
            }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun Screen() {
    Column(Modifier.semantics { testTagsAsResourceId = true }) {
        Column(Modifier.testTag("scrolling").height(100.dp).verticalScroll(ScrollState(Int.MAX_VALUE))) {
            Box(Modifier.target("row"))
            Box(Modifier.size(30.dp, 400.dp))
            Box(Modifier.target("row"))
            Box(Modifier.target("row"))
        }
        Row {
            Box(Modifier.zIndex(1f).target("above"))
            Box(Modifier.target("beside"))
            AndroidView({ smallButton(it, android.R.id.button1) }, Modifier.size(30.dp))
            AndroidView({ smallButton(it, android.R.id.button2).apply { visibility = View.INVISIBLE } }, Modifier.size(30.dp))
            AndroidView({ smallButton(it, android.R.id.button1) }, Modifier.size(30.dp))
        }
        LazyColumn(Modifier.testTag("list").height(100.dp)) { items(List(20) { it }) { Box(Modifier.target("item")) } }
        Untagged("text")
    }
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
 * Each element of the screen and the dialog that has a name (the views of the window's own frame aside, which an engine and a
 * theme choose), as window, name and place, and how many elements of both windows have the name; in the order of the
 * framework's results of one check, which gives one for every element that is too small or takes no click. An element that no
 * live node or View is, or that two are, has another count, another place or none.
 */
fun elementOrder(results: List<AtfResult>): List<String> = results
    .filter { it.check == "TouchTargetSizeCheck" && it.elementName != null && (!it.element.startsWith("android:id/") || "button" in it.element) }
    .map { "${it.elementWindow} ${it.element} at ${it.elementPlace ?: it.elementUnplaced} of ${it.elementName!!.count}" }

/** What [elementOrder] is on every engine. */
val ELEMENT_ORDER = listOf(
    "1 scrolling at 1 of 1", "1 row at 2 of 4", "1 row at 3 of 4",
    "1 beside at 1 of 1", "1 android:id/button1 at 1 of 2", "1 android:id/button1 at 2 of 2", "1 above at 1 of 1", // the last drawn
    "1 list at 1 of 1", "1 item at 1 of 4", "1 item at 2 of 4", "1 item at 3 of 4", "1 item at 4 of 4",
    "2 row at 1 of 4", "2 in the dialog at 1 of 1",
)
