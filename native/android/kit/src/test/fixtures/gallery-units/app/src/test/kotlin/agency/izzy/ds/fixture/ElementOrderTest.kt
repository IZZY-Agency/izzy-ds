// test input: the order and the places of the elements of one screen on the JVM (element-order/ElementOrder.kt).
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.repo.ELEMENT_ORDER
import agency.izzy.ds.kit.repo.elementOrder
import agency.izzy.ds.kit.repo.showElementOrder
import agency.izzy.ds.kit.ElementNames
import agency.izzy.ds.kit.LiveTree
import agency.izzy.ds.kit.nodesOf
import agency.izzy.ds.kit.runJvmAtf
import agency.izzy.ds.kit.runJvmAtfInWindows
import agency.izzy.ds.kit.viewsOf
import android.content.Context
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeProvider
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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

private const val HOST = View.NO_ID // the view itself, among the numbers of its parts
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

    /**
     * The framework asks a node for its tag in a request of its own and goes on without one when that brings none, here as the
     * composition answers no such request: the element is still called by the tag of the live node it is (issue #235).
     */
    @Test
    fun anElementGoesByTheTagOfItsNodeAlsoWhenTheFrameworkGotNone() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent { Box(Modifier.testTag("tagged").size(30.dp).clickable {}) }
        shadowOf(Looper.getMainLooper()).idle()
        val window = activity.window.decorView
        withoutTagRequests(window)
        val prior = Build.FINGERPRINT
        ShadowBuild.setFingerprint("roborazzi") // as [runJvmAtf]
        try {
            val elements = AccessibilityHierarchyAndroid.newBuilder(window).build().activeWindow.allViews
            assertEquals("the framework has no tag", emptyList<String>(), elements.mapNotNull { e -> val tag: CharSequence? = e.testTag; tag?.toString() })
        } finally {
            ShadowBuild.setFingerprint(prior)
        }
        val tagged = runJvmAtf(window).filter { it.elementName != null && !it.element.startsWith("android:id/") }.map { listOf(it.element, it.elementKind, it.elementPlace, it.elementName) }.distinct()
        assertEquals("[[tagged, name, 1, ElementName(name=tagged, count=1)]]", tagged.toString())
    }

    /**
     * Two controls that nothing the kit compares tells apart, as the framework got the tag of neither: what is left is the order
     * the composition gives them in, the same at both reads, so each goes by its own tag. Which is which is told here by one being
     * checkable, which the kit doesn't compare.
     */
    @Test
    fun twoElementsAlikeInAllThatIsComparedGoByTheirOrder() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent {
            Column {
                Box(Modifier.testTag("plain").size(30.dp).clickable {})
                Box(Modifier.testTag("checkable").size(30.dp).clickable {})
            }
        }
        shadowOf(Looper.getMainLooper()).idle()
        val window = activity.window.decorView
        val nodes = viewsOf(window).filterIsInstance<ViewRootForTest>().flatMap { nodesOf(it.semanticsOwner.unmergedRootSemanticsNode) }
        val ids = nodes.filter { SemanticsProperties.TestTag in it.config }.associate { it.id to it.config[SemanticsProperties.TestTag] }
        withoutTagRequests(window) { id ->
            if (id in ids) setBoundsInScreen(Rect(0, 0, 60, 60))
            if (ids[id] == "checkable") isCheckable = true
        }
        val prior = Build.FINGERPRINT
        ShadowBuild.setFingerprint("roborazzi") // as [runJvmAtf]
        try {
            val live = LiveTree(window)
            val two = AccessibilityHierarchyAndroid.newBuilder(window).build().activeWindow.allViews.filter { it.isClickable }
            val compared = two.map { e ->
                val texts: List<CharSequence?> = listOf(e.className, e.accessibilityClassName, e.resourceName, e.testTag, e.text, e.contentDescription, e.stateDescription, e.hintText)
                val b = e.boundsInScreen
                texts.map { it?.toString() } + listOf(b.left, b.top, b.right, b.bottom, e.isEnabled, e.isClickable, e.isLongClickable)
            }
            assertEquals("two, alike in all that is compared: $compared", 2 to 1, compared.size to compared.distinct().size)
            assertEquals("the framework has no tag", null, compared.first()[3])
            val named = two.map { e -> listOf(if (e.isCheckable == true) "checkable" else "plain", live.nameOf(e), live.placeOf(e)?.place, live.match(e).unknown) }
            assertEquals("[[plain, plain, 1, null], [checkable, checkable, 1, null]]", named.toString())
        } finally {
            ShadowBuild.setFingerprint(prior)
        }
    }

    /** Has the composition in [window] answer no request for a tag, and describe each node, by its number, with [change]. */
    private fun withoutTagRequests(window: View, change: AccessibilityNodeInfo.(Int) -> Unit = {}) {
        val composition = viewsOf(window).single { it is ViewRootForTest }
        val usual = composition.accessibilityDelegate
        composition.accessibilityDelegate = object : View.AccessibilityDelegate() {
            override fun getAccessibilityNodeProvider(host: View): AccessibilityNodeProvider {
                val nodes = usual.getAccessibilityNodeProvider(host)!!
                return object : AccessibilityNodeProvider() {
                    override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo? =
                        nodes.createAccessibilityNodeInfo(virtualViewId)?.also { it.change(virtualViewId) }
                }
            }
        }
    }

    /** A tag that is another element's resource name: that element has a tag of its own too, so each has a name to itself. */
    @Test
    fun aTagThatIsTheResourceNameOfAnotherTaggedElementIsOneElementsName() {
        val tags = mapOf(1 to "card.open", 2 to "test:id/open")
        val resources = mapOf(1 to "test:id/open", 2 to "test:id/close")
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent {
            AndroidView({ context ->
                Parts(context, { mapOf(1 to HOST, 2 to HOST) }) { id ->
                    viewIdResourceName = resources[id]
                    tags[id]?.let { extras.putCharSequence(TEST_TAG, it) }
                }
            }, Modifier.size(30.dp))
        }
        shadowOf(Looper.getMainLooper()).idle()
        val parts = runJvmAtf(activity.window.decorView).filter { it.elementKind == "name" && !it.element.startsWith("android:id/") }.map { listOf(it.element, it.elementPlace, it.elementUnplaced) }.distinct()
        assertEquals("[[card.open, 1, null], [test:id/open, 1, null]]", parts.toString())
    }

    /**
     * A name's count has the element itself in it, also when the framework has no tag for it and the trees the names are counted
     * in have it no more, here as none is handed over.
     */
    @Test
    fun aNamedElementIsCountedByItsNameWhateverTheTreesHoldThen() {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
        activity.setContent { Box(Modifier.testTag("tagged").size(30.dp).clickable {}) }
        shadowOf(Looper.getMainLooper()).idle()
        withoutTagRequests(activity.window.decorView)
        val names = ElementNames(emptyList())
        val results = names.settled(runJvmAtf(activity.window.decorView, names))
        val counted = results.mapNotNull { it.elementName }.distinct().filter { !it.name.startsWith("android:id/") }
        assertEquals("[ElementName(name=tagged, count=1)]", counted.toString())
    }

    /** What tells one element from another: one that has any of it otherwise when it is read again is not known, and the others are. */
    @Test
    fun aPartThatDiffersInOneThingWhenItIsReadAgainIsNotKnownAndTheOthersAre() {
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
        val unknown = things.mapValues { (_, change) -> readAgain(change = change) }
        assertEquals(things.mapValues { (thing, _) -> (if (thing == "nothing") null else "element-changed") to setOf(null) }.toString(), unknown.toString())
    }

    /** With other elements, or the same ones below others, a number says nothing of which is which: none of the window is known. */
    @Test
    fun aWindowOfOtherElementsWhenItIsReadAgainHasNoneThatIsKnown() {
        val whole = "tree-changed" to setOf("tree-changed")
        assertEquals("one more", whole, readAgain(parts = { again -> if (again) mapOf(1 to HOST, 2 to HOST) else mapOf(1 to HOST) }) {})
        assertEquals("below another", whole, readAgain(parts = { again -> mapOf(1 to HOST, 2 to HOST, 3 to if (again) 1 else 2) }) {})
    }

    /**
     * Why the first part of a view is not known, and why each other element of its window is not, when it is read again with [change]
     * and with other [parts]: each part's number, and the one it is in.
     */
    private fun readAgain(parts: (Boolean) -> Map<Int, Int> = { mapOf(1 to HOST) }, change: AccessibilityNodeInfo.() -> Unit): Pair<String?, Set<String?>> {
        val prior = Build.FINGERPRINT
        ShadowBuild.setFingerprint("roborazzi") // as [runJvmAtf]: else the framework reads views alone, not what they describe
        try {
            val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup().get()
            var again = false
            activity.setContent { AndroidView({ Parts(it, { parts(again) }) { if (again) change() } }, Modifier.size(30.dp)) }
            shadowOf(Looper.getMainLooper()).idle() // laid out: the framework goes through what is shown
            val live = LiveTree(activity.window.decorView)
            val elements = AccessibilityHierarchyAndroid.newBuilder(activity.window.decorView).build().activeWindow.allViews
            val (mine, others) = elements.partition { it.className?.toString() == "test.Part" }
            assertEquals("the parts are there: ${elements.map { it.className }}", parts(false).size, mine.size)
            again = true
            return live.match(mine.first()).unknown to (mine.drop(1) + others).map { live.match(it).unknown }.toSet()
        } finally {
            ShadowBuild.setFingerprint(prior)
        }
    }

    /** A view that describes [parts] of itself, each changed by [change] with its number. */
    private class Parts(context: Context, private val parts: () -> Map<Int, Int>, private val change: AccessibilityNodeInfo.(Int) -> Unit) : View(context) {
        override fun getAccessibilityNodeProvider(): AccessibilityNodeProvider = object : AccessibilityNodeProvider() {
            override fun createAccessibilityNodeInfo(virtualViewId: Int): AccessibilityNodeInfo {
                val host = this@Parts
                if (virtualViewId == HOST_VIEW_ID) return AccessibilityNodeInfo(host).also { host.onInitializeAccessibilityNodeInfo(it); addParts(it, HOST) }
                return AccessibilityNodeInfo(host, virtualViewId).also {
                    if (parts()[virtualViewId] == HOST) it.setParent(host) else it.setParent(host, parts().getValue(virtualViewId))
                    addParts(it, virtualViewId)
                    it.packageName = context.packageName
                    it.className = "test.Part"
                    it.isEnabled = true
                    it.isVisibleToUser = true
                    it.availableExtraData = listOf(TEST_TAG) // what the framework asks for a tag by, in a request of its own
                    it.change(virtualViewId)
                }
            }

            private fun addParts(info: AccessibilityNodeInfo, of: Int) = parts().filterValues { it == of }.keys.forEach { info.addChild(this@Parts, it) }

            override fun addExtraDataToAccessibilityNodeInfo(virtualViewId: Int, info: AccessibilityNodeInfo, extraDataKey: String, arguments: Bundle?) {
                if (extraDataKey == TEST_TAG) info.change(virtualViewId)
            }
        }
    }
}
