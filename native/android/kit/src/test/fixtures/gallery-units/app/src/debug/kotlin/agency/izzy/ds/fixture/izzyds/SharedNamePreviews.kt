// test input: elements that share a name with one the framework does not judge, or whose tag is written like a name the kit
// or izzy-ds makes (issue #214).
package agency.izzy.ds.fixture.izzyds

import agency.izzy.ds.kit.DsState
import android.content.Context
import android.graphics.Rect
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog

@OptIn(ExperimentalComposeUiApi::class)
private val named = Modifier.semantics { testTagsAsResourceId = true }

/** Two rows of one tag stay composed; the first is scrolled fully out, so the framework has the second alone. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "scrolled-out")
@Composable
private fun FixtureScrolledOut() = WithoutWidening {
    Column(named.height(200.dp).verticalScroll(rememberScrollState(Int.MAX_VALUE))) {
        SmallTarget("first", Modifier.padding(5.dp).testTag("row"))
        Box(Modifier.size(100.dp, 600.dp))
        SmallTarget("second", Modifier.padding(5.dp).testTag("row"))
    }
}

/** A view hidden from the framework, and a button another view draws and names as that one. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "hidden-view")
@Composable
private fun FixtureHiddenView() = WithoutWidening {
    Row {
        AndroidView({ smallButton(it, android.R.id.button3).apply { visibility = View.INVISIBLE } }, Modifier.padding(5.dp).size(30.dp))
        AndroidView({ DrawnButton(it, "android:id/button3") }, Modifier.padding(5.dp).size(30.dp))
    }
}

/** Two buttons that views draw under one name: nothing outside those views tells which is the first. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "drawn-twice")
@Composable
private fun FixtureDrawnTwice() = WithoutWidening {
    Row {
        AndroidView({ DrawnButton(it, "android:id/button3") }, Modifier.padding(5.dp).size(30.dp))
        AndroidView({ DrawnButton(it, "android:id/button3") }, Modifier.padding(5.dp).size(30.dp))
    }
}

/** A tag written like a name in the second window, beside a dialog that has that name. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "window-prefix")
@Composable
private fun FixtureWindowPrefix() = WithoutWidening {
    Column(named) { SmallTarget("a tag", Modifier.padding(5.dp).testTag("window 2: row")) }
    Dialog(onDismissRequest = {}) {
        WithoutWidening { Column(named) { SmallTarget("in the dialog", Modifier.padding(20.dp).testTag("row")) } }
    }
}

/** A tag written like the second of two rows, on an element that is scrolled fully out, beside two rows. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "numbering")
@Composable
private fun FixtureNumbering() = WithoutWidening {
    Column(named.height(200.dp).verticalScroll(rememberScrollState(Int.MAX_VALUE))) {
        SmallTarget("a tag", Modifier.padding(5.dp).testTag("row (2)"))
        Box(Modifier.size(100.dp, 600.dp))
        SmallTarget("first", Modifier.padding(5.dp).testTag("row"))
        SmallTarget("second", Modifier.padding(5.dp).testTag("row"))
    }
}

/** A view that describes a part of itself by [describe], which is told how often it was asked before; with [more], one part more at each asking. */
private class SelfDescribed(context: Context, private val more: Boolean, private val describe: AccessibilityNodeInfo.(asked: Int) -> Unit) : View(context) {
    private var asked = 0
    private var parts = 0
    override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = object : AccessibilityNodeProvider() {
        override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo {
            val host = this@SelfDescribed
            if (virtualViewId == HOST_VIEW_ID) {
                return AccessibilityNodeInfo(host).also {
                    host.onInitializeAccessibilityNodeInfo(it)
                    parts = if (more) parts + 1 else 1
                    for (part in 1..parts) it.addChild(host, part)
                }
            }
            return AccessibilityNodeInfo(host, virtualViewId).also {
                it.setParent(host)
                it.packageName = context.packageName
                it.className = "test.Part"
                it.isVisibleToUser = true
                it.describe(asked++)
            }
        }
    }
}

/** A row that is too small, beside a view that describes itself by [describe]. */
@Composable
private fun RowBeside(more: Boolean = false, around: Modifier = named, describe: AccessibilityNodeInfo.(asked: Int) -> Unit) = WithoutWidening {
    Row(around) {
        SmallTarget("a row", Modifier.padding(5.dp).testTag("row"))
        AndroidView({ SelfDescribed(it, more, describe) }, Modifier.padding(5.dp).size(30.dp))
    }
}

/** A tree that has other elements when it is read again: nothing in it can be placed. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "restless")
@Composable
private fun FixtureRestless() = RowBeside(more = true) {}

/** The same without `testTagsAsResourceId`: the row can't be told, and is called by its tag all the same (#235). */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "restless-tag")
@Composable
private fun FixtureRestlessTag() = RowBeside(more = true, around = Modifier) {}

/** One with a part, too small to touch, that says something else each time, as a clock does: that part alone can't be told. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "restless-words")
@Composable
private fun FixtureRestlessWords() = RowBeside { asked ->
    contentDescription = "part $asked"
    isEnabled = true
    isClickable = true
    setBoundsInScreen(Rect(0, 0, 40, 40))
}

/** A view that fails when the kit reads the tree again, after the framework has read and judged it. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "unread-again")
@Composable
private fun FixtureUnreadAgain() = RowBeside {
    // by who asks: how often the framework asks in its own one reading is its own affair
    check(Throwable().stackTrace.none { "LiveTree" in it.className }) { "the part cannot be read twice" }
}

/** A view that opens a window when accessibility first asks for it. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "window-opened")
@Composable
private fun FixtureWindowOpened() {
    val context = LocalContext.current
    RowBeside { asked -> if (asked == 0) android.app.Dialog(context).show() }
}

/** An empty tag names nothing: the element is one without a name. */
@Preview(name = "izzy.light.ltr.default.en", locale = "en")
@DsState("fixture-shared-names", "empty-tag")
@Composable
private fun FixtureEmptyTag() = WithoutWidening { Column(named) { SmallTarget("a target", Modifier.padding(5.dp).testTag("")) } }
