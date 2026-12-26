// test input: the order and the places of the elements of one screen on the JVM (element-order/ElementOrder.kt).
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.repo.ELEMENT_ORDER
import agency.izzy.ds.kit.repo.elementOrder
import agency.izzy.ds.kit.repo.showElementOrder
import agency.izzy.ds.kit.ElementNames
import agency.izzy.ds.kit.LiveTree
import agency.izzy.ds.kit.nodesOf
import agency.izzy.ds.kit.runJvmAtfInWindows
import agency.izzy.ds.kit.viewsOf
import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.github.takahirom.roborazzi.InternalRoborazziApi
import com.github.takahirom.roborazzi.fetchRobolectricWindowRoots
import com.google.android.apps.common.testing.accessibility.framework.uielement.AccessibilityHierarchyAndroid
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowBuild

private const val TEST_TAG = "androidx.compose.ui.semantics.testTag"

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w400dp-h800dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ElementOrderTest {
    @OptIn(InternalRoborazziApi::class)
    @Test
    fun theElementsAndTheirPlacesAreTheSameOnEveryEngineAndAtEveryRun() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.showElementOrder()
        shadowOf(Looper.getMainLooper()).idle()
        repeat(3) {
            val atf = runJvmAtfInWindows(activity.window.decorView) { fetchRobolectricWindowRoots().map { it.decorView } }
            assertEquals(atf.results.filter { it.type == "NOT_RUN" && it.check == "WindowNotRead" }.toString(), true, atf.completed)
            assertEquals(ELEMENT_ORDER.joinToString("\n"), elementOrder(atf.results).joinToString("\n"))
        }
    }

    /** An element's place is looked up: with thousands of them the work would else grow by the square, on the main thread. */
    @Test
    fun aLargeWindowIsGoneThroughOnceForAllOfItsElements() {
        val activity = Robolectric.buildActivity(Activity::class.java).setup().get()
        activity.setContentView(FrameLayout(activity).apply { repeat(3000) { addView(View(activity).apply { id = android.R.id.button1 }, 10, 10) } })
        val live = LiveTree(activity.window.decorView)
        val elements = AccessibilityHierarchyAndroid.newBuilder(activity.window.decorView).build().activeWindow.allViews
        val places = elements.filter { it.resourceName == "android:id/button1" }.map { live.placeOf(it)?.place }
        assertEquals((1..3000).toList(), places)
        assertEquals("once live, and once as the framework has it", 2, live.passes)
    }
    /** An empty tag names neither a node nor its text, which goes by what it is in, as one without a tag does. */
    @Test
    fun anEmptyTagIsNoNameOfANodeOrOfItsText() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent { Box(Modifier.testTag("around").semantics(mergeDescendants = true) {}) { BasicText("a text", Modifier.testTag("")) } }
        shadowOf(Looper.getMainLooper()).idle()
        val names = ElementNames(listOf(activity.window.decorView))
        val nodes = viewsOf(activity.window.decorView.rootView).filterIsInstance<ViewRootForTest>().flatMap { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }
        val text = nodes.single { SemanticsProperties.Text in it.config }
        assertEquals("" to null, text.config[SemanticsProperties.TestTag] to names.of(text))
        assertEquals("around", names.ofText(text)?.name)
    }

    /** What tells one element from another: a window where any of it is another when it is read again has no element known. */
    @Test
    fun aPartThatDiffersInOneThingWhenItIsReadAgainMakesItsWindowsElementsUnknown() {
        val things: Map<String, AccessibilityNodeInfo.() -> Unit> = mapOf(
            "nothing" to {},
            "class" to { className = "test.Other" },
            "resource name" to { viewIdResourceName = "android:id/button2" },
            "test tag" to { extras.putCharSequence(TEST_TAG, "other") },
            "text" to { text = "other" },
            "description" to { contentDescription = "other" },
            "state" to { stateDescription = "other" },
            "hint" to { hintText = "other" },
            "enabled" to { isEnabled = false },
            "clickable" to { isClickable = true },
            "long clickable" to { isLongClickable = true },
            "bounds" to { setBoundsInScreen(Rect(1, 2, 3, 4)) },
        )
        val prior = Build.FINGERPRINT
        ShadowBuild.setFingerprint("roborazzi") // as [runJvmAtf]: else the framework reads views alone, not what they describe
        val unknown = try {
            things.mapValues { (_, change) ->
                val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
                var again = false
                activity.setContent { AndroidView({ OnePart(it) { if (again) change() } }, Modifier.size(30.dp)) }
                shadowOf(Looper.getMainLooper()).idle() // laid out: the framework goes through what is shown
                val live = LiveTree(activity.window.decorView)
                val elements = AccessibilityHierarchyAndroid.newBuilder(activity.window.decorView).build().activeWindow.allViews
                assertEquals("the part is there: ${elements.map { it.className }}", 1, elements.count { it.className?.toString() == "test.Part" })
                again = true
                live.match(elements.first()).unknown
            }
        } finally {
            ShadowBuild.setFingerprint(prior)
        }
        assertEquals(things.mapValues { (thing, _) -> if (thing == "nothing") null else "tree-changed" }.toString(), unknown.toString())
    }

    /** A view that describes one part of itself, changed by [change]. */
    private class OnePart(context: Context, private val change: AccessibilityNodeInfo.() -> Unit) : View(context) {
        override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = object : AccessibilityNodeProvider() {
            override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo {
                val host = this@OnePart
                if (virtualViewId == HOST_VIEW_ID) return AccessibilityNodeInfo(host).also { host.onInitializeAccessibilityNodeInfo(it); it.addChild(host, 1) }
                return AccessibilityNodeInfo(host, virtualViewId).also {
                    it.setParent(host)
                    it.packageName = context.packageName
                    it.className = "test.Part"
                    it.isEnabled = true
                    it.isVisibleToUser = true
                    it.availableExtraData = listOf(TEST_TAG) // what the framework asks for a tag by, in a request of its own
                    it.change()
                }
            }

            override fun addExtraDataToAccessibilityNodeInfo(virtualViewId: Int, info: AccessibilityNodeInfo, extraDataKey: String, arguments: Bundle?) {
                if (extraDataKey == TEST_TAG) info.change()
            }
        }
    }
}
