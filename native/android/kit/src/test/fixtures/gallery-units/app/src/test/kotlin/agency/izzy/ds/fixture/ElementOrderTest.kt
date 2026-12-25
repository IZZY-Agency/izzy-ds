// test input: the order and the places of the elements of one screen on the JVM (element-order/ElementOrder.kt).
package agency.izzy.ds.fixture

import agency.izzy.ds.kit.repo.ELEMENT_ORDER
import agency.izzy.ds.kit.repo.elementOrder
import agency.izzy.ds.kit.repo.showElementOrder
import agency.izzy.ds.kit.LiveTree
import agency.izzy.ds.kit.runJvmAtfInWindows
import android.app.Activity
import android.os.Looper
import android.view.View
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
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
}
